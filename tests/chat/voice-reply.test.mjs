import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {answer,countInput} from '../../src/chat/model.mjs';
import {createVoiceReplies,voiceLine} from '../../src/chat/voice-reply.mjs';

const pair={out:'你怎么还醒着？',ja:'まだ起きてるの？',tone:'tease'};
const incoming=(msgId,content='还没睡呀',targetId='owner')=>({
  kind:'c2c',messageId:msgId,author:{id:targetId},content,
  replyTarget:{scope:'c2c',targetId,msgId}
});
function fixture(t,overrides={}){
  const stats=[],sent=[],spoken=[],uploads=[],workers=[],queries=[];
  let db,fail=false,live=false;
  const voiceReplies=createVoiceReplies({
    available:(language,id)=>language==='ja'&&['iro','nagi'].includes(id),
    speech:options=>{
      const worker={options,model:'irodori',ready:Promise.resolve('warm-up'),closed:false,
        async speak(text,tone){spoken.push({text,tone});return 'clip';},
        close(){this.closed=true;}};
      workers.push(worker);
      return worker;
    },
    upload:async(target,clip)=>{
      uploads.push(clip);
      return async()=>{sent.push([target.msgId,'voice',1]);return true;};
    },...overrides.worker
  });
  t.after(()=>voiceReplies.close());
  const create=()=>{
    const bot=createDialogue({owner:'owner',voiceReplies,ttsVoices:[{id:'iro'},{id:'nagi'}],
      voiceFactory:()=>({get busy(){return live;},stop(){}}),
      openStorage:()=>({load:()=>structuredClone(db),save:d=>{if(fail)throw Error('disk');db=structuredClone(d);}}),
      ask:async(history,text,ctx)=>{queries.push({history,text,ctx});return {...pair};},
      send:async(target,text,seq)=>sent.push([target.msgId,text,seq]),
      report:(state,fields)=>stats.push({state,...fields}),pause:async()=>{},
      recall:{mode:'fake',prune(){},search:async()=>[]},...overrides.bot});
    bot.ready();
    return bot;
  };
  return {bot:create(),create,stats,sent,spoken,uploads,workers,queries,voiceReplies,
    current:()=>stats.at(-1),db:()=>db,fail(){fail=true;},call(){live=true;}};
}
test('An opt-in voice reply is one chat turn, one Japanese clip followed by its Chinese rendering',async t=>{
  const f=fixture(t);
  assert.equal(f.current().qqVoice,false);
  assert.equal(f.current().qqVoiceResident,true);
  assert.equal(f.current().qqVoiceCaption,true);
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  assert.deepEqual(f.sent,[]);
  await f.bot.handle(incoming('a'));
  assert.deepEqual(f.sent,[['a','voice',1],['a',pair.out,2]]);
  assert.equal(f.queries.length,1);
  assert.equal(f.queries[0].ctx.qqVoice,true);
  assert.equal(f.queries[0].ctx.multiReply,false);
  assert.deepEqual(f.uploads,['clip']);
  assert.deepEqual(f.spoken,[{text:pair.ja,tone:'tease'}]);
  assert.equal(f.current().handled,1);assert.equal(f.current().bubbles,2);
  assert.equal(f.stats.some(s=>s.state==='speaking'),true);
  assert.deepEqual(f.db().turns,[{user:'还没睡呀',assistant:pair.out}]);
  assert.ok(!JSON.stringify([f.db(),f.stats]).includes(pair.ja));
  assert.equal(f.bot.configure('qqVoiceCaption',false),'ok');
  await f.bot.handle(incoming('b'));
  assert.equal(f.workers.length,1);
  assert.deepEqual(f.sent.slice(2),[['b','voice',1]]);
  assert.equal(f.db().turns.length,2);
  assert.equal(f.db().turns[1].assistant,pair.out);
  assert.equal(f.current().bubbles,3);
  assert.equal(f.bot.configure('ttsJa','nagi'),'ok');
  assert(f.workers[0].closed);
  await f.bot.handle(incoming('c'));
  assert.deepEqual(f.workers[1].options,{language:'ja',voiceId:'nagi',accelerated:true});
  f.bot.disconnect();assert(f.workers[1].closed);
  const next=f.create();
  assert.equal(f.current().qqVoice,true);
  assert.equal(f.current().qqVoiceResident,true);
  assert.equal(f.workers.at(-1).closed,false);
  assert.equal(f.current().qqVoiceCaption,false);
  assert.equal(next.configure('qqVoice',false),'ok');
  await next.handle(incoming('d'));
  assert.deepEqual(f.sent.at(-1),['d',pair.out,1]);
  assert.equal(f.queries.at(-1).ctx.multiReply,true);
  assert.equal(f.queries.at(-1).ctx.qqVoice,undefined);
});
test('QQ can opt out of preloading before enabling voice, independently across companions and restarts',async t=>{
  const a=fixture(t),b=fixture(t);
  assert.equal(a.bot.configure('qqVoiceResident',false),'ok');
  assert.equal(a.current().qqVoice,false);
  await a.bot.handle(incoming('on','/语音回复 开'));
  assert.equal(a.current().qqVoice,true);
  assert.equal(a.current().qqVoicePhase,'idle');
  assert.equal(b.bot.configure('qqVoice',true),'ok');
  assert.equal(b.workers.length,1);
  assert.equal(a.bot.configure('qqTtsJa','nagi'),'ok');
  a.bot.localReady('paused');
  a.bot.ready();
  a.bot.disconnect();
  const next=a.create();
  assert.equal(a.current().qqVoiceResident,false);
  assert.equal(a.current().qqVoiceReady,true);
  assert.equal(a.workers.length,0);
  await next.handle(incoming('reply'));
  assert.deepEqual(a.sent.slice(-2),[['reply','voice',1],['reply',pair.out,2]]);
  assert.equal(a.workers[0].options.voiceId,'nagi');
  assert(a.workers[0].closed);
  assert.equal(a.current().qqVoicePhase,'idle');
  assert.equal(next.configure('qqVoiceResident',true),'ok');
  assert.equal(a.workers.length,2);
  assert(!a.workers[1].closed);
  assert.equal(next.configure('qqVoiceResident',false),'ok');
  assert(a.workers[1].closed);
  assert(!b.workers[0].closed);
  assert.equal(b.current().qqVoiceResident,true);
});
test('On-demand QQ only loads for approved audio and releases it before upload, even if QQ rejects it',async t=>{
  const released=[];
  const f=fixture(t,{bot:{ask:async(_,text)=>text==='地址呢？'?{...pair,out:'https://example.com'}:pair},
    worker:{upload:async()=>{released.push(f.workers.at(-1).closed);throw Error('offline');}}});
  f.bot.configure('qqVoiceResident',false);
  f.bot.configure('qqVoice',true);
  await f.bot.handle(incoming('a','地址呢？'));
  await f.bot.handle(incoming('b','/语音回复 状态'));
  assert.equal(f.workers.length,0);
  for(const id of ['c','d']){
    await f.bot.handle(incoming(id));
    assert.equal(f.current().qqVoiceIssue,'upload');
    assert.deepEqual(f.sent.at(-1),[id,pair.out,1]);
  }
  assert.deepEqual(released,[true,true]);
  assert.equal(f.workers.length,2);
});
test('Switching a Japanese-only voice refreshes the QQ worker and leaves the Chinese preference alone',async t=>{
  const f=fixture(t,{bot:{ttsVoices:[{id:'iro'},{id:'nagi',language:'ja'},{id:'yun',language:'zh'}]}});
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  assert.equal(f.bot.configure('ttsZh','yun'),'ok');
  assert.equal(f.bot.configure('ttsJa','yun'),'invalid');
  assert.equal(f.bot.configure('ttsZh','nagi'),'invalid');
  for(const id of ['iro','nagi','iro']){
    assert.equal(f.bot.configure('ttsJa',id),'ok');
    assert.equal(f.current().ttsZh,'yun');
    assert.equal(f.workers.at(-1).options.voiceId,id);
    assert(f.workers.slice(0,-1).every(w=>w.closed));
  }
  assert.deepEqual(f.sent,[]);
  f.bot.disconnect();
});
test('Settings are private, boolean-only and do not collide with calls or change a disabled caption preference',async t=>{
  const f=fixture(t);
  for(const key of ['qqVoice','qqVoiceResident','qqVoiceCaption']){
    for(const v of ['on',1,{},null])assert.equal(f.bot.configure(key,v),'invalid');
  }
  await f.bot.handle(incoming('stranger','/语音回复 开','someone'));
  await f.bot.handle({...incoming('group','/语音回复 开'),kind:'group'});
  assert.deepEqual(f.sent,[]);
  for(const [id,cmd] of ['语音回复 开','附带中文 关','语音回复 关','语音回复 开','语音回复','附带中文 状态'].entries()){
    await f.bot.handle(incoming('c'+id,'/'+cmd));
  }
  assert.equal(f.current().qqVoice,true);
  assert.equal(f.current().qqVoiceCaption,false);
  assert.equal(f.queries.length,0);
  assert.equal(f.db().turns.length,0);
  assert.match(f.sent.at(-1)[1],/语音回复已开，附带中文已关/);
  f.call();
  await f.bot.handle(incoming('talk'));
  assert.deepEqual(f.sent.at(-1),['talk',pair.out,1]);
  assert.equal(f.spoken.length,0);
  f.fail();
  assert.equal(f.bot.configure('qqVoiceCaption',true),'storage');
  assert.equal(f.current().qqVoiceCaption,false);
  const missing=fixture(t,{worker:{available:()=>false}});
  assert.equal(missing.bot.configure('qqVoice',true),'invalid');
  assert.equal(missing.current().qqVoiceReady,false);
});
test('Never vocalize links, instructions, secrets, markup, long, multipart or missing Japanese text',()=>{
  assert.deepEqual(voiceLine(pair),{text:pair.ja,tone:pair.tone});
  assert.equal(voiceLine({...pair,tone:'other'}).tone,'warm');
  for(const change of [{out:'长'.repeat(91)},{ja:'あ'.repeat(111)},{out:'见 https://example.org'},
    {out:'www.example.io'},{ja:'ここを見てexample.com'},{ja:'你好'},{ja:null},{ja:'<soft>いいね'},
    {out:'- 第一项'},{out:'密码:abcd'},{out:'12345678'},{ja:'声を聞かせて\nもっと'},{more:['还有']}])
    assert.equal(voiceLine({...pair,...change}),null);
});
test('Unchanged text behavior for management commands, long messages, sensitive content and active calls',async t=>{
  const f=fixture(t,{bot:{ask:async(_,text)=>({...pair,out:text})}});
  f.bot.configure('qqVoice',true);
  for(const [i,text] of ['/帮助','/声线','/通话 状态','长'.repeat(105),'例子 https://example.org','邮箱地址 test@example.org'].entries()){
    await f.bot.handle(incoming('msg'+i,text));
  }
  assert.equal(f.sent.length,6);
  assert.deepEqual(f.uploads,[]);
  assert.equal(f.sent.some(([,text])=>text==='voice'),false);
});
test('Picture replies get a single translated voice and never retain image or sound bytes',async t=>{
  const f=fixture(t,{bot:{readImages:async()=>[{type:'input_image',image_url:'data:image/png;base64,AAAA'}],
    ask:async(h,q,c)=>{assert(c.images&&c.qqVoice);return {...pair,scene:'一盏灯'};}}});
  f.bot.configure('qqVoice',true);
  await f.bot.handle({...incoming('pic',''),attachments:[{content_type:'image/png'}]});
  assert.deepEqual(f.sent,[['pic','voice',1],['pic',pair.out,2]]);
  assert.equal(f.db().turns.length,1);
  assert.match(f.db().turns[0].user,/一盏灯/);
  assert.doesNotMatch(JSON.stringify(f.db()),/base64|clip/);
});
for(const reason of ['speech','upload','rejected','unknown']){
  test('Voice failure '+reason+' respects confirmed delivery and avoids repeated replies',async t=>{
    const f=fixture(t,{worker:reason==='speech'?{speech:()=>{throw Error('offline');}}:{
      upload:async()=>{
        if(reason==='upload')throw Error('upload');
        return async()=>{if(reason==='unknown')throw Error('timeout');return false;};
      }
    }});
    f.bot.configure('qqVoice',true);
    f.bot.configure('qqVoiceCaption',false);
    await f.bot.handle(incoming('a'));
    if(reason==='unknown'){
      assert.equal(f.current().state,'sendError');
      assert.deepEqual(f.sent,[]);
      assert.equal(f.db().turns.length,0);
    }else{
      assert.deepEqual(f.sent,[['a',pair.out,reason==='rejected'?2:1]]);
      assert.equal(f.current().qqVoiceIssue,reason);
      assert.equal(f.current().handled,1);
      assert.equal(f.current().bubbles,1);
      assert.deepEqual(f.db().turns,[{user:'还没睡呀',assistant:pair.out}]);
    }
  });
}
test('Caption failure preserves the already-confirmed voice without resending it',async t=>{
  const f=fixture(t,{bot:{send:async()=>{throw Error('no caption');}}});
  f.bot.configure('qqVoice',true);
  await f.bot.handle(incoming('one'));
  await f.bot.handle(incoming('one'));
  assert.deepEqual(f.sent,[['one','voice',1]]);
  assert.equal(f.current().state,'sendError');
  assert.equal(f.current().bubbles,1);
  assert.deepEqual(f.db().turns,[{user:'还没睡呀',assistant:pair.out}]);
});
test('Disconnect discards the ticket even when upload completes late',async t=>{
  const started=Promise.withResolvers(),done=Promise.withResolvers();
  let posts=0;
  const f=fixture(t,{worker:{upload:()=>{started.resolve();return done.promise;}}});
  f.bot.configure('qqVoice',true);
  const job=f.bot.handle(incoming('a'));
  await started.promise;
  f.bot.disconnect();
  done.resolve(async()=>{posts++;return true;});
  await job;
  assert.equal(posts,0);
  assert.deepEqual(f.sent,[]);
  assert.equal(f.db().turns.length,0);
});
test('A new message during upload keeps each reply with its own anchor and ignores the stale ticket',async t=>{
  const started=Promise.withResolvers(),done=Promise.withResolvers();
  const posted=[];
  const f=fixture(t,{worker:{upload:async target=>{
    if(target.msgId==='old'){started.resolve();await done.promise;}
    return async()=>{posted.push(target.msgId);return true;};
  }}});
  f.bot.configure('qqVoice',true);
  const first=f.bot.handle(incoming('old'));
  await started.promise;
  assert.equal(f.bot.configure('qqVoice',false),'busy');
  const second=f.bot.handle(incoming('new'));
  await Promise.all([first,second]);done.resolve();
  await wait(0);
  assert.deepEqual(posted,['new']);
  assert.deepEqual(f.sent,[['old',pair.out,1],['new',pair.out,2]]);
  assert.equal(f.db().turns.length,2);
});
test('A hung upload times out before sending and keeps the preloaded voice',async t=>{
  const f=fixture(t,{worker:{prepareMs:15,upload:()=>new Promise(()=>{})}});
  f.bot.configure('qqVoice',true);
  const job=f.bot.handle(incoming('a'));
  const awake=setInterval(()=>{},25);
  try{await job;}finally{clearInterval(awake);}
  assert.equal(f.current().qqVoiceIssue,'upload');
  assert.deepEqual(f.sent,[['a',pair.out,1]]);
  assert(!f.workers[0].closed);
});
test('On-demand QQ gives a slow cold start its own deadline and still cancels promptly',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const loading=[],synth=Promise.withResolvers(),started=Promise.withResolvers();
  let closes=0,uploads=0;
  const pool=createVoiceReplies({
    speech:()=>{
      const gate=Promise.withResolvers();
      loading.push(gate);
      return {ready:gate.promise,close(){closes++;},
        speak(){started.resolve();return synth.promise;}};
    },
    upload:async()=>{uploads++;return async()=>true;}
  });
  t.after(()=>pool.close());
  pool.select('iro','ja',false);
  const request=(ctl=new AbortController())=>pool.prepare({},'iro',{text:pair.ja},ctl.signal);
  const slow=request();
  t.mock.timers.tick(60000);
  assert.equal(closes,0);
  loading[0].resolve();
  await started.promise;
  t.mock.timers.tick(35000);
  synth.resolve('audio');
  assert.equal(typeof (await slow).send,'function');
  assert.equal(closes,1);
  const stuck=request();
  t.mock.timers.tick(90000);
  assert.equal((await stuck).issue,'speech');
  assert.equal(closes,2);
  const ctl=new AbortController(),cancelled=request(ctl);
  ctl.abort();
  assert.equal((await cancelled).issue,'');
  loading[1].resolve();loading[2].resolve();
  await Promise.resolve();
  assert.equal(closes,3);
  assert.equal(uploads,1);
  assert.equal(pool.phase,'idle');
});
test('A temporary worker is retired on failure, timeout, cancellation or call interruption',async t=>{
  for(const event of ['load','synthesis','timeout','cancel','call']){
    let closes=0,uploads=0;
    const waiting=Promise.withResolvers(),controller=new AbortController();
    const pool=createVoiceReplies({prepareMs:event==='timeout'?15:45000,
      speech:()=>({ready:event==='load'?Promise.reject(Error('load')):Promise.resolve(),
        async speak(){if(event==='synthesis')throw Error('synthesis');return waiting.promise;},
        close(){closes++;}}),upload:()=>{uploads++;}});
    t.after(()=>pool.close());
    pool.select('iro','ja',false);
    const result=pool.prepare({},'iro',{text:pair.ja},controller.signal);
    await Promise.resolve();
    if(event==='cancel')controller.abort();
    if(event==='call')pool.call(true);
    const awake=setTimeout(()=>{},1000);
    try{
      assert.equal((await result).issue,['call','cancel'].includes(event)?'':'speech',event);
    }finally{clearTimeout(awake);}
    if(event==='call'){
      assert.equal(pool.phase,'paused');
      pool.call(false);
    }
    waiting.resolve('late clip');
    await wait(0);
    assert.equal(closes,1,event);
    assert.equal(uploads,0,event);
    assert.equal(pool.phase,event==='load'?'failed':'idle',event);
  }
});
test('Changing residency during a call defers release until hangup and never warms on-demand QQ',async t=>{
  const f=fixture(t),pool=f.voiceReplies;
  f.bot.configure('qqVoice',true);
  const options={language:'ja',voiceId:'iro',accelerated:true,signal:new AbortController().signal};
  pool.call(true);
  const lease=pool.borrow(options);
  assert.equal(f.bot.configure('qqVoiceResident',false),'ok');
  assert(!f.workers[0].closed);
  assert.equal(await lease.speak('まだ話せるよ。','warm'),'clip');
  pool.call(false);
  await wait(0);
  assert(f.workers[0].closed);
  assert.equal(pool.phase,'idle');
  pool.call(true);
  assert.equal(pool.borrow(options),undefined);
  pool.call(false);
  await wait(0);
  assert.equal(f.workers.length,1);
  assert.equal(pool.phase,'idle');
});
test('Native calls keep the resident worker but a change to QQ settings still retires it',async t=>{
  const f=fixture(t);
  const pool=f.voiceReplies;
  assert.equal(f.workers.length,0);
  f.bot.configure('qqVoice',true);
  assert.equal(pool.phase,'loading');
  await wait(0);
  assert.equal(pool.phase,'ready');
  assert.equal(f.workers.length,1);
  assert.equal(f.sent.length,0);
  assert.equal(f.uploads.length,0);
  pool.call(true);
  assert(!f.workers[0].closed);
  assert.equal(pool.phase,'paused');
  f.bot.configure('ttsJa','nagi');
  assert(f.workers[0].closed);
  assert.equal(f.workers.length,1);
  pool.call(false);
  await wait(0);
  assert.equal(f.workers.length,2);
  assert.equal(f.workers[1].options.voiceId,'nagi');
  pool.call(true);
  f.bot.configure('qqVoice',false);
  pool.call(false);
  await wait(0);
  assert.equal(f.workers.length,2);
  assert.equal(pool.phase,'off');
  assert(f.workers.every(w=>w.closed));
});
test('a call borrows the same in-flight warm-up, without waking QQ until it returns',async t=>{
  const waiting=Promise.withResolvers(),phases=[];
  let starts=0,stops=0;
  const pool=createVoiceReplies({available:()=>true,onPhase:p=>phases.push(p),speech:()=>{
    starts++;
    return {ready:waiting.promise,close(){stops++;},async speak(){return 'spoken';}};
  }});
  t.after(()=>pool.close());
  const ctl=new AbortController();
  pool.select('iro');
  pool.call(true);
  const lease=pool.borrow({language:'ja',voiceId:'iro',accelerated:true,signal:ctl.signal});
  waiting.resolve({sound:'hello',fmt:'wav',duration:400,accelerated:true});
  assert.equal((await lease.ready).sound,'hello');
  assert.equal(pool.phase,'paused');
  assert.equal((await pool.audition('ja','iro')).result,'busy');
  assert.deepEqual(await pool.prepare({},'iro',{text:'話そう'},ctl.signal),{});
  ctl.abort();lease.close();pool.call(false);await wait(0);
  assert.equal(lease.closed,true);
  assert.equal(starts,1);assert.equal(stops,0);
  assert.deepEqual(phases,['loading','paused','ready']);
  assert.equal((await pool.audition('ja','iro')).sound,'hello');
  pool.close();assert.equal(stops,1);
});

