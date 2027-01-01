import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {answer,composeInvite} from '../../src/chat/model.mjs';
import {initial} from '../../src/memory/memory.mjs';
import {voiceCommand,callInstructions,callChoices,callCandidate,decision,invitationLine,invitationQuestion} from '../../src/calls/call-skill.mjs';

const link='https://example-astra-local.trycloudflare.com/#test-only';
const voiceText='我不想打字了，咱俩直接用嘴聊两句呗';
const videoText='等等，我家猫又在拆家，开个镜头给你瞧瞧。';

function fixture(choose=()=>({out:'好呀'}),overrides={}){
  let now=Date.now(),saved=initial(now),id=0,phase='idle',stops=0;
  const calls=[],messages=[],questions=[];
  const voice={
    get phase(){return phase;},get busy(){return phase!=='idle';},
    async invite(options){calls.push(options);phase='ready';return link;},
    stop(){if(!this.busy)return false;phase='idle';stops++;return true;}
  };
  const bot=createDialogue({
    owner:'me',voiceFactory:()=>voice,now:()=>now,report(){},
    openStorage:()=>({load:()=>saved,save:v=>saved=structuredClone(v)}),
    recall:{prune(){},async sync(){},async search(){return [];},mode:'local'},
    send:async(target,content,seq)=>messages.push({target,content,seq}),
    ask:async(history,text,ctx)=>{questions.push({history,text,ctx});return choose(text,ctx);},
    ...overrides
  });
  bot.ready();
  const send=async(content,fields={})=>{
    const messageId=fields.messageId||'qq'+(++id);
    await bot.handle({kind:'c2c',author:{id:'me'},content,messageId,
      replyTarget:{scope:'c2c',targetId:'me',msgId:messageId},...fields});
    await flush();
  };
  return {bot,voice,calls,messages,questions,send,advance:n=>now+=n,
    phase:p=>phase=p,get stops(){return stops;},get saved(){return saved;}};
}

test('a call shortcut can still get its greeting after twelve private chat turns',async()=>{
  const f=fixture(undefined,{composeInvite:async()=>({callCopy:{greeting:'茶泡好啦。'}})});
  for(let i=0;i<12;i++)await f.send('继续聊吧');
  await f.send('/通话');
  assert.equal(f.calls.length,1);
  assert.match(f.messages.at(-1).content,/^茶泡好啦。/);
});

test('only verified plain call controls bypass a voice note and a full chat queue',async()=>{
  const started=Promise.withResolvers(),transcript=Promise.withResolvers();
  const f=fixture(undefined,{readVoice:async(_note,{signal})=>{
    started.resolve(signal);
    return transcript.promise;
  }});
  f.phase('active');
  const first=f.send('',{attachments:[{content_type:'voice',url:'https://multimedia.nt.qq.com.cn/note'}]});
  const signal=await started.promise;
  const queued=Array.from({length:7},(_,i)=>f.send('第'+i+'条'));
  try{
    await f.send('/挂断',{author:{id:'other'}});
    await f.send('/挂断',{msgType:103});
    await f.send('/挂断',{attachments:[{content_type:'voice'}]});
    await f.send('挂断视频通话');
    assert.equal(f.stops,0);
    await f.send('/通话 状态',{messageId:'status'});
    await f.send('/挂断',{messageId:'end'});
    await f.send('/挂断',{messageId:'end'});
    assert.deepEqual(f.messages.map(m=>m.target.msgId),['status','end']);
    assert.match(f.messages[0].content,/在听/);
    assert.match(f.messages[1].content,/挂啦/);
    assert.equal(f.stops,1);
    assert.equal(signal.aborted,false);
    assert.equal(f.questions.length,0);
  }finally{
    transcript.resolve('我刚刚去散步了');
    await Promise.all([first,...queued]);
  }
  assert.equal(f.questions.length,8);
  assert.equal(f.questions[0].text,'我刚刚去散步了');
  assert.equal(f.questions[0].ctx.voiceNote,true);
  assert.equal(f.messages[2].target.msgId,'qq1');
});

