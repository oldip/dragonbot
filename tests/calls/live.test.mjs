import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait,setImmediate as flush} from 'node:timers/promises';
import {EventEmitter} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createCalls,voiceCommand,fallback,hasCallLink,inviteText} from '../../src/calls/live.mjs';
import {liveSession,transcriptLedger,connectLive} from '../../src/calls/live-model.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {chineseFor} from '../../src/chinese.mjs';
import {persona} from '../../src/chat/persona.mjs';
import {initial} from '../../src/memory/memory.mjs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const qr=require('qrcode-terminal/vendor/QRCode/index.js');
const testHost='https://example-quick-private-astra.trycloudflare.com';
const control=randomBytes(24).toString('hex');
const turn=(user,assistant)=>({user,assistant});
const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 F1:02\r\na=ice-ufrag:ef65\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
const expires=async p=>{try{const r=await p;assert.ok(!r.ok);}catch(e){assert.ok(e instanceof TypeError);}};
async function server(t,options={}){
  let time=100000,issued=0,closed=0,aborted=0,connection;
  const events=[],commits=[];
  const calls=createCalls({key:'this-should-never-leave',readContext:()=>({secret:'private note'}),
    onCommit:(turns,ctx)=>commits.push({turns,ctx}),
    now:()=>time,onStatus:(phase)=>events.push(phase),
    expose:async({port})=>({origin:'http://127.0.0.1:'+port,stop(){aborted++;}}),
    provider:async opts=>{
      issued++;connection=opts;
      await wait(25);
      return {sdp:'answer',close(){closed++;opts.onClosed({graceful:true,turns:[turn('来啦','接住你。')]});}};
    },...options});
  t.after(()=>calls.stop());
  const link=await calls.invite({accelerated:options.accelerated,video:options.video});
  const {origin,hash}=new URL(link),token=hash.slice(1);
  const post=(path,body,headers={})=>fetch(origin+'/api/'+path,{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  const start=(extras={})=>post('session',{token,control,sdp:offer,...extras});
  return {calls,link,origin,post,start,events,commits,check:()=>post('check',{token}),
    advance:n=>time+=n,get issued(){return issued;},get closed(){return closed;},
    get aborted(){return aborted;},get live(){return connection;},token};
}

test('per-companion conversion uses a local dictionary on the actual call page',async t=>{
  const chinese=chineseFor({id:'astra'});
  const g=await server(t,{chinese});
  const html=await (await fetch(g.origin)).text();
  assert.ok(html.includes('/opencc.js')&&html.indexOf('/opencc.js')<html.indexOf('/phone.js'));
  const prefs=await (await g.check()).json();
  assert.equal(typeof prefs.chinese,'boolean');
  assert.deepEqual(prefs.chineseScript,chinese.options);
  const lib=await fetch(g.origin+'/opencc.js');
  assert.equal(lib.status,200);
  assert.equal(await lib.text(),chinese.browser.toString());
});

test('a QR and a repeated QQ invitation share one original deadline even after a settings change',async t=>{
  let inviteMinutes=2,deadline,wait;
  const g=await server(t,{callTuning:()=>({inviteMinutes}),onStatus:(phase,url,meta,until)=>{
    if(phase==='ready')deadline=until;
  },expose:async({port,inviteLifetime})=>{wait=inviteLifetime;return {origin:'http://127.0.0.1:'+port,stop(){}};}});
  assert.equal(deadline,100000+120000);assert.equal(wait,120000);
  assert.equal(g.calls.inviteRemaining,120000);
  inviteMinutes=1440;g.advance(65000);
  assert.equal(await g.calls.invite(),g.link);
  const r=await (await g.post('check',{token:g.token,inviteMinutes:60})).json();
  assert.equal(r.remaining,55000);
  const first=g.calls.inviteSignal;
  assert.equal(first.aborted,false);
  assert.match(inviteText(g.link,{remaining:g.calls.inviteRemaining}),/还剩 55 秒/);
  g.advance(55000);
  assert.equal(g.calls.inviteRemaining,0);
  await expires(g.check());
  assert.equal(first.aborted,true);
  assert.equal(g.calls.phase,'idle');assert.equal(g.issued,0);
  const next=await g.calls.invite();
  assert.notEqual(next,g.link);assert.equal(g.calls.inviteRemaining,86400000);
  assert.equal(wait,86400000);
  assert.notEqual(g.calls.inviteSignal,first);
  assert.equal(g.calls.inviteSignal.aborted,false);
  assert.match(inviteText(next,{remaining:g.calls.inviteRemaining}),/还剩 1 天/);
  g.advance(3600001);assert.match(inviteText(next,{remaining:g.calls.inviteRemaining}),/还剩 23 小时/);
  g.advance(82799998);assert.equal(g.calls.inviteRemaining,1);
  assert.equal(await g.calls.invite(),next);
  g.advance(1);assert.equal(g.calls.inviteRemaining,0);
  assert.notEqual(await g.calls.invite(),next);
});

test('opening a page right before expiry still gives an accepted call its full separate duration',async t=>{
  const g=await server(t,{callTuning:()=>({inviteMinutes:1,callMinutes:23})});
  g.advance(59999);
  assert.equal((await (await g.check()).json()).remaining,1);
  const reply=await g.start();assert.equal(reply.status,201);
  assert.equal((await reply.json()).remaining,23*60000);
  assert.equal(g.calls.inviteRemaining,0);
  g.advance(1000);assert.ok((await g.post('ping',{control})).ok);
  await expires(g.check());assert.equal(g.calls.phase,'active');
});

test('A clean checkout can use the built-in avatar without publishing private artwork',async t=>{
  const g=await server(t,{artwork:()=>null});
  assert.equal((await g.post('art',{token:'bad'})).status,410);
  assert.equal((await g.post('art',{token:g.token})).status,204);
  assert.equal((await g.check()).status,200);
});

test('only deliberate requests start or end a call',()=>{
  for(const s of ['/通话','/call','打个电话','打电话吧','能不能给我打个电话？','我想和你打电话','和我通个话','语音通话','/语音通话'])assert.equal(voiceCommand(s),'invite',s);
  for(const s of ['/视频通话','打个视频电话'])assert.equal(voiceCommand(s),'video',s);
  for(const s of ['我在想怎么打个电话给朋友','不想打电话','如何关闭通话','他给我打电话','讲个打电话的笑话','/通话 秘密','/call me later','/搜索 语音通话','/视频','这个视频通话能用吗'])assert.equal(voiceCommand(s),'',s);
  assert.equal(voiceCommand('/通话 状态'),'status');
  assert.equal(voiceCommand('/挂断'),'end');
  assert.ok(hasCallLink(testHost+'/#'+control));
});
test('preview, replay protection, private artwork and strict application surface',async t=>{
  const g=await server(t,{artwork:()=>Buffer.from([0xff,0xd8,0xff,0xd9])});
  const res=await fetch(g.link);
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control'),/no-store/);
  assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const doc=await res.text();
  assert.deepEqual(Array.from(doc.matchAll(/id="choose\w+"[^>]*>([^<]+)<\/button>/g),m=>m[1]),['中文','日语','原生']);
  assert.match(doc,/id="vcToggle" type="checkbox" role="switch"/);
  assert.doesNotMatch(doc,/id="chooseVc"|声音对比/);
  assert.equal((doc.match(/<button id="start\w*"/g)||[]).length,1);
  assert.doesNotMatch(doc,/实时日语|实时中文|普通话原声|只接语音|startVideo|chooseLive/);
  assert.match(doc,/<input id="remember" type="checkbox" role="switch"[^>]*\schecked\b[^>]*aria-label="保留通话记忆"/);
  assert.match(doc,/id="rememberHint"[^>]*>.*长期记忆.*待跟进事项.*本次不保存/);
  assert.doesNotMatch(doc,/Irodori|普通话 · Live|id="(?:privacy|videoHint|cost|styleHint)"/);
  const script=await (await fetch(g.origin+'/phone.js')).text();
  assert.doesNotMatch(script,/\$\('remember'\)\.checked\s*=/);
  assert.match(script,/remember:\$\('remember'\)\.checked/);
  assert.doesNotMatch(script,/日语加速版|已就绪|唤醒日语声线|本机预热|视频直连|通过 WebRTC|视频费率/);
  assert.ok(!doc.includes(g.token)&&!doc.includes('private note')&&!doc.includes('this-should-never-leave'));
  for(const p of ['/panel.ps1','/memory.mjs','/../bridge.mjs','/astro-ns.jpg','/astra-ns.jpg','/api/session','/status.json','/live.html','/%2e%2e/%2fvault.mjs'])
    assert.equal((await fetch(g.origin+p)).status,404);
  assert.equal((await g.post('art',{token:'bad'})).status,410);
  const art=await g.post('art',{token:g.token});
  assert.equal(art.status,200);
  assert.equal(art.headers.get('content-type'),'image/jpeg');
  assert.equal((await art.arrayBuffer()).byteLength,4);
  assert.equal((await g.check()).status,200);
  assert.equal(await g.calls.invite(),g.link);
  assert.equal((await g.post('check',{token:g.token},{Origin:'https://example.org'})).status,403);
  assert.equal((await g.post('check',{token:g.token},{'Content-Type':'text/plain'})).status,400);
  assert.equal((await g.post('check',{token:g.token,pad:'x'.repeat(750)})).status,400);
  assert.equal((await g.start({token:'invalid'})).status,410);
  assert.equal((await g.start({sdp:'bad'})).status,400);
  assert.equal((await g.start({sdp:offer+'m=video 9 RTP\r\n'})).status,400);
  assert.equal(g.issued,0);
  assert.deepEqual(g.events,['opening','ready']);
});
test('two tabs redeem one capability once; separate heartbeat and hangup secret',async t=>{
  const g=await server(t);
  const result=await Promise.all([g.start(),g.start()]);
  assert.deepEqual(result.map(r=>r.status).sort(),[201,410]);
  assert.deepEqual(await result.find(r=>r.ok).json(),{sdp:'answer',remaining:900000});
  assert.equal(g.issued,1);
  assert.equal((await g.check()).status,410);
  assert.equal((await g.post('ping',{control:g.token})).status,403);
  assert.equal((await g.post('ping',{control})).status,200);
  assert.equal((await g.post('end',{control})).status,200);
  await wait(200);
  assert.equal(g.closed,1);assert.equal(g.aborted,1);
  assert.deepEqual(g.events,['opening','ready','connecting','active','ended']);
  assert.equal(g.commits.length,0);
  assert.equal(g.calls.busy,false);
  assert.equal(g.live.signal.aborted,true);
});
test('invite expires unopened, never spins up OpenAI and closes the connector',async t=>{
  const g=await server(t);
  g.advance(300001);
  await expires(g.check());
  assert.equal(g.calls.phase,'idle');
  assert.equal(g.events.at(-1),'expired');
  assert.equal(g.aborted,1);assert.equal(g.issued,0);
});
test('call memory uses the current switch value and does not infer consent from an absent or malformed field',async t=>{
  for(const choice of [true,false,undefined,'true']){
    const g=await server(t);
    assert.equal((await g.start({remember:choice})).status,201);
    assert.equal(g.live.remember,choice===true);
    assert.equal((await g.post('ping',{control})).status,200);
    g.calls.stop('ended');
    assert.equal(g.closed,1);
    assert.equal(g.commits.length,choice===true?1:0);
  }
});
test('no heartbeat, duration cap and owner hangup all tear down the call',async t=>{
  for(const [opts,n] of [[{},38001],[{maxDuration:8000},8001],[{},0]]){
    const g=await server(t,opts);
    assert.equal((await g.start({remember:true})).status,201);
    await g.post('ping',{control});
    if(n){g.advance(n);await expires(g.post('ping',{control}));}
    else g.calls.stop('ended',true);
    assert.equal(g.closed,1);assert.equal(g.calls.phase,'idle');
    assert.equal(g.commits.length,n?1:0);
    assert.equal(g.aborted,1);
  }
});
test('unconfirmed public route never generates a live invitation',async()=>{
  let detached=false;
  const phases=[];
  const calls=createCalls({onStatus:s=>phases.push(s),verify:async()=>{throw Error('no DNS');},
    expose:async()=>({origin:testHost,stop(){detached=true;}})});
  await assert.rejects(calls.invite(),/tunnel/);
  assert.deepEqual(phases,['opening','failed']);
  assert.equal(detached,true);
  assert.equal(calls.busy,false);
});
test('a dropped connector or setup deadline reports failure, not a user cancellation',async()=>{
  for(const cause of ['exit','timeout']){
    let time=100000,disconnect;
    const phases=[];
    const calls=createCalls({now:()=>time,onStatus:s=>phases.push(s),
      expose:async({onExit})=>{disconnect=onExit;return {origin:testHost,stop(){}};},
      verify:async()=>{
        if(cause==='timeout')time+=149000;
        else {disconnect();throw Error('aborted');}
      }});
    await assert.rejects(calls.invite(),/tunnel/);
    assert.deepEqual(phases,['opening','failed']);
    assert.equal(calls.busy,false);
  }
});
test('a cancelled setup cannot publish an old invitation or write back a turn',async()=>{
  let resume,disposed=0;
  const phases=[];
  const calls=createCalls({onStatus:s=>phases.push(s),expose:async()=>{
    await new Promise(resolve=>resume=resolve);
    return {origin:testHost,stop(){disposed++;}};
  }});
  const future=calls.invite();
  await flush();calls.stop();resume();
  await assert.rejects(future,/cancelled/);
  assert.deepEqual(phases,['opening','ended']);
  assert.equal(disposed,1);
});
test('native calls use the base persona, filtered history and context without stage direction',()=>{
  const context={notes:[{text:'喜欢望远镜'},{text:'密码是12345678'}],
    turns:[turn('发来一个 https://example.org','好'),turn('这个别记','私有'),turn('在吗','在')],web:'auto',
    time:'18:41',previous:'观星',digest:'等流星雨'};
  const config=liveSession(context);
  assert.equal(config.instructions,persona().slice(0,6800));
  assert.deepEqual(liveSession({...context,nativeVoice:'harema'}),{...config,audio:{output:{voice:'harema'}}});
  assert.equal(config.store,false);
  assert.equal(config.delegation.type,'client');
  assert.equal(config.model,'gpt-live-1.2');
  const input=JSON.stringify(config.input);
  assert.match(input,/望远镜/);assert.match(input,/观星/);assert.match(input,/流星雨/);
  assert.match(input,/18:41/);
  assert.doesNotMatch(input,/普通话|日本語|日语|招呼|开场白|声线|音调|音色|语速|policy:/);
  assert.doesNotMatch(JSON.stringify(config),/12345678|example.org|私有/);
  assert.equal(config.input.at(-1).role,'developer');
  assert.equal(config.input.at(-2).content[0].type,'output_text');
});
test('native call pages do not receive a language flag for Harema',async t=>{
  const g=await server(t,{readContext:()=>({nativeVoice:'harema'})});
  const res=await g.start({mode:'native',nativeJapanese:true,rvcLanguage:'ja'});
  assert.equal(res.status,201);
  assert.deepEqual(await res.json(),{sdp:'answer',remaining:900000});
});
const fragment=(role,n,t,delta,id)=>({type:'session.'+role+'_transcript.delta',start_ms:n,end_ms:t,delta,event_id:id||role+n});
test('native overlapping speech, replay, unordered packets and tail fragments keep their original roles',()=>{
  const l=transcriptLedger();
  const fragments=[fragment('input',10,210,'我刚'),fragment('output',250,360,'你'),
    fragment('input',211,410,'收了'),fragment('output',360,465,'那台'),
    fragment('input',411,500,'什么？'),fragment('output',465,700,'望远镜。')];
  for(const f of [...fragments,fragments[1]])l.append(f);
  assert.deepEqual(l.resume(),[turn('我刚收了什么？','你那台望远镜。')]);
  l.append(fragment('input',2500,2800,'再问一个'));
  assert.equal(l.resume().length,1);
  assert.equal(l.request(2700).question,'再问一个');
  l.append(fragment('input',2801,3100,'别'));l.append(fragment('input',3100,3300,'保存'));
  assert.deepEqual(l.resume(),[turn('我刚收了什么？','你那台望远镜。')]);
  l.append(fragment('output',3400,3800,'嗯。'));
  assert.equal(l.resume().at(-1).user,'再问一个别保存');
  l.clear();assert.equal(l.request(),null);
});
test('native memory survives long transcripts and split words with the initial switch enabled',()=>{
  const l=transcriptLedger(),off=transcriptLedger({remember:false});
  const add=e=>{l.append(e);off.append(e);};
  for(let i=0;i<40;i++){
    const ms=i*3200;
    for(let j=0;j<160;j++)add(fragment('input',ms+j,ms+j+1,'观星的话题呀'));
    add(fragment('output',ms+1100,ms+1400,'晴天'+i));
  }
  assert.equal(l.resume().length,40);
  assert.equal(l.resume()[0].assistant,'晴天0');
  assert.equal(l.resume().at(-1).assistant,'晴天39');
  assert.deepEqual(off.resume(),[]);
  add(fragment('input',130000,130100,'现在呢'));
  assert.equal(l.request().history.length,4);
  assert.deepEqual(l.request(),off.request());
  add(fragment('input',130200,130210,'别'));
  for(let i=0;i<32;i++)add(fragment('output',130220+i,130221+i,'嗯'));
  add(fragment('input',130300,130320,'记这次通话'+'好'.repeat(500)));
  assert.equal(l.resume().length,41);
  assert.match(l.resume().at(-1).user,/别记这次通话/);
  assert.deepEqual(off.resume(),[]);
});
function chat(extras={}){
  let hooks,phase='idle',ready=0,stops=0,saved=initial(Date.now());
  const messages=[],answers=[],events=[];
  const voice={
    get busy(){return phase!=='idle';},get phase(){return phase;},
    async invite(){ready++;phase='ready';return testHost+'/#'+control;},
    stop(){if(this.busy){stops++;phase='idle';return true;}return false;}
  };
  const bot=createDialogue({owner:'me',voiceFactory:ops=>{hooks=ops;return voice;},
    send:async(target,content,seq)=>{messages.push({target,content,seq});},
    ask:async(history,text,ctx)=>{answers.push({history,text,ctx});return {out:'好。'};},
    report:(event,data)=>events.push({event,...data}),
    openStorage:()=>({load:()=>saved,save:data=>saved=structuredClone(data)}),
    recall:{prune(){},async search(){return [{ref:1,text:'偏爱银龙'}]},async sync(){},mode:'local'},
    ...extras});
  let n=0;
  const send=(content,who='me',kind='c2c',msgId='evt_'+(++n))=>bot.handle({content,kind,messageId:msgId,
    author:{id:who},replyTarget:{scope:kind,targetId:who,msgId}});
  bot.ready();
  return {bot,send,voice,hooks,messages,answers,events,get count(){return ready;},get stops(){return stops;},get saved(){return saved;}};
}
test('owner-only QQ grant, original message sequence, no capability in memory',async()=>{
  const a=chat();
  await a.send('打个电话','other');
  await a.send('/通话','me','group');
  assert.equal(a.count,0);
  await a.send('打个电话','me','c2c','first');
  await a.send('打个电话','me','c2c','first');
  await flush();
  assert.equal(a.count,1);
  assert.deepEqual(a.messages,[{target:{scope:'c2c',targetId:'me',msgId:'first'},content:inviteText(testHost+'/#'+control),seq:1}]);
  assert.equal(a.answers.length,0);
  await a.send(a.messages[0].content);
  assert.equal(a.answers.length,0);
  assert.ok(!JSON.stringify(a.saved).includes(control));
  assert.ok(!JSON.stringify(a.events).includes(control));
  await a.send('/挂断','other');assert.equal(a.stops,0);
  await a.send('/挂断');assert.equal(a.stops,1);
  const code=new qr(-1,0);
  code.addData(testHost+'/#'+control);code.make();
  assert.ok(code.modules.length>21);
});
test('accelerated speech is the default and the old shortcut still works for the bound owner',async()=>{
  const a=chat();
  await a.send('/加速通话','other');await a.send('/加速通话','me','group');
  assert.equal(a.count,0);
  assert.equal(voiceCommand('加速通话是怎么回事？'),'');
  await a.send('/加速通话');await flush();
  assert.equal(a.count,1);assert.equal(a.messages.length,1);
  assert.equal(a.messages[0].content,inviteText(testHost+'/#'+control));
  assert.ok(!JSON.stringify(a.saved).includes(control));assert.deepEqual(a.answers,[]);
  await a.send('/挂断');await a.send('/通话');await flush();
  assert.equal(a.messages.at(-1).content,inviteText(testHost+'/#'+control));
  const p=chat();
  await p.bot.inviteOwnerOnce({accelerated:true});await p.bot.inviteOwnerOnce({accelerated:true});
  assert.equal(p.messages.length,1);assert.equal(p.messages[0].content,inviteText(testHost+'/#'+control));
  assert.equal(p.messages[0].target.targetId,'me');
});
test('QR and plain invitations prewarm acceleration and only the inviter can suggest video',async t=>{
  const modes=[];
  const g=await server(t,{available:()=>true,prewarm:true,
    speech(opts){modes.push(opts.accelerated);return {ready:Promise.resolve({accelerated:true}),close(){}};}});
  assert.equal((await (await g.check()).json()).video,false);
  assert.equal((await (await g.post('check',{token:g.token,video:true})).json()).video,false);
  assert.equal(await g.calls.invite({video:true}),g.link);
  assert.equal((await (await g.check()).json()).video,true);
  assert.equal(await g.calls.invite(),g.link);
  assert.equal((await (await g.check()).json()).video,false);
  assert.deepEqual(modes,[true]);
  assert.equal(g.issued,0);
});
test('only a trusted invitation selects CUDA graphs, phone input cannot switch the worker',async t=>{
  for(const accelerated of [false,true]){
    const modes=[];
    const g=await server(t,{accelerated,available:()=>true,prewarm:true,
      speech(opts){modes.push(opts.accelerated);return {ready:Promise.resolve({accelerated:opts.accelerated}),close(){}};}});
    const response=await (await g.post('warm',{token:g.token,accelerated:!accelerated})).json();
    assert.equal(response.accelerated,accelerated);assert.equal(response.requestedAcceleration,accelerated);
    assert.deepEqual(modes,[accelerated]);
    assert.equal(await g.calls.invite({accelerated}),g.link);
    await assert.rejects(g.calls.invite({accelerated:!accelerated}),/differentMode/);
    assert.equal(g.issued,0);g.calls.stop();
  }
});
test('only one proactive test invite per profile run, no repeated sends on resume',async()=>{
  const a=chat();await a.bot.inviteOwnerOnce();a.bot.ready();await a.bot.inviteOwnerOnce();
  assert.equal(a.count,1);
  assert.deepEqual(a.messages[0].target,{scope:'c2c',targetId:'me'});
  assert.equal(a.messages.length,1);
  assert.equal(a.saved.pushed,0);assert.equal(a.saved.waiting,false);
  assert.ok(a.events.some(e=>e.event==='liveDelivery'&&e.delivery==='sent'));
  const b=chat({owner:''});await b.bot.inviteOwnerOnce();assert.equal(b.count,0);
});
test('a link rejection can only reply with QR directions to the same anchor',async()=>{
  const delivered=[];
  const fail=chat({send:async(t,c,n)=>{delivered.push([t,c,n]);if(hasCallLink(c))throw Object.assign(new Error('URL rejected'),{code:304003});}});
  await fail.send('/通话');await flush();
  assert.equal(delivered.length,2);
  assert.equal(delivered[1][1],fallback);
  assert.equal(delivered[1][2],2);
  assert.equal(delivered[0][0].msgId,delivered[1][0].msgId);
  const b=chat({send:async()=>{throw new Error('timeout');}});
  await b.bot.inviteOwnerOnce();await b.bot.inviteOwnerOnce();assert.equal(b.count,1);
  assert.equal(b.events.filter(e=>e.event==='liveDelivery').length,1);
});
test('retained pairs resume QQ, reject sensitive material and never resurrect cleared history',async()=>{
  const a=chat();
  await a.send('把望远镜收好了');
  const ctx=await a.hooks.readContext();
  assert.equal(ctx.turns.length,1);
  a.hooks.onCommit([turn('银龙呢','在天文台。'),turn('密码是 abcdef','不会存')],ctx);
  await a.send('在哪里？');
  assert.deepEqual(a.answers.at(-1).history.at(-1),{role:'assistant',content:'在天文台。'});
  assert.doesNotMatch(JSON.stringify(a.saved),/abcdef/);
  await a.bot.localCall('new');
  assert.equal(a.messages.length,2);
  await a.send('/清空');
  assert.equal(a.stops,1);
  a.hooks.onCommit([turn('old','old')],ctx);
  await a.send('现在呢');
  assert.deepEqual(a.answers.at(-1).history,[]);
});
test('voice uses only authorized delegated context, never changes settings or sends',async()=>{
  const a=chat();
  const ask=question=>a.hooks.delegate({question,history:[turn('是谁','银龙')],alive:()=>true});
  assert.equal(await ask('/主动 关'),'');
  assert.equal(await ask('我的密码是 abcdef'),'');
  assert.equal(await ask('今天聊什么？'),'好。');
  assert.equal(a.answers.length,1);
  assert.equal(a.answers[0].ctx.web.reason,'off');
  assert.deepEqual(a.answers[0].history[1],{role:'assistant',content:'银龙'});
  assert.ok(a.saved.enabled);assert.equal(a.messages.length,0);
  await a.bot.localCall('new');
  await a.bot.tick({test:true});assert.equal(a.answers.length,1);
  a.bot.disconnect();assert.equal(a.stops,1);
  assert.equal(await a.hooks.readContext(),null);
});
test('server sideband preserves opaque ids, handles replays and gracefully drains exactly once',async()=>{
  let socket,finished=0,jobs=0,request;
  const commands=[];
  class FakeSocket extends EventEmitter{
    constructor(url,options){super();socket=this;assert.ok(url.endsWith('/live_a%2Fb/attach'));
      assert.equal(options.headers.Authorization,'Bearer fake');this.readyState=1;queueMicrotask(()=>this.emit('open'));}
    close(){this.emit('close');}
    send(json){commands.push(JSON.parse(json));}
    frame(obj){this.emit('message',Buffer.from(JSON.stringify(obj)));}
  }
  const abort=new AbortController();
  const call=await connectLive({key:'fake',sdp:offer,context:{nativeVoice:'harema',time:'15:35'},signal:abort.signal,remember:true,
    delegate:async({question})=>{jobs++;assert.equal(question,'天气？');return '晴天';},
    Socket:FakeSocket,fetcher:async(url,options)=>{
      assert.ok(url.endsWith('/live/sessions'));
      request=JSON.parse(options.body);
      return {ok:true,json:async()=>({session:{id:'live_a/b'},transport:{sdp:'answer'}})};
    },onClosed:({graceful,turns})=>{finished++;assert.equal(graceful,true);assert.deepEqual(turns,[turn('天气？','晴天。')]);}});
  assert.equal(request.transport.sdp,offer);
  assert.equal(request.session.instructions,persona().slice(0,6800));
  assert.equal(request.session.audio.output.voice,'harema');
  assert.deepEqual(request.session.input.map(m=>m.content[0].text),['本机时间 15:35。']);
  assert.equal(call.sdp,'answer');assert.equal(commands.length,0);
  socket.frame(fragment('input',0,100,'天气？'));
  const job={type:'session.delegation.created',delegation:{id:'task1',target:'client'},offset_ms:200};
  socket.frame(job);socket.frame(job);await wait(480);
  assert.equal(jobs,1);assert.equal(commands[0].delegation_id,'task1');
  socket.frame(fragment('output',600,800,'晴天。'));
  abort.abort();call.close();
  assert.equal(commands.filter(c=>c.type==='session.close').length,1);
  socket.frame({type:'session.closed'});
  socket.frame({type:'session.closed'});
  assert.equal(finished,1);
});