test('late QQ audio and late call audio cannot cross the ownership change',async t=>{
  const jobs=[],uploads=[];
  const f=fixture(t,{worker:{speech:()=>({
    ready:Promise.resolve({fmt:'wav',sound:'greeting'}),
    speak(text,tone,signal){
      const result=Promise.withResolvers();
      jobs.push({text,tone,signal,...result});return result.promise;
    },close(){this.closed=true;}
  }),upload:async(_,clip)=>{uploads.push(clip);return async()=>true;}}});
  const pool=f.voiceReplies,ctl=new AbortController();
  pool.select('iro');
  const initial=pool.prepare({},'iro',{text:'QQ',tone:'quiet'},ctl.signal);
  await wait(0);assert.equal(jobs.length,1);
  pool.call(true);
  assert.deepEqual(await initial,{issue:''});
  assert(jobs[0].signal.aborted);
  jobs[0].resolve('not a call clip');
  const opts={language:'ja',voiceId:'iro',accelerated:true,signal:ctl.signal};
  const lease=pool.borrow(opts);
  const old=lease.speak('call','tease',new AbortController().signal);
  assert.equal(jobs[1].tone,'tease');
  lease.close();assert(jobs[1].signal.aborted);
  const next=pool.borrow(opts);
  lease.close();
  assert(!next.closed);
  jobs[1].resolve('not a QQ clip');
  await assert.rejects(old,{name:'AbortError'});
  await assert.rejects(lease.speak('late','soft'),{name:'AbortError'});
  ctl.abort();pool.call(false);
  const after=pool.prepare({},'iro',{text:'again',tone:'warm'},new AbortController().signal);
  await wait(0);
  assert.equal(jobs.length,3);assert.equal(jobs[2].text,'again');
  jobs[2].resolve('new reply');
  assert.equal(typeof (await after).send,'function');
  assert.deepEqual(uploads,['new reply']);
});