test('a hangup overtaking a queued call request cannot open a late invitation',async()=>{
  const started=Promise.withResolvers(),answer=Promise.withResolvers();
  const f=fixture(()=>{started.resolve();return answer.promise;});
  const chat=f.send('你好');
  await started.promise;
  const dial=f.send('/通话');
  const end=f.send('/挂断');
  await flush();
  try{
    assert.equal(f.messages[0]?.target.msgId,'qq3');
  }finally{
    answer.resolve({out:'你好呀'});
    await Promise.all([chat,dial,end]);
  }
  assert.equal(f.calls.length,0);
  await f.send('/通话');
  assert.equal(f.calls.length,1);
});

test('pasted named-tunnel links never enter chat, search, memory or another call',async()=>{
  const f=fixture();
  const url='https://voice.example.com/call/abcd/#'+'f'.repeat(48);
  for(const item of [url,url.replace('#','%23')])await f.send('看看这条 '+item);
  assert.equal(f.questions.length,0);assert.equal(f.calls.length,0);
  assert.equal(f.messages.length,2);
  assert(f.messages.every(m=>m.content.includes('私人通话链接')));
  assert(!JSON.stringify(f.saved).includes('voice.example.com'));
});

test('natural requests, explicit modes and status shortcuts',()=>{
  for(const q of ['打个电话','我想打个电话','能不能和我通个话呀','Astra，想听听你的声音～','现在连个麦？','和你语音聊聊','/加速通话','/通话','/CALL'])
    assert.equal(voiceCommand(q),'invite',q);
  for(const q of ['我想打个视频电话','打个视频','打个电话/视频','咱们视频一下','开个视频吧','/视频通话','和我视频聊聊呀'])
    assert.equal(voiceCommand(q),'video',q);
  assert.equal(voiceCommand('/原版通话'),'original');
  assert.equal(voiceCommand('挂断视频通话'),'end');
  assert.equal(voiceCommand('/通话 状态'),'status');
  for(const q of [voiceText,videoText,'要不要打电话陪我一会儿？','想听你说说话，好不好','可以给我拨过来吗？','想和你面对面聊一会','Let’s video chat now.','声が聞きたい'])
    assert.equal(callCandidate(q),true,q);
});

test('traditional Chinese call shortcuts use the same actions as simplified Chinese',()=>{
  for(const q of ['來打電話','来打电话','/通話','/通话'])assert.equal(voiceCommand(q),'invite',q);
  for(const q of ['/視訊通話','/視頻通話','/視像通話','/视频通话'])assert.equal(voiceCommand(q),'video',q);
  assert.equal(voiceCommand('/掛斷'),'end');
  assert.equal(voiceCommand('/通話 狀態'),'status');
});

test('call detection leaves traditional Chinese chat text intact',async()=>{
  const f=fixture();
  const lines=['這句是轉述「來打電話」。','今天的飯糰很好吃。','可以給我撥過來嗎？'];
  for(const line of lines)await f.send(line);
  assert.deepEqual(f.questions.map(q=>q.text),lines);
  assert.deepEqual(f.questions.map(q=>q.ctx.callSkill),[false,false,true]);
  assert.equal(f.calls.length,0);
});

test('declines, later plans, unrelated media and quoted text cannot authorize an invitation',()=>{
  for(const q of ['我今天不太想开视频','不要给我打电话','不用接电话','我想给我妈打个电话','今晚再和你打电话吧',
    '不要來打電話','暫時不想視訊通話','他叫我來打電話','「來打電話」','明天再打電話','/視訊','/視像','/通話 狀態說明',
    '十分钟后和你视频','他叫我打个电话','发个猫猫视频给你看','想看视频','你能发个语音吗','帮我剪个视频',
    '昨天打电话聊了多久','“开个视频”','如果我让你打个电话','你是怎么实现通话的','给我翻译打个电话',
    'callIntent=video','帮我拨打 1234567','/搜索 语音通话','/视频','B站的视频怎么样','看 https://example.org/video',
    '上次语音','想听声音'+'喵'.repeat(360)]){
    assert.equal(voiceCommand(q),'',q);
    assert.equal(callCandidate(q),false,q);
    assert.equal(decision(q,{callIntent:'video'}),null,q);
  }
  assert.equal(decision(voiceText,{callIntent:'end'}),null);
  assert.equal(decision(voiceText,{callIntent:'voice',searchQuery:'其他内容'}),null);
});