test('turning off QQ or switching speakers retires a borrowed reference only after the call',async t=>{
  for(const replacement of [null,'nagi']){
    const f=fixture(t),pool=f.voiceReplies;
    pool.select('iro');
    pool.call(true);
    const lease=pool.borrow({language:'ja',voiceId:'iro',accelerated:true,signal:new AbortController().signal});
    assert.equal(lease.model,'irodori');
    pool.select(replacement);
    assert(!f.workers[0].closed);assert.equal(f.workers.length,1);
    assert.equal(await lease.speak('まだ話せるよ。','warm'),'clip');
    lease.close();pool.call(false);await wait(0);
    assert(f.workers[0].closed);
    assert.equal(f.workers.length,replacement?2:1);
    assert.equal(pool.phase,replacement?'ready':'off');
    if(replacement)assert.equal(f.workers.at(-1).options.voiceId,replacement);
  }
});

test('another speaker, engine, RVC or non-accelerated call frees QQ before allocating GPU memory',async t=>{
  for(const change of [{voiceId:'nagi'},{language:'zh'},{language:'vc',voiceId:undefined},{accelerated:false}]){
    const f=fixture(t),pool=f.voiceReplies;
    pool.select('iro');pool.call(true);
    const opts={language:'ja',voiceId:'iro',accelerated:true,signal:new AbortController().signal};
    assert.equal(pool.borrow({...opts,...change}),undefined);
    assert(f.workers[0].closed);assert.equal(pool.phase,'paused');
    const shared=pool.borrow(opts);
    await shared.ready;
    shared.close();pool.call(false);await wait(0);
    assert.equal(f.workers.length,2);assert(!f.workers[1].closed);
    assert.equal(pool.phase,'ready');
  }
});