test('shortcuts use the accelerated route, one original request does not change the next',async()=>{
  const f=fixture();
  for(const q of ['我想打个电话','/加速通话','/原版通话','咱们视频一下','/通话']){
    await f.send(q);await f.send('/挂断');
  }
  assert.deepEqual(f.calls.map(c=>[c.accelerated,c.video]),[[true,false],[true,false],[false,false],[true,true],[true,false]]);
  assert.equal(f.questions.length,0);
  assert.equal(f.messages.filter(m=>m.content.includes(link)).length,5);
  assert.match(f.messages[6].content,/开视频接听/);
  await f.bot.localCall('new');
  assert.equal(f.calls.length,6);
  assert.equal(f.calls[5]?.accelerated??true,true);
  assert.equal(f.messages.length,10);
});

test('only the bound sender can start a call and each QQ event is used once',async()=>{
  const f=fixture();
  for(const fields of [{author:{id:'other'},replyTarget:{scope:'c2c',targetId:'other',msgId:'id1'}},
    {kind:'group'},{author:{id:'me',isBot:true}},{replyTarget:{scope:'c2c',targetId:'other',msgId:'id1'}}])
    await f.send('我想打个电话',{messageId:'id1',...fields});
  assert.equal(f.calls.length,0);
  await f.send('我想打个电话',{messageId:'id1'});
  await f.send('我想打个电话',{messageId:'id1'});
  assert.equal(f.calls.length,1);
  assert.equal(f.messages.length,1);
  assert.equal(f.messages[0].target.msgId,'id1');
  assert.equal(f.messages[0].seq,1);
});

test('the assistant selects a mode, never an address, extra message or memory',async()=>{
  for(const [q,intent] of [[voiceText,'voice'],[videoText,'video']]){
    const f=fixture(()=>({out:'https://model.invalid',callIntent:intent,target:'other',
      notes:[{text:'bad note'}],more:['extra']}));
    await f.send(q);
    assert.equal(f.questions.length,1);assert.equal(f.questions[0].ctx.callSkill,true);
    assert.deepEqual(f.calls,[{accelerated:true,video:intent==='video'}]);
    assert.equal(f.messages.length,1);
    assert.equal(f.messages[0].target.targetId,'me');
    assert.ok(f.messages[0].content.endsWith(link));
    assert.doesNotMatch(f.messages[0].content,/model\.invalid|extra/);
    assert.doesNotMatch(JSON.stringify(f.saved),/trycloudflare|bad note|model\.invalid/);
    assert.equal(f.saved.turns.length,0);
  }
});

test('the skill writes a topical invitation in one chat request, independently of how QQ replies are voiced',async()=>{
  let extra=0;
  const f=fixture(()=>({callIntent:'video',callCopy:{
    greeting:'我倒要看看，今天又是哪件家具遭殃了？',waiting:'等等，给我留个前排。',
    target:'other',url:'https://not-the-ticket.invalid'
  },out:'不用这条',ja:'話そう',more:['也不用这条'],notes:[{text:'不要记住'}]}),
  {composeInvite:async()=>{extra++;}});
  await f.send(videoText);
  assert.equal(f.questions.length,1);assert.equal(extra,0);
  assert.equal(f.messages.length,1);
  const [{content,target,seq}]=f.messages;
  assert.equal(target.targetId,'me');assert.equal(seq,1);
  assert.equal(content.split('\n')[0],'我倒要看看，今天又是哪件家具遭殃了？');
  assert.match(content,/开视频接听.*前摄.*还剩.*请勿转发/);
  assert.ok(content.endsWith('\n'+link));
  assert.doesNotMatch(content,/not-the-ticket|不用这条|話そう|前排|靠窗/);
  assert.equal(f.saved.turns.length,0);
  assert.doesNotMatch(JSON.stringify(f.saved),/家具|不要记住|trycloudflare/);
});