test('a broken shared warm-up is retired and QQ can recover after the call',async t=>{
  const first=Promise.withResolvers();
  let starts=0;
  const pool=createVoiceReplies({available:()=>true,speech:()=>({
    ready:++starts===1?first.promise:Promise.resolve({fmt:'wav'}),close(){this.closed=true;}
  })});
  t.after(()=>pool.close());
  pool.select('iro');pool.call(true);
  const lease=pool.borrow({language:'ja',voiceId:'iro',accelerated:true,signal:new AbortController().signal});
  first.reject(Error('worker exited'));
  await assert.rejects(lease.ready,/worker exited/);
  assert(lease.closed);assert.equal(pool.phase,'paused');
  pool.call(false);await wait(0);
  assert.equal(starts,2);assert.equal(pool.phase,'ready');
});

test('One model response contains both languages, preserving vision, memory, search and call decisions',async t=>{
  const bodies=[];
  t.mock.method(globalThis,'fetch',async(url,{body})=>{
    bodies.push(JSON.parse(body));
    if(url.endsWith('input_tokens'))return Response.json({input_tokens:32});
    return Response.json({output:[{type:'message',content:[{text:JSON.stringify({...pair,more:['x'],late:true})}]}]});
  });
  const ctx={qqVoice:true,web:{plan:true},callSkill:true};
  const r=await answer('test',[],'咱们打个电话吧',ctx);
  assert.equal(bodies.length,1);
  assert.equal(r.ja,pair.ja);assert.equal(r.more,undefined);
  const schema=bodies[0].text.format.schema;
  for(const key of ['out','ja','tone','callIntent','notes','searchQuery'])assert(schema.required.includes(key));
  assert(!('more' in schema.properties));
  await countInput('test',[],'咱们打个电话吧',ctx);
  assert.deepEqual(bodies.at(-1).text.format.schema,schema);
  await answer('test',[],'看',{...ctx,images:[{type:'input_image',image_url:'data:image/png;base64,AAAA'}]});
  assert(bodies.at(-1).text.format.schema.required.includes('scene'));
  assert(bodies.at(-1).text.format.schema.required.includes('ja'));
  for(const plain of [{},{mode:'active',qqVoice:true},{mode:'test',qqVoice:true}]){
    const result=await answer('test',[],'在吗',plain);
    assert.equal(result.ja,undefined);assert.equal(result.tone,undefined);
    assert(!('ja' in bodies.at(-1).text.format.schema.properties));
  }
});

test('a desktop audition reuses the resident greeting, never uploads it, and restores QQ speech after auditioning Chinese',async t=>{
  const created=[],phases=[];
  const audio=createVoiceReplies({
    available:(lang,id)=>id==='iro',
    onPhase:phase=>phases.push(phase),
    upload:()=>assert.fail('no upload'),
    speech:({language})=>{
      const worker={language,ready:Promise.resolve({fmt:'wav',sound:language,duration:1420}),
        closed:false,close(){this.closed=true;},speak(){assert.fail('no free-form text');}};
      created.push(worker);return worker;
    }
  });
  t.after(()=>audio.close());
  audio.select('iro');
  assert.deepEqual(await audio.audition('ja','iro'),{result:'ok',sound:'ja',duration:1420});
  assert.equal(created.length,1);assert.equal(created[0].closed,false);
  assert.equal((await audio.audition('ja','bad-id')).result,'missing');
  assert.equal((await audio.audition('vc','iro')).result,'missing');
  assert.equal((await audio.audition('zh','iro')).sound,'zh');
  await wait(0);
  assert.deepEqual(created.map(w=>[w.language,w.closed]),[['ja',true],['zh',true],['ja',false]]);
  assert.deepEqual(phases,['loading','ready','paused','loading','ready']);
  audio.select('iro','ja',false);
  assert.equal((await audio.audition('ja','iro')).sound,'ja');
  await wait(0);
  assert.equal(audio.phase,'idle');
  assert.equal(created.length,4);
  assert(created.every(worker=>worker.closed));
});
test('calls, QQ replies, account changes and cancellation always take priority over a local warm-up preview',async t=>{
  for(const event of ['call','message','switch','cancel','close']){
    const created=[],sent=[];
    const voice=createVoiceReplies({
      available:()=>true,upload:async(_,clip)=>sent.push(clip),
      speech:({language})=>{
        const p=Promise.withResolvers();
        const worker={ready:p.promise,closed:false,close(){this.closed=true;p.reject(Error('stopped'));},speak:async()=> 'actual reply'};
        if(language==='ja')p.resolve({fmt:'wav',sound:'unpublished',duration:1220});
        created.push(worker);return worker;
      }});
    t.after(()=>voice.close());
    voice.select('iro');
    const pending=voice.audition('zh','iro');
    assert.equal((await voice.audition('ja','iro')).result,'busy');
    if(event==='call')voice.call(true);
    if(event==='message')await voice.prepare({},'iro',{text:'hello',tone:'soft'},new AbortController().signal);
    if(event==='switch')voice.select('nagi');
    if(event==='cancel')voice.cancelAudition();
    if(event==='close')voice.close();
    assert.deepEqual(await pending,{result:'cancelled'});
    assert.equal(created[1].closed,true);
    assert.deepEqual(sent,event==='message'?['actual reply']:[]);
    if(event==='call'){
      assert.deepEqual(await voice.audition('zh','iro'),{result:'busy'});
      voice.call(false);
      await wait(0);
    }
    assert.equal(created.filter(w=>!w.closed).length,event==='close'?0:1);
  }
});

const bilingualMenu=[{id:'iro'},{id:'nagi',language:'ja'},{id:'yun',language:'zh'}];
const availableIn=(language,id)=>bilingualMenu.some(v=>v.id===id&&(!v.language||language===v.language));
const zhShort={out:'这道题你自己做，我就在旁边看着。',speak:true};

test('On-demand Mandarin chooses a tone before loading any worker and respects text-only answers',async t=>{
  const requests=[];
  const f=fixture(t,{bot:{ttsVoices:bilingualMenu,ask:async(_,text,ctx)=>{
    requests.push([ctx.qqVoiceTone,f.workers.length]);
    return {...zhShort,speak:text!=='先打字',tone:'soft'};
  }},worker:{available:(lang,id)=>availableIn(lang,id)&&{dynamicTone:id==='yun'}}});
  f.bot.configure('qqVoiceResident',false);
  f.bot.configure('qqVoiceLanguage','zh');
  f.bot.configure('qqTtsZh','yun');
  f.bot.configure('qqVoice',true);
  await f.bot.handle(incoming('a','先打字'));
  await f.bot.handle(incoming('b','再说一遍？'));
  assert.deepEqual(requests,[[true,0],[true,0]]);
  assert.deepEqual(f.spoken,[{text:zhShort.out,tone:'soft'}]);
  assert.equal(f.workers[0].options.language,'zh');
  assert(f.workers[0].closed);
});