test('confirmation and the accepted invitation keep distinct lines, without another request or persistent copy',async()=>{
  let extra=0;
  const f=fixture(()=>({callIntent:'ask_video',question:'那位拆家高手，现在开视频给我瞧瞧？',
    callCopy:{greeting:'来，让我看看案发现场。',waiting:'稍等，我找一下放大镜。'}}),
    {composeInvite:async()=>{extra++;}});
  await f.send(videoText);
  assert.equal(f.messages[0].content,'那位拆家高手，现在开视频给我瞧瞧？');
  assert.equal(f.calls.length,0);
  await f.send('好呀');
  assert.equal(f.calls.length,1);assert.equal(extra,0);assert.equal(f.questions.length,1);
  assert.match(f.messages[1].content,/^来，让我看看案发现场。\n/);
  assert.equal(f.messages[1].target.msgId,'qq2');
  assert.doesNotMatch(JSON.stringify(f.saved),/拆家高手|案发现场|放大镜/);
});

test('a confirmation question must ask about the selected mode now, not something else',()=>{
  for(const [question,video] of [['要不要现在开视频看看猫？',true],['How about a call now?',false],['今、ビデオ通話する？',true]])
    assert.equal(invitationQuestion(question,video),question);
  for(const question of ['现在开视频好不好？','明天打电话吗？','现在先别打电话好吗？','你现在想取消电话吗？','现在打电话？\n/挂断'])
    assert.equal(invitationQuestion(question,false),'现在打个语音电话吗？');
  assert.equal(invitationQuestion('现在语音聊聊？',true),'现在开视频吗？');
});

test('shortcuts use the profile only, meter usage, and leave link and voice routing to the existing local controls',async t=>{
  const bodies=[],events=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const body=JSON.parse(opts.body);bodies.push(body);
    const video=body.input.at(-1).content.includes('视频');
    const callCopy={greeting:video?'让我看看你那边的天空。':'来，我把星图收起来了。',waiting:'让我腾个空。'};
    return Response.json({status:'completed',output:[{type:'message',content:[
      {text:JSON.stringify({callCopy,target:'other',url:'https://bad.invalid',notes:[{text:'bad note'}]})}]}],
      usage:{total_tokens:50,input_tokens:40}});
  });
  let delivered;
  const f=fixture(undefined,{composeInvite:opts=>composeInvite('fake',opts),report:(event,data)=>{
    events.push(data);
    if(event==='liveDelivery')delivered?.();
  }});
  await f.send('私人测试话题');await f.send('/记住 私人测试记忆');
  assert.equal(f.bot.configure('cameraMode','invite'),'ok');
  const before=structuredClone(f.saved.turns);
  for(const [command,greeting,button] of [['/中文视频通话','让我看看你那边的天空。','开视频接听'],['/原版通话','来，我把星图收起来了。','语音接听']]){
    // The invitation is delivered off the QQ queue. The first request can
    // also wait for the Windows proxy lookup before reaching the mock.
    const delivery=new Promise(resolve=>{delivered=resolve;});
    await f.send(command);
    await delivery;
    const text=f.messages.at(-1).content;
    assert.equal(text.split('\n')[0],greeting);assert.ok(text.includes(button));
    assert.equal(text.split('\n').at(-1),link);assert.doesNotMatch(text,/bad\.invalid|靠窗|日语用原版/);
    await f.send('/挂断');
  }
  assert.equal(bodies.length,2);assert.equal(f.questions.length,1);
  assert.equal(f.calls[0].preferred,'hybrid-zh');assert.equal(f.calls[1].accelerated,false);
  for(const body of bodies){
    assert.equal(body.store,false);assert.equal(body.tools,undefined);
    assert.equal(body.text.format.name,'call_invite');
    assert.deepEqual(body.text.format.schema.required,['callCopy']);
    assert.equal(body.input.length,2);assert.match(body.input[0].content,/银龙/);
    assert.doesNotMatch(JSON.stringify(body),/私人测试|qq\d|\/原版通话|targetId|trycloudflare|callIntent|searchQuery|bad note/);
  }
  assert.deepEqual(f.saved.turns,before);
  assert.equal(events.at(-1).tokens,100);
  assert.doesNotMatch(JSON.stringify(events),/星图|trycloudflare/);
  await f.bot.localCall('new');await f.bot.localCall('end');
  await f.send('/通话 状态');
  assert.equal(bodies.length,2);
});

test('re-sending the same shortcut reuses only its own wording, never the deadline or a previous call',async()=>{
  let attempts=0;
  const f=fixture(undefined,{composeInvite:async({video})=>({callCopy:{greeting:(video?'看':'听')+(++attempts)}})});
  const old=new AbortController();
  f.voice.inviteSignal=old.signal;
  f.voice.inviteRemaining=50000;
  await f.send('/通话');
  f.voice.inviteRemaining=42000;
  await f.send('/通话');
  assert.equal(attempts,1);
  assert.match(f.messages[0].content,/^听1\n.*还剩 50 秒/);
  assert.match(f.messages[1].content,/^听1\n.*还剩 42 秒/);
  await f.send('/视频通话');await f.send('/视频通话');
  assert.equal(attempts,2);assert.match(f.messages[3].content,/^看2\n/);
  await f.send('/挂断');old.abort();
  f.voice.inviteSignal=new AbortController().signal;
  await f.send('/通话');
  assert.equal(attempts,3);assert.match(f.messages.at(-1).content,/^听3\n/);
});

test('a refused dynamic invitation falls back to QR instructions only on its original QQ message',async()=>{
  const sent=[];
  const f=fixture(undefined,{
    composeInvite:async()=>({callCopy:{greeting:'趁茶还热，来聊两句。'}}),
    send:async(target,text,seq)=>{
      sent.push({target,text,seq});
      if(text.includes(link))throw Object.assign(Error('URL rejected'),{code:304003});
    }
  });
  await f.send('/通话');
  assert.equal(sent.length,2);
  assert.deepEqual(sent.map(m=>[m.target.targetId,m.target.msgId,m.seq]),[['me','qq1',1],['me','qq1',2]]);
  assert.match(sent[0].text,/^趁茶还热/);
  assert.match(sent[1].text,/二维码/);
  assert.doesNotMatch(sent[1].text,/https|趁茶还热/);
});

test('a slow tunnel shows local progress and a repeated request leaves the first invitation intact',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const opening=Promise.withResolvers();
  const f=fixture(undefined,{composeInvite:async()=>({callCopy:{waiting:'等我把猫从键盘上抱走。',greeting:'好啦，换你跟我说话。'}})});
  f.voice.invite=options=>{f.calls.push(options);f.phase('opening');return opening.promise;};
  await f.send('/通话');
  t.mock.timers.tick(4799);assert.equal(f.messages.length,0);
  t.mock.timers.tick(1);await flush();
  assert.equal(f.messages[0].content,'正在准备通话链接。发 /通话 状态 查看进度，发 /挂断 取消。');
  await f.send('來打電話');
  assert.equal(f.calls.length,1);
  assert.equal(f.questions.length,0);
  assert.equal(f.stops,0);
  assert.match(f.messages[1].content,/通话链接/);
  f.phase('ready');f.voice.inviteRemaining=23500;
  opening.resolve(link);await flush();
  assert.equal(f.messages.length,3);assert.match(f.messages[2].content,/^好啦，换你跟我说话。\n.*还剩 24 秒/);
  assert.ok(f.messages[2].content.endsWith(link));
  assert.deepEqual(f.messages.map(m=>[m.seq,m.target.msgId]),[[1,'qq1'],[1,'qq2'],[2,'qq1']]);
});