test('QQ asks for tone only with the active directed Mandarin speaker, never in the caption or memory',async t=>{
  const requests=[],spoken=[];
  const response={out:'主人，我可没偷吃呀。',tone:'tease',speak:true};
  const f=fixture(t,{bot:{ttsVoices:bilingualMenu,ask:async(h,text,ctx)=>{
    requests.push(ctx.qqVoiceTone);return {...response};
  }},worker:{available:availableIn,speech:({voiceId})=>({
    model:'breeze',dynamicTone:voiceId==='yun',ready:Promise.resolve(),
    async speak(text,tone){spoken.push({text,tone});return 'local';},close(){this.closed=true;}
  })}});
  assert.equal(f.bot.configure('qqVoiceLanguage','zh'),'ok');
  assert.equal(f.bot.configure('qqTtsZh','yun'),'ok');
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  await f.bot.handle(incoming('a','刚才谁吃了鱼丸？'));
  assert.deepEqual(requests,[true]);
  assert.deepEqual(spoken,[{text:response.out,tone:'tease'}]);
  assert.deepEqual(f.sent,[['a','voice',1],['a',response.out,2]]);
  assert.deepEqual(f.db().turns,[{user:'刚才谁吃了鱼丸？',assistant:response.out}]);
  assert.equal(f.bot.configure('qqTtsZh','iro'),'ok');
  await f.bot.handle(incoming('b','真的？'));
  assert.deepEqual(requests,[true,undefined]);
});

test('one Mandarin QQ request selects an allowlisted tone, including pictures and text fallback',async t=>{
  const bodies=[];let result={...zhShort,tone:'soft',ja:'読まない'};
  t.mock.method(globalThis,'fetch',async(url,{body})=>{
    bodies.push(JSON.parse(body));
    return Response.json({output:[{type:'message',content:[{text:JSON.stringify(result)}]}]});
  });
  const ctx={qqVoice:true,qqVoiceLanguage:'zh',qqVoiceTone:true,web:{plan:true}};
  for(const images of [undefined,[{type:'input_image',image_url:'data:image/png;base64,AAAA'}]]){
    const r=await answer('test',[],'陪我坐一会儿吧',{...ctx,images});
    assert.equal(r.tone,'soft');assert.equal(r.ja,undefined);
    assert.deepEqual(voiceLine(r,'zh'),{text:zhShort.out,tone:'soft'});
    const schema=bodies.at(-1).text.format.schema;
    assert(schema.required.includes('tone'));
    assert.deepEqual(schema.properties.tone.enum,['quiet','warm','tease','bright','soft']);
    assert(!('ja' in schema.properties));
  }
  assert.equal(bodies.length,2);
  for(const change of [{speak:false},{tone:'[惊喜]'},{tone:{}},{searchQuery:'最新消息'}]){
    result={...zhShort,tone:'warm',...change};
    assert.equal((await answer('test',[],'好呀',ctx)).tone,undefined);
  }
});

test('QQ Chinese uses the original text, keeps one turn and saves a distinct voice per language',async t=>{
  const asked=[];
  const f=fixture(t,{bot:{ttsVoices:bilingualMenu,ask:async(h,text,ctx)=>{
    asked.push(ctx.qqVoiceLanguage);
    return ctx.qqVoiceLanguage==='zh'?{...zhShort,ja:'無関係です。'}:{...pair};
  }},worker:{available:availableIn}});
  assert.equal(f.current().qqVoiceLanguage,'ja');
  assert.equal(f.current().qqTtsJa,'@call');
  assert.equal(f.bot.configure('qqTtsJa','nagi'),'ok');
  assert.equal(f.bot.configure('qqTtsZh','yun'),'ok');
  assert.equal(f.bot.configure('qqVoiceLanguage','zh'),'ok');
  assert.equal(f.workers.length,0);
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  assert.deepEqual(f.workers[0].options,{language:'zh',voiceId:'yun',accelerated:true});
  await f.bot.handle(incoming('cn1'));
  assert.deepEqual(asked,['zh']);
  assert.deepEqual(f.sent,[['cn1','voice',1],['cn1',zhShort.out,2]]);
  assert.equal(f.spoken[0].text,zhShort.out);
  assert.deepEqual(f.db().turns,[{user:'还没睡呀',assistant:zhShort.out}]);
  assert.equal(f.bot.configure('qqVoiceCaption',false),'ok');
  await f.bot.handle(incoming('cn2'));
  assert.deepEqual(f.sent.slice(2),[['cn2','voice',1]]);
  assert.equal(f.db().turns[1].assistant,zhShort.out);
  assert.equal(f.bot.configure('qqVoiceLanguage','ja'),'ok');
  assert(f.workers[0].closed);
  assert.equal(f.workers[1].options.voiceId,'nagi');
  await f.bot.handle(incoming('jp'));
  assert.equal(f.spoken.at(-1).text,pair.ja);
  assert.deepEqual(asked,['zh','zh','ja']);
  f.bot.disconnect();const next=f.create();
  assert.equal(f.current().qqTtsZh,'yun');assert.equal(f.current().qqTtsJa,'nagi');
  assert.equal(f.current().qqVoiceLanguage,'ja');
  assert.equal(f.current().ttsZh,'iro');assert.equal(f.current().ttsJa,'iro');
  assert.equal(next.configure('qqVoiceLanguage','zh'),'ok');
  assert.equal(f.workers.at(-1).options.voiceId,'yun');
  assert.equal(f.current().qqVoiceCaption,false);
  assert(!JSON.stringify(f.db()).includes('無関係'));
});

test('For both languages following the call is reversible, and a shared WAV cannot keep the wrong engine',async t=>{
  const f=fixture(t,{bot:{ttsVoices:bilingualMenu},worker:{available:availableIn}});
  const change=(name,value)=>assert.equal(f.bot.configure(name,value),'ok');
  change('qqVoice',true);
  change('qqVoiceLanguage','zh');
  assert.equal(f.workers.length,2);
  assert(f.workers[0].closed);
  assert.deepEqual(f.workers[1].options,{language:'zh',voiceId:'iro',accelerated:true});
  change('ttsZh','yun');assert.equal(f.current().qqVoiceId,'yun');
  change('qqTtsZh','iro');assert.equal(f.current().ttsZh,'yun');
  const worker=f.workers.at(-1);
  change('ttsZh','iro');change('ttsZh','yun');change('ttsJa','nagi');
  assert.equal(worker,f.workers.at(-1));assert(!worker.closed);
  change('qqTtsZh','@call');assert(worker.closed);
  assert.equal(f.current().qqVoiceId,'yun');
  f.voiceReplies.call(true);
  const count=f.workers.length;
  change('qqVoiceLanguage','ja');
  assert.equal(f.workers.length,count);
  f.voiceReplies.call(false);await wait(0);
  assert.equal(f.workers.at(-1).options.language,'ja');
  assert.equal(f.workers.at(-1).options.voiceId,'nagi');
  assert(f.workers.slice(0,-1).every(w=>w.closed));
  assert.deepEqual(f.sent,[]);
});