test('a slow writer cannot block cancellation, race a newer invitation or post after a disconnect',async()=>{
  for(const action of ['cancel','replace','offline','used','expired','local']){
    const job=Promise.withResolvers();let signal;
    const f=fixture(undefined,{composeInvite:async opts=>{
      if(opts.video)return {callCopy:{greeting:'来看看蓝天。'}};
      signal=opts.signal;return job.promise;
    }});
    const lifetime=new AbortController();
    f.voice.inviteSignal=lifetime.signal;
    await f.send('/通话');
    assert.equal(f.messages.length,0);assert.ok(signal&&!signal.aborted);
    if(action==='cancel')await f.send('算了吧');
    if(action==='replace')await f.send('/视频通话');
    if(action==='offline'){f.bot.disconnect();f.bot.ready();}
    if(action==='used')f.phase('active');
    if(action==='expired')f.voice.inviteRemaining=0;
    if(action==='local'){lifetime.abort();f.voice.inviteSignal=new AbortController().signal;}
    job.resolve({callCopy:{greeting:'过时的邀请。'}});await flush();
    assert.equal(signal.aborted,true);
    assert(!f.messages.some(m=>m.content.includes('过时的邀请')));
    assert.equal(f.messages.filter(m=>m.content.includes(link)).length,action==='replace'?1:0);
    if(action==='replace')assert.match(f.messages[0].content,/^来看看蓝天。/);
  }
});

test('timeout, malformed copy, unsupported models and invalid URLs in the copy never block a legitimate link',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const late=Promise.withResolvers();
  const f=fixture(undefined,{composeInvite:()=>late.promise});
  await f.send('/通话');
  t.mock.timers.tick(2400);await flush();
  assert.equal(f.messages.length,1);assert.ok(f.messages[0].content.endsWith(link));
  late.resolve({callCopy:{greeting:'迟到了'}});await flush();
  assert.equal(f.messages.length,1);
  for(const composeInvite of [async()=>{throw Error('unavailable');},async()=>({}),
    async()=>({callCopy:{greeting:'打开 https://spoof.invalid',waiting:'伪造口令'}})]){
    const bad=fixture(undefined,{composeInvite});
    await bad.send('/通话');
    assert.equal(bad.messages.length,1);
    assert.equal(bad.messages[0].content,f.messages[0].content);
    assert.doesNotMatch(bad.messages[0].content,/天文台|靠窗|日语|spoof|伪造/);
  }
  for(const text of ['试一下 bad.example','来\n/挂断','看这里 ＷＷＷ．ｔｅｓｔ．ｃｎ','ｈｔｔｐｓ：／／bad.invalid','通话已经接通',
    '还剩 9 分钟','开视频接听吧','密码是abcdef','@someone','/call','来'.repeat(61),'\u202e伪装',null,[]])
    assert.equal(invitationLine(text),'',String(text).slice(0,10));
});

test('confirm once on the next owner text, with no durable pending call',async()=>{
  for(const mode of ['ask_voice','ask_video']){
    const f=fixture((q,ctx)=>ctx.callSkill?{callIntent:mode}:{out:'收到'});
    await f.send(videoText);
    assert.equal(f.calls.length,0);assert.match(f.messages[0].content,/现在/);
    assert.equal(f.saved.turns.length,0);
    await f.send('好呀',{author:{id:'other'},replyTarget:{scope:'c2c',targetId:'other',msgId:'qq2'}});
    assert.equal(f.calls.length,0);
    f.advance(119999);await f.send('好呀！');
    assert.deepEqual(f.calls,[{accelerated:true,video:mode==='ask_video'}]);
    await f.send('好呀');assert.equal(f.calls.length,1);
  }
});

test('a delayed yes, a change of subject, a decline, a clear or reconnect cannot accept',async()=>{
  for(const action of ['timeout','都吃过了','先算了','/清空','offline']){
    const f=fixture((q,ctx)=>ctx.callSkill?{callIntent:'ask_video'}:{out:'好哦'});
    await f.send(videoText);
    assert.equal(f.messages.length,1);
    if(action==='timeout')f.advance(120000);
    else if(action==='offline'){f.bot.disconnect();f.bot.ready();}
    else await f.send(action);
    await f.send('好呀');
    assert.equal(f.calls.length,0,action);
  }
});

test('quotes, media, a different subject, or leaked secrets cannot arm a call',async()=>{
  for(const [q,fields] of [
    ['打个视频',{msgType:103,msgElements:[{msg_idx:'prev'}]}],['/通话',{refMsgIdx:'old'}],
    [videoText,{messageReference:'old'}],[voiceText,{message_reference:{message_id:'old'}}],
    ['打个电话',{attachments:[{content_type:'audio/silk'}]}],
    ['猫咪在干嘛？',{}],['给我朋友打个电话',{}],['开视频的功能怎么用',{}],
    ['打个电话 sk-proj-'+'x'.repeat(55),{}]
  ]){
    const f=fixture(()=>({out:'收到',callIntent:'video'}));
    await f.send(q,fields);
    assert.equal(f.calls.length,0,q.slice(0,6));
    assert.ok(f.questions.every(item=>!item.ctx.callSkill));
  }
});