test('QQ voice commands change only the owner language and never enable audio implicitly',async t=>{
  const f=fixture(t,{worker:{available:availableIn}});
  await f.bot.handle(incoming('stranger','/语音回复 中文','someone'));
  assert.equal(f.current().qqVoiceLanguage,'ja');
  assert.deepEqual(f.sent,[]);
  for(const cmd of ['中文','开','日语','中文','状态'])await f.bot.handle(incoming('m'+f.sent.length,'/语音回复 '+cmd));
  assert.match(f.sent[0][1],/中文语音回复已关/);
  assert.match(f.sent[1][1],/中文语音回复已开/);
  assert.match(f.sent[2][1],/日语语音回复已开/);
  assert.equal(f.current().qqVoiceLanguage,'zh');assert.equal(f.current().callSound,'ja');
  assert.equal(f.current().qqVoiceCaption,true);
  assert.deepEqual(f.queries,[]);assert.deepEqual(f.uploads,[]);
  assert.deepEqual(f.db().turns,[]);
  await f.bot.handle(incoming('help','/帮助'));
  assert.match(f.sent.at(-1)[1],/语音回复 中文/);
  assert.doesNotMatch(f.sent.at(-1)[1],/深度/);
});

test('explicit removal switches only matching choices, in each language, without unpinning QQ',t=>{
  const voices=[...bilingualMenu,{id:'another'}];
  const f=fixture(t,{bot:{ttsVoices:voices},worker:{available:availableIn}});
  assert.equal(f.bot.configure('ttsZh','another'),'ok');
  assert.equal(f.bot.configure('qqTtsZh','iro'),'ok');
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  assert.equal(f.workers.at(-1).options.voiceId,'iro');
  const original=voices.shift();
  f.bot.refreshVoices('iro');
  assert.equal(f.current().ttsZh,'another');
  assert.equal(f.current().ttsJa,'nagi');
  assert.equal(f.current().qqTtsJa,'@call');
  assert.equal(f.current().qqTtsZh,'yun');
  assert.equal(f.workers.at(-1).options.voiceId,'nagi');
  assert(f.workers[0].closed);
  f.bot.disconnect();
  voices.unshift(original);
  f.create();
  assert.equal(f.current().ttsJa,'nagi');
  assert.equal(f.current().qqTtsZh,'yun');
  assert.equal(f.current().ttsZh,'another');
});

test('a companion created after a language restriction starts with a compatible default for each picker',t=>{
  const voices=[{id:'iro',language:'ja'},{id:'yun',language:'zh'}];
  const f=fixture(t,{bot:{ttsVoices:voices},worker:{available:availableIn}});
  assert.equal(f.current().ttsJa,'iro');
  assert.equal(f.current().ttsZh,'yun');
  assert.equal(f.current().qqTtsZh,'@call');
  assert.equal(f.bot.configure('qqVoiceLanguage','zh'),'ok');
  assert.equal(f.current().qqVoiceId,'yun');
  delete voices[0].language;
  f.bot.refreshVoices();
  assert.equal(f.current().ttsZh,'yun');
});

test('narrowing one language preserves compatible choices and does not reclaim them when broadened',t=>{
  const voices=bilingualMenu.map(v=>({...v}));
  const f=fixture(t,{bot:{ttsVoices:voices},worker:{available:availableIn}});
  for(const name of ['ttsZh','ttsJa','qqTtsZh','qqTtsJa'])assert.equal(f.bot.configure(name,'iro'),'ok');
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  const active=f.workers.at(-1);
  voices[0].language='ja';
  f.bot.refreshVoices('iro');
  assert.equal(f.current().ttsZh,'yun');
  assert.equal(f.current().qqTtsZh,'yun');
  assert.equal(f.current().ttsJa,'iro');
  assert.equal(f.current().qqTtsJa,'iro');
  assert.equal(f.workers.at(-1),active);
  assert(!active.closed);
  voices[0].language='zh';
  f.bot.refreshVoices('iro');
  assert.equal(f.current().ttsJa,'nagi');
  assert.equal(f.current().qqTtsJa,'nagi');
  assert.equal(f.workers.at(-1).options.voiceId,'nagi');
  assert(active.closed);
  delete voices[0].language;
  f.bot.refreshVoices();
  f.bot.disconnect();
  f.create();
  assert.equal(f.current().ttsZh,'yun');
  assert.equal(f.current().qqTtsZh,'yun');
  assert.equal(f.current().ttsJa,'nagi');
  assert.equal(f.current().qqTtsJa,'nagi');
});

test('removing the last compatible voice stops speech until another compatible voice is present',async t=>{
  const voices=[{id:'iro'},{id:'yun',language:'zh'}];
  const f=fixture(t,{bot:{ttsVoices:voices},worker:{available:availableIn}});
  assert.equal(f.bot.configure('qqTtsJa','iro'),'ok');
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  voices.shift();
  f.bot.refreshVoices('iro');
  assert.equal(f.current().ttsZh,'yun');
  assert.equal(f.current().ttsJa,'');
  assert.equal(f.current().qqVoiceId,'');
  assert.equal(f.current().qqVoiceReady,false);
  assert(f.workers.every(w=>w.closed));
  await f.bot.handle(incoming('removed'));
  assert.deepEqual(f.sent,[['removed',pair.out,1]]);
  voices.push({id:'nagi',language:'ja'});
  f.bot.refreshVoices();
  assert.equal(f.current().ttsJa,'nagi');
  assert.equal(f.current().qqTtsJa,'nagi');
  assert.equal(f.current().qqVoiceReady,true);
});

test('Language and speaker validation, missing pinned voice and reimport never pick a substitute',async t=>{
  const voices=bilingualMenu.slice();
  const f=fixture(t,{bot:{ttsVoices:voices},worker:{available:availableIn}});
  for(const [key,invalid] of [['qqTtsJa','yun'],['qqTtsZh','nagi'],['qqVoiceLanguage','vc'],['qqVoiceLanguage',['ja']],
    ['qqVoiceLanguage',true],['qqTtsJa','../outside'],['qqTtsZh',false],['qqTtsZh','missing'],['qqVoiceId','yun']])
    assert.equal(f.bot.configure(key,invalid),'invalid');
  assert.equal(f.bot.configure('qqVoiceLanguage','zh'),'ok');
  assert.equal(f.bot.configure('qqTtsZh','yun'),'ok');
  assert.equal(f.bot.configure('qqVoice',true),'ok');
  f.bot.disconnect();const dropped=voices.pop();
  const next=f.create();
  assert.equal(f.current().qqVoice,true);
  assert.equal(f.current().qqVoiceReady,false);
  assert.equal(f.current().qqTtsZh,'yun');
  assert.equal(f.current().qqVoiceId,'');
  assert(f.workers.every(w=>w.closed));
  await next.handle(incoming('missing'));
  assert.equal(f.queries.at(-1).ctx.qqVoice,undefined);
  assert.deepEqual(f.sent,[['missing',pair.out,1]]);
  voices.push(dropped);next.refreshVoices();
  assert.equal(f.current().qqVoiceReady,true);
  assert.equal(f.workers.at(-1).options.voiceId,'yun');
  assert(!f.workers.at(-1).closed);
});

test('Mandarin asks for a speak flag, never an extra translation or hidden speaker metadata',async t=>{
  const bodies=[];let result={...zhShort,ja:'不应该读',tone:'quiet'};
  t.mock.method(globalThis,'fetch',async(url,{body})=>{
    bodies.push(JSON.parse(body));
    if(url.endsWith('input_tokens'))return Response.json({input_tokens:42});
    return Response.json({output:[{type:'message',content:[{text:JSON.stringify(result)}]}]});
  });
  const ctx={qqVoice:true,qqVoiceLanguage:'zh',web:{plan:true},callSkill:true,qqTtsZh:'my-private-wav'};
  const r=await answer('test',[],'咱们打个电话吧',ctx);
  assert.equal(r.speak,true);assert.equal(r.ja,undefined);assert.equal(r.tone,undefined);
  const schema=bodies[0].text.format.schema;
  for(const key of ['out','speak','callIntent','notes','searchQuery'])assert(schema.required.includes(key));
  assert.equal(schema.properties.speak.type,'boolean');
  for(const key of ['ja','tone','more'])assert(!(key in schema.properties));
  assert.doesNotMatch(JSON.stringify(bodies[0]),/my-private-wav/);
  await countInput('test',[],'咱们打个电话吧',ctx);
  assert.deepEqual(bodies.at(-1).text.format.schema,schema);
  await answer('test',[],'看这张图',{...ctx,images:[{type:'input_image',image_url:'data:image/png;base64,AAAA'}]});
  assert(bodies.at(-1).text.format.schema.required.includes('scene'));
  assert(bodies.at(-1).text.format.schema.required.includes('speak'));
  for(const plain of [{},{...ctx,mode:'active'},{...ctx,qqVoiceLanguage:'ja'},{...ctx,qqVoice:false}]){
    assert.equal((await answer('test',[],'在吗',plain)).speak,undefined);
    assert(!('speak' in bodies.at(-1).text.format.schema.properties));
  }
  result={...zhShort,searchQuery:'明天天气'};
  assert.equal((await answer('test',[],'天气',ctx)).speak,undefined);
  result={...zhShort,speak:'true'};
  assert.equal((await answer('test',[],'你好',ctx)).speak,undefined);
});

test('Chinese opt-out, code, credentials, multi-part and non-Mandarin output stay text only',()=>{
  assert.equal(voiceLine(zhShort,'zh').text,zhShort.out);
  assert.equal(voiceLine(zhShort,'fallback'),null);
  for(const change of [{speak:false},{speak:undefined},{speak:1},{out:'长'.repeat(91)},{out:'/视频通话'},
    {out:'参考 https://example.invalid'},{out:'查 example.com'},{out:'你好 12345678'},
    {out:'口令：abc123'},{out:'一行\n两行'},{out:'- 清单'},{out:'**标题**'},
    {out:'<style>普通话'},{out:'[笑]你好呀'},{out:'今日はね'},{out:'hello'},{more:['还有']}])
    assert.equal(voiceLine({...zhShort,...change},'zh'),null);
});

test('Chinese picture replies and text-only messages coexist, failed upload sends original text once',async t=>{
  const f=fixture(t,{bot:{
    readImages:async()=>[{type:'input_image',image_url:'data:image/png;base64,AAAA'}],
    ask:async(h,q,c)=>c.images?{...zhShort,scene:'一本书'}:{...zhShort,speak:q!=='请发文字'}
  },worker:{available:availableIn}});
  assert.equal(f.bot.configure('qqVoiceLanguage','zh'),'ok');assert.equal(f.bot.configure('qqVoice',true),'ok');
  await f.bot.handle({...incoming('pic','看这个'),attachments:[{content_type:'image/png'}]});
  await f.bot.handle(incoming('text','请发文字'));
  assert.deepEqual(f.sent,[['pic','voice',1],['pic',zhShort.out,2],['text',zhShort.out,1]]);
  assert.equal(f.spoken.length,1);
  assert.equal(f.db().turns.length,2);
  assert.doesNotMatch(JSON.stringify(f.db()),/base64|clip/);
  const fail=fixture(t,{bot:{ask:async()=>zhShort},worker:{available:availableIn,upload:async()=>{throw Error('offline');}}});
  fail.bot.configure('qqVoiceLanguage','zh');fail.bot.configure('qqVoice',true);fail.bot.configure('qqVoiceCaption',false);
  await fail.bot.handle(incoming('fail'));
  assert.deepEqual(fail.sent,[['fail',zhShort.out,1]]);
  assert.equal(fail.current().qqVoiceIssue,'upload');
});

test('A Chinese resident worker shares its own preview, rejects stale Japanese jobs and resumes on interruption',async t=>{
  const created=[];
  const pool=createVoiceReplies({available:availableIn,upload:()=>assert.fail('unexpected upload'),
    speech:({language,voiceId})=>{
      const worker={language,voiceId,ready:Promise.resolve({sound:language,fmt:'wav',duration:500}),closed:false,
        close(){this.closed=true;},speak(){throw Error('no playback')}};
      created.push(worker);return worker;
    }});
  t.after(()=>pool.close());
  pool.select('iro','zh');
  assert.equal((await pool.audition('zh','iro')).sound,'zh');
  assert.equal(created.length,1);assert.equal(created[0].closed,false);
  assert.deepEqual(await pool.prepare({},'iro',{text:'違う'},new AbortController().signal,'ja'),{});
  assert.equal((await pool.audition('ja','iro')).sound,'ja');
  await wait(0);
  assert.equal(created.length,3);assert(created[0].closed&&created[1].closed);
  assert.equal(created[2].language,'zh');assert.equal(created[2].closed,false);
});