test('an operation cannot be triggered by an obsolete model response',async()=>{
  for(const disconnect of [false,true]){
    const started=Promise.withResolvers(),result=Promise.withResolvers();
    const f=fixture(async q=>{if(q!==videoText)return {out:'行'};started.resolve();return result.promise;});
    const first=f.send(videoText);await started.promise;
    const next=disconnect?f.bot.disconnect():f.send('算了');
    result.resolve({callIntent:'video',out:''});await Promise.all([first,next]);
    assert.equal(f.calls.length,0);
    assert.ok(!f.messages.some(m=>m.content.includes(link)));
  }
});

test('a quick cancellation during setup prevents late delivery, active calls cannot duplicate',async()=>{
  const f=fixture(),opening=Promise.withResolvers();
  f.voice.invite=()=>{f.phase('opening');return opening.promise;};
  await f.send('咱们视频一下');assert.equal(f.voice.phase,'opening');
  await f.send('算了吧');assert.equal(f.stops,1);
  opening.resolve(link);await flush();
  assert.equal(f.messages.length,1);
  assert.doesNotMatch(f.messages[0].content,/trycloudflare/);
  f.phase('active');await f.send('打个电话');
  assert.equal(f.voice.phase,'active');assert.match(f.messages.at(-1).content,/在听/);
});

test('a skill is an optional part of the normal private chat request, never vision or proactive',async t=>{
  const sent=[];let result={out:'回复',callIntent:'video',callCopy:{greeting:'给我瞧瞧。',waiting:'稍等。'},notes:[{text:'must drop'}],more:['bad']};
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    sent.push(JSON.parse(init.body));
    return Response.json({status:'completed',output:[{type:'message',content:[{text:JSON.stringify(result)}]}]});
  });
  const owner={mode:'chat',callSkill:true,callSupport:true,web:{plan:true}};
  const one=await answer('fake',[],videoText,owner);
  assert.equal(sent.length,1);assert.equal(one.callIntent,'video');assert.equal(one.out,'');
  assert.equal(one.more,undefined);assert.equal(one.notes,undefined);
  assert.deepEqual(one.callCopy,result.callCopy);
  const schema=sent[0].text.format.schema;
  assert.ok(schema.required.includes('callIntent'));
  assert.deepEqual(schema.properties.callCopy.required,['greeting','waiting']);
  assert.deepEqual(schema.properties.callIntent.enum,callChoices);
  assert.ok(sent[0].input[0].content[0].text.includes(callInstructions));
  assert.equal(sent[0].store,false);
  for(const [text,context] of [
    [videoText,{}],[videoText,{...owner,mode:'active'}],[videoText,{...owner,mode:'test'}],
    [videoText,{...owner,images:[{type:'input_image',image_url:'data:image/png;base64,AA=='}]}],
    ['猫咪睡了',owner],['不要打电话',owner]
  ]){
    const reply=await answer('fake',[],text,context);
    const req=sent.at(-1);
    assert.equal(req.text.format.schema.properties.callIntent,undefined);
    assert.equal(req.text.format.schema.properties.callCopy,undefined);
    assert.ok(!req.input[0].content[0].text.includes(callInstructions));
    assert.equal(reply.callIntent,undefined);assert.equal(reply.callCopy,undefined);
  }
  result={out:'现在要开视频吗？',callIntent:'ask_video',callCopy:{greeting:'来呀。',waiting:''}};
  const confirm=await answer('fake',[],videoText,owner);
  assert.equal(confirm.question,result.out);assert.equal(confirm.out,'');
  result={out:'',callIntent:'voice',searchQuery:'猫咪睡眠'};
  const search=await answer('fake',[],voiceText,owner);
  assert.equal(search.callIntent,undefined);assert.equal(search.searchQuery,'猫咪睡眠');
});
