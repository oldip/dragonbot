import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,randomBytes} from 'node:crypto';
import {setTimeout as wait,setImmediate as tick} from 'node:timers/promises';
import {EventEmitter} from 'node:events';
import {createCalls,voiceCommand} from '../../src/calls/live.mjs';
import {liveConversation} from '../../src/calls/live-japanese.mjs';
import {conversation,mandarinLine} from '../../src/calls/live-hybrid.mjs';
import {liveSession,connectLive} from '../../src/calls/live-model.mjs';
import {answer} from '../../src/chat/model.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {initial} from '../../src/memory/memory.mjs';

const audio={sound:'YWJjZGVm',fmt:'mp3',duration:1320,accelerated:true};
const fragment=(n,delta)=>({event_id:'e'+n,delta,start_ms:n*250,end_ms:n*250+230});
function local(t,config={},direct=true){
  const ac=new AbortController(),lines=[],translations=[],requests=[];
  const voice={ready:Promise.resolve(audio),close(){},async speak(line,tone,signal){
    lines.push({line,tone,signal});return audio;}};
  const c=(direct?liveConversation:conversation)({language:'zh',remember:true,voice,signal:ac.signal,waitMs:200,
    settleMs:15,translate:async text=>{translations.push(text);return {out:'意外翻译'};},
    delegate:async req=>{requests.push(req);return {out:'红色的呀。',tone:'tease'};},...config});
  t.after(()=>ac.abort());
  async function read(type='speak'){
    let seq=-1;
    for(let i=0;i<7;i++){
      await tick();
      const snap=await c.poll(seq);
      if(!snap)break;
      seq=snap.seq;
      if(snap.value.type===type)return snap.value;
    }
    assert.fail('missing '+type);
  }
  return {ac,c,lines,requests,translations,read};
}
function ack(c,item,action='played'){
  assert.ok(c.control({action:'began',id:item.id}));
  assert.ok(c.control({action,id:item.id}));
}

test('real-time Chinese uses the dragon persona without native voice overrides or Japanese instructions',()=>{
  const ctx={sugar:{id:'personal',prompt:'自选声音设定'},notes:[{text:'喜欢星星'}]};
  const third=liveSession(ctx,'live-zh');
  assert.equal(third.model,'gpt-live-1.2');assert.equal(third.store,false);
  assert.equal(third.audio.output.voice,'marin');
  assert.match(third.instructions,/银龙 Astra/);
  assert.match(third.instructions,/全程只说自然简短的普通话/);
  assert.match(third.instructions,/即使他没说话/);
  assert.doesNotMatch(third.instructions,/日本語のみ|自选声音设定/);
  assert.match(JSON.stringify(third.input),/喜欢星星/);
  assert.equal(liveSession(ctx).audio.output.voice.id,'personal');
  assert.match(liveSession(ctx,'live-ja').instructions,/日本語のみ/);
});

test('real-time Chinese speaks and captions a silent visual event exactly once without translation or invented history',async t=>{
  const {c,read,lines,translations}=local(t);
  c.output(fragment(1,'金币'));c.output(fragment(1,'金币'));c.output(fragment(2,'不见了！'));
  assert.equal(c.kind,'live-zh');assert.equal(c.version,0);
  c.start();c.start();const m=await read();
  assert.equal(m.zh,'金币不见了！');assert.deepEqual(lines.map(x=>x.line),[m.zh]);
  assert.equal(await c.image({}),false);assert.equal(c.control({action:'camera',on:true,version:1}),false);
  ack(c,m);assert.deepEqual(c.resume(),[]);assert.equal(translations.length,0);
});

test('Mandarin starts with a full clause, pre-renders the next and remembers only played words',async t=>{
  const {c,read,lines,translations}=local(t);
  c.start();c.listen(fragment(1,'帮我盯着'));
  c.output(fragment(2,'好,'));c.output(fragment(3,'现在是红色,'));
  const m=await read();assert.equal(m.zh,'好，现在是红色，');
  c.output(fragment(4,'我替你盯着。'));await tick();
  assert.deepEqual(lines.map(x=>x.line),[m.zh,'我替你盯着。']);
  assert.equal((await read()).id,m.id);assert.deepEqual(c.resume(),[]);
  ack(c,m);const second=await read();
  assert.equal(second.zh,'我替你盯着。');assert.equal(c.resume()[0].assistant,m.zh);
  ack(c,second);assert.deepEqual(c.resume(),[{user:'帮我盯着',assistant:m.zh+second.zh}]);
  assert.equal(translations.length,0);
  c.listen(fragment(6,'刚才的别记'));assert.deepEqual(c.resume(),[{user:'帮我盯着',assistant:m.zh+second.zh}]);
});

// Hold the tail until the test explicitly completes the worker request.
function streamingCall(t,direct=true,extra={},dynamicTone=false,model='breeze'){
  const jobs=[];
  const voice={model,dynamicTone,ready:Promise.resolve(audio),close(){},
    stream(line,tone,signal,push){
      const job={line,tone,signal,push,...Promise.withResolvers()};
      jobs.push(job);
      signal.addEventListener('abort',()=>job.reject(Error('cancelled')),{once:true});
      push(Buffer.alloc(12000,jobs.length).toString('base64'));
      return job.promise;
    }};
  const state=local(t,{streaming:true,voice,...extra},direct);
  state.c.start();
  return {...state,jobs};
}

for(const model of ['breeze','breeze-int4'])
test(model+' uses only a timely matching Live expression for Mandarin PCM, without changing what is remembered',async t=>{
  const {c,jobs,read}=streamingCall(t,true,{reactions:true},true,model);
  const choose=(n,expression)=>{
    const answers=Object.entries({expression,intensity:'medium',gesture:'none'})
      .map(([name,choice])=>({type:'choice',name,choice}));
    c.decision({type:'decision.event',source_event_id:'e'+n,source_event_type:'session.output_transcript.delta',
      event:{type:'decision.completed',decision:{answers}}},
      {expression:['amused','surprised','concerned'],gesture:['none']});
  };
  c.listen(fragment(1,'今天怎么啦？'));
  c.output(fragment(2,'今天'));
  choose(2,'amused');
  c.output(fragment(3,'想吃两碗饭！'));
  const one=await read('pcm');
  assert.equal(one.toneCue,'e2');assert.equal(one.tone,'tease');
  assert.equal(one.zh,'今天想吃两碗饭！');
  assert.equal(jobs[0].tone,'tease');assert.equal(jobs[0].line,one.zh);
  choose(3,'concerned');
  c.output(fragment(4,'你呢？'));
  jobs[0].resolve({duration:250});await tick();ack(c,one);
  const two=await read('pcm');
  assert.equal(jobs[1].tone,'warm');assert.equal(two.toneCue,undefined);
  jobs[1].resolve({duration:250});await tick();ack(c,two);
  assert.deepEqual(c.resume(),[{user:'今天怎么啦？',assistant:'今天想吃两碗饭！你呢？'}]);
  assert.equal(streamingCall(t,true,{reactions:true}).c.decision,undefined);
});

test('direct Mandarin can choose an immediate local tone in whole-clip calls without reactions or memory',async t=>{
  const got=[];
  const {c,read}=local(t,{remember:false,voice:{model:'breeze',dynamicTone:true,close(){},
    async speak(line,tone){got.push([line,tone]);return audio;}}});
  c.start();assert.equal(c.decision,undefined);
  for(const [n,[line,tone]] of [['晚安啦。','quiet'],['回来了呀。','warm'],['才没有呢！','tease'],
    ['好耶！','bright'],['辛苦了。','soft']].entries()){
    c.output(fragment(n+1,line));const packet=await read();
    assert.equal(packet.zh,line);assert.deepEqual(got[n],[line,tone]);ack(c,packet);
  }
  assert.deepEqual(c.resume(),[]);
});

test('Mandarin PCM plays a prefix, prefetches one clip and commits each finished sentence once',async t=>{
  const {c,jobs}=streamingCall(t);
  c.listen(fragment(1,'看到了吗？'));
  c.output(fragment(2,'看到了。是蓝色的。真漂亮。'));
  const first=await c.poll(0);
  assert.equal(first.value.type,'pcm');
  assert.equal(first.value.zh,'看到了。');
  assert.equal(first.value.done,false);
  assert.equal(jobs.length,1);
  const id=first.value.id;
  assert.ok(c.control({action:'began',id}));
  assert.ok(!c.control({action:'played',id}));
  const pending=c.poll(first.seq);
  jobs[0].push('AQI=');
  const second=await pending;
  jobs[0].push('AwQ=');
  assert.ok(second.current()); // a later append must not invalidate a prefix being sealed
  assert.deepEqual(second.value,{type:'pcm',id,offset:1,chunks:['AQI='],done:false});
  jobs[0].resolve({duration:250});await tick();
  assert.deepEqual(jobs.map(j=>j.line),['看到了。','是蓝色的。']);
  const retry=await c.poll(first.seq);
  assert.deepEqual(retry.value,{type:'pcm',id,offset:1,chunks:['AQI=','AwQ='],done:true});
  assert.equal(retry.seq,c.version);
  assert.deepEqual(c.resume(),[]);
  const waiting=c.poll(retry.seq);
  assert.ok(c.control({action:'played',id}));
  assert.ok(!second.current());
  assert.ok(!c.control({action:'played',id}));
  const next=await waiting;
  assert.equal(next.value.type,'pcm');
  assert.equal(next.value.zh,jobs[1].line);
  jobs[1].resolve({duration:250});await tick();
  assert.equal(jobs.length,3);
  const tail=await c.poll(next.seq);
  assert.deepEqual(tail.value,{type:'pcm',id:next.value.id,offset:1,chunks:[],done:true});
  assert.ok(!c.control({action:'played',id:next.value.id}));
  ack(c,next.value);
  assert.deepEqual(c.resume(),[{user:'看到了吗？',assistant:'看到了。是蓝色的。'}]);
});

test('PCM interruption discards in-flight polls and prefetch, a local skip preserves the following clip',async t=>{
  const {c,jobs}=streamingCall(t);
  c.listen(fragment(1,'讲讲吧'));c.output(fragment(2,'第一句。第二句。'));
  const first=await c.poll(0);
  jobs[0].resolve({duration:250});await tick();
  assert.equal(jobs.length,2);
  c.listen(fragment(3,'停下'));
  assert.ok(!first.current()&&jobs[1].signal.aborted);
  jobs[1].push('AwQ=');
  assert.equal((await c.poll(first.seq)).value.type,'listening');
  assert.ok(!c.control({action:'played',id:first.value.id}));
  c.output(fragment(4,'好的。这句继续。'));await tick();
  const m=(await c.poll(0)).value;
  assert.equal(m.zh,'好的。');
  assert.ok(c.control({action:'skipped',id:m.id}));
  await tick();
  assert.ok(jobs[2].signal.aborted&&!jobs[3].signal.aborted);
  assert.equal((await c.poll(0)).value.zh,'这句继续。');
  assert.deepEqual(c.resume(),[]);
});

test('a failed PCM prefetch never leaks its partial audio or replaces the playing clip',async t=>{
  const {c,jobs}=streamingCall(t);
  c.listen(fragment(1,'继续'));c.output(fragment(2,'第一句。第二句。第三句。'));
  jobs[0].resolve({duration:250});await tick();
  const first=await c.poll(0);
  jobs[1].reject(Error('prefetch failed'));await tick();
  assert.ok(first.current());
  ack(c,first.value);await tick();
  const third=await c.poll(first.seq);
  assert.equal(third.value.zh,'第三句。');
  assert.equal(third.value.offset,0);
  assert.deepEqual(c.resume(),[{user:'继续',assistant:'第一句。'}]);
});

test('failed PCM cannot claim a complete reply, including in ordinary Chinese and local ASR',async t=>{
  for(const direct of [true,false]){
    const {c,jobs,read}=streamingCall(t,direct);
    if(!direct)ack(c,await read());
    c.listen(fragment(1,'什么颜色？'));
    if(direct)c.output(fragment(2,'红色的呀。'));
    const {id}=await read('pcm');
    assert.ok(c.control({action:'began',id}));
    jobs[0].reject(Error('worker failed'));
    assert.equal((await read('error')).kind,'voice');
    assert.equal(c.control({action:'played',id}),false);
    assert.deepEqual(c.resume(),[]);
  }
  for(const localAsr of [false,true]){
    const heard=[];
    const {c,jobs,read}=streamingCall(t,false,localAsr?{sight:{speech:(side,s)=>heard.push([side,s])}}:{});
    ack(c,await read());
    c.listen(fragment(1,'什么颜色？'));
    const m=await read('pcm');
    assert.equal(m.tone,'tease');
    assert.equal(jobs[0].tone,'tease');
    assert.ok(!c.control({action:'played',id:m.id}));
    jobs[0].resolve({duration:250});await tick();
    assert.ok(!c.control({action:'played',id:m.id}));
    ack(c,m);
    assert.deepEqual(c.resume(),[{user:'什么颜色？',assistant:m.zh}]);
    if(localAsr)assert.deepEqual(heard,[['user','什么颜色？'],['assistant',m.zh]]);
    c.listen(fragment(3,'再说一遍？'));
    const next=await read('pcm');
    assert.ok(c.control({action:'skipped',id:next.id}));
    assert.ok(jobs[1].signal.aborted);
    assert.equal(c.resume().length,1);
  }
});

test('local Chinese normalizes punctuation for the chosen voice and preserves numbers',()=>{
  assert.equal(mandarinLine('等等, 金币被拿走了!'),'等等，金币被拿走了！');
  assert.equal(mandarinLine('还有12,345.67枚, 对吧?'),'还有12,345.67枚，对吧？');
  assert.equal(mandarinLine('Is it red?'),'Is it red?');
});

test('a numeral split across fragments is preserved, skipping or declining memory stores nothing',async t=>{
  const {c,read,lines}=local(t,{remember:false});
  c.start();c.listen(fragment(1,'多少金币？'));
  c.output(fragment(2,'我数了数一共是12,'));c.output(fragment(3,'345枚。'));
  const item=await read();assert.equal(item.zh,'我数了数一共是12,345枚。');
  assert.equal(lines.length,1);ack(c,item);assert.deepEqual(c.resume(),[]);
  c.listen(fragment(4,'好的'));c.output(fragment(5,'好呀。'));
  ack(c,await read(),'skipped');assert.deepEqual(c.resume(),[]);
});

test('Chinese ignores speaker echo, rustling and agreement but immediately yields to explicit stops',async t=>{
  for(const direct of [true,false]){
    const {c,read}=local(t,{},direct);
    c.start();if(direct)c.output(fragment(1,'等一下，我帮你看着。'));
    const m=await read();assert.ok(c.control({action:'began',id:m.id}));
    const version=c.version;
    c.listen(fragment(2,'[噪声]'));c.listen(fragment(3,'嗯嗯'));
    c.listen(fragment(4,direct?'我帮你看着':'听得见吗'));
    assert.equal(c.version,version);
    c.listen(fragment(5,'等一下'));
    assert.equal((await read('listening')).heard,'等一下');
    assert.equal(c.control({action:'played',id:m.id}),false);
    assert.deepEqual(c.resume(),[]);c.stop();
  }
});

test('ordinary Chinese speaks the QQ response directly, without requiring a Japanese field',async t=>{
  const {c,requests,lines,read}=local(t,{},false);
  c.start();const hello=await read();assert.equal(hello.zh,'喂，听得见吗？我在呢。');ack(c,hello);
  c.listen(fragment(1,'什么颜色？'));const current=await read();
  assert.equal(requests.length,1);assert.equal(requests[0].language,'zh');assert.equal(requests[0].hybrid,true);
  assert.equal(current.zh,'红色的呀。');assert.deepEqual(lines.map(x=>x.line),[current.zh]);
  ack(c,current);assert.deepEqual(c.resume(),[{user:'什么颜色？',assistant:current.zh}]);
});

test('Chinese chat delegates a single frame without Japanese fields, search tools or storage',async t=>{
  let hook,body;
  const bot=createDialogue({owner:'test',report(){},send(){throw Error('unexpected QQ');},
    voiceFactory:o=>{hook=o;return {phase:'active',busy:true,stop(){}};},
    openStorage:()=>({load:()=>initial(Date.now()),save(){}}),
    recall:{mode:'local',prune(){},async sync(){},async search(){return [];}},
    ask:async(h,s,ctx)=>answer('unused',h,s,ctx)});
  t.after(()=>bot.disconnect());
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    body=JSON.parse(init.body);
    return Response.json({status:'completed',output:[{type:'message',content:[{text:JSON.stringify({out:'海蓝色。',tone:'warm',searchQuery:'ignore'})}]}]});
  });
  bot.ready();
  const result=await hook.delegate({question:'这个呢',history:[],frame:'fake',hybrid:true,language:'zh',alive:()=>true,
    signal:new AbortController().signal});
  assert.equal(result.out,'海蓝色。');assert.equal(result.searchQuery,'');
  assert.equal(body.store,false);assert.equal(body.tools,undefined);
  assert.deepEqual(body.text.format.schema.required,['out','tone','searchQuery']);
  assert.match(body.input[0].content,/直接说给他听/);assert.doesNotMatch(body.input[0].content,/本次用日语发声/);
  assert.equal(body.input.at(-1).content[1].image_url,'data:image/jpeg;base64,fake');
  assert.equal(body.input.at(-1).content[1].detail,'low');
  await hook.delegate({question:'这一行写的什么',history:[],frame:'board',hybrid:true,screen:true,language:'zh',
    alive:()=>true,signal:new AbortController().signal});
  assert.equal(body.input.at(-1).content[1].detail,'high');
  assert.equal(body.input.at(-1).content[1].image_url,'data:image/jpeg;base64,board');
  assert.match(body.input[0].content,/电脑画面/);
  assert.equal(body.store,false);assert.equal(body.tools,undefined);
});

test('the Live sideband ignores native audio, sends only finalized speech to the worker and forbids a camera-only lookup',async t=>{
  const {c,ac,translations,read}=local(t);
  c.start();let ws,session,lookups=0,closed;
  class Mock extends EventEmitter{
    constructor(){super();ws=this;this.readyState=1;queueMicrotask(()=>this.emit('open'));}
    send(){}close(){this.emit('close');}
    push(type,data={}){this.emit('message',Buffer.from(JSON.stringify({type,...data})));}
  }
  const call=await connectLive({key:'offline',context:{},signal:ac.signal,sdp:'mock',hybrid:c,Socket:Mock,
    remember:true,delegate:async()=>{lookups++;return 'mock';},onClosed:r=>closed=r,
    fetcher:async(_,options)=>{session=JSON.parse(options.body).session;
      return Response.json({session:{id:'test'},transport:{sdp:'ok'}});}});
  assert.match(session.instructions,/全程只说自然简短的普通话/);
  ws.push('session.output_audio.delta',{delta:'do not play'});assert.equal(c.version,0);
  ws.push('session.delegation.created',{delegation:{id:'visual',target:'client'},offset_ms:500});
  ws.push('session.output_transcript.delta',fragment(1,'变蓝了。'));ack(c,await read());
  await wait(415);assert.equal(lookups,0);
  ws.push('session.input_transcript.delta',fragment(2,'现在呢'));
  ws.push('session.output_transcript.delta',fragment(3,'变红了。'));ack(c,await read());
  call.close();ws.push('session.closed');
  assert.deepEqual(closed.turns,[{user:'现在呢',assistant:'变红了。'}]);assert.equal(translations.length,0);
});

const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 F1:02\r\na=ice-ufrag:uFrG\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
async function fixture(t,{preferred,available=()=>true,callDefaults}={}){
  const workers=[],connections=[];
  const calls=createCalls({key:'unused',available,prewarm:true,callDefaults,
    expose:async({port})=>({origin:'http://127.0.0.1:'+port,stop(){}}),
    readContext:async()=>({}),provider:async o=>{connections.push(o);return {sdp:'mock',close(){}};},
    speech({language,accelerated}){
      const p=Promise.withResolvers();
      const worker={language,accelerated,closed:false,ready:p.promise,ok:()=>p.resolve(audio),fail:(error=Error('closed'))=>p.reject(error),
        close(){this.closed=true;}};
      workers.push(worker);return worker;
    }});
  t.after(()=>calls.stop());
  const url=await calls.invite({preferred,video:true}),{origin,hash}=new URL(url);
  const pubPair=await webcrypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveKey']);
  const pub=Buffer.from(await webcrypto.subtle.exportKey('raw',pubPair.publicKey)).toString('base64');
  const post=(path,data={})=>fetch(origin+'/api/'+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({token:hash.slice(1),...data})});
  const session=mode=>post('session',{mode,control:randomBytes(24).toString('hex'),sdp:offer,pub});
  const warm=(language,revision)=>post('warm',{language,revision});
  return {calls,workers,connections,warm,post,session,url};
}

test('a fast language switch cannot revive a retired voice, accept delayed warm requests or redeem the wrong mode',async t=>{
  const {workers,connections,warm,post,session}=await fixture(t);
  const check=await (await post('check')).json();
  assert.ok(check.video&&check.hybrid&&check.chinese);assert.equal(check.preferred,'ja');
  assert.equal(workers[0].language,'ja');assert.equal((await warm('en',2)).status,400);
  assert.equal((await warm('zh',-3)).status,400);assert.equal((await session('invalid')).status,400);
  assert.equal((await warm('zh',2)).status,200);assert.ok(workers[0].closed);
  assert.equal((await warm('ja',1)).status,409);assert.equal((await warm('ja',2)).status,409);
  workers[0].ok();await tick();
  assert.equal((await session('live-zh')).status,409);
  assert.equal((await warm('ja',3)).status,200);workers[1].fail();
  assert.equal((await warm('zh',4)).status,200);workers[2].fail();await tick();
  assert.equal(workers.length,4);assert.equal(workers[3].language,'zh');assert.equal(workers[3].accelerated,true);
  workers[3].ok();await tick();
  const data=await (await warm('zh',4)).json();
  assert.equal(data.ready,true);assert.equal(data.failed,false);assert.equal(workers.length,4);
  assert.equal((await session('hybrid')).status,409);assert.equal((await session('live-ja')).status,409);
  assert.equal(connections.length,0);
  const connected=await session('zh');
  assert.equal(connected.status,201);assert.equal((await connected.json()).realtime,true);
  assert.equal(connections[0].hybrid.kind,'live-zh');
  assert.equal((await session('live-zh')).status,410);assert.equal((await warm('ja',5)).status,410);
  assert.equal(connections.length,1);
});

test('a speaker warm-up timeout is reported only for that voice, before starting Live',async t=>{
  const {workers,warm,session,connections}=await fixture(t,{preferred:'live-zh'});
  workers[0].fail(Object.assign(Error('private path'),{code:'speech_timeout'}));
  await tick();
  const result=await (await warm('zh',1)).json();
  assert.equal(result.failed,true);
  assert.equal(result.code,'voice-timeout');
  assert.deepEqual(await (await session('zh')).json(),{code:'voice-timeout'});
  assert.equal((await (await warm('ja',2)).json()).code,undefined);
  assert.equal(connections.length,0);
});

test('an explicit Chinese invitation preloads only Chinese and still permits native Mandarin playback',async t=>{
  const a=await fixture(t,{preferred:'hybrid-zh',available:lang=>lang==='zh'});
  const check=await (await a.post('check')).json();
  assert.equal(check.hybrid,false);assert.equal(check.chinese,true);assert.equal(check.preferred,'zh');
  assert.equal(a.workers.length,1);assert.equal(a.workers[0].language,'zh');
  assert.equal((await a.warm('ja',1)).status,503);assert.equal(a.workers.length,1);
  assert.equal((await a.session('native')).status,201);assert.equal(a.workers[0].closed,true);
  assert.equal(a.connections[0].hybrid,undefined);
});

test('reuse an invitation safely, prepare Chinese once and allow both local Chinese options to share that warm-up',async t=>{
  let mode='live';
  const {calls,workers,post,url,session,connections}=await fixture(t,{callDefaults:()=>({callMode:mode})});
  assert.equal(await calls.invite({preferred:'live-zh'}),url);
  assert.equal(await calls.invite({preferred:'hybrid-zh'}),url);
  const checked=await (await post('check')).json();
  assert.equal(checked.preferred,'zh');assert.equal(checked.revision,1);
  assert.deepEqual(workers.map(w=>w.language),['ja','zh']);assert.equal(workers[0].closed,true);
  mode='deep';
  workers[1].ok();await tick();
  const connected=await session('live-zh');
  assert.equal(connected.status,201);assert.equal((await connected.json()).realtime,false);
  assert.ok(connections[0].hybrid);assert.equal(connections[0].hybrid.kind,undefined);
});

test('new Chinese phone shortcuts stay restricted to the owner and preserve the original default',async t=>{
  const invocations=[],storage=initial(Date.now());
  let id=0;
  const voice={phase:'ready',busy:true,stop(){},async invite(data){invocations.push(data);return 'https://example.invalid/';}};
  const bot=createDialogue({owner:'me',voiceFactory:()=>voice,report(){},send:async()=>{},ask:async()=>({out:'好。'}),
    openStorage:()=>({load:()=>storage,save(){}}),recall:{prune(){},async search(){return [];},async sync(){},mode:'local'}});
  const send=async(content,who='me',kind='c2c')=>{
    const msgId='m'+ ++id;
    await bot.handle({content,kind,messageId:msgId,author:{id:who},replyTarget:{scope:kind,targetId:who,msgId}});
    await tick();
  };
  t.after(()=>bot.disconnect());bot.ready();
  await send('/实时中文视频通话','other');await send('/中文通话','me','group');assert.equal(invocations.length,0);
  for(const name of ['/中文通话','/实时中文通话','/中文视频通话','/实时中文视频通话','/通话'])await send(name);
  assert.deepEqual(invocations,[
    {accelerated:true,video:false,preferred:'hybrid-zh'},{accelerated:true,video:false,preferred:'live-zh'},
    {accelerated:true,video:true,preferred:'hybrid-zh'},{accelerated:true,video:true,preferred:'live-zh'},
    {accelerated:true,video:false}
  ]);
  assert.equal(voiceCommand('给我打个实时中文视频电话吧'),'live-zh-video');
  assert.equal(voiceCommand('用中文打个电话吧'),'zh-voice');
  assert.equal(voiceCommand('来个实时中文通话'),'live-zh-voice');
  for(const s of ['不要给我打个中文电话','明天打个中文电话','帮我给室友打个中文电话','你会说中文吗','他说要打实时中文电话'])
    assert.equal(voiceCommand(s),'',s);
  assert.equal(voiceCommand('实时中文视频通话是怎么回事？'),'');assert.equal(voiceCommand('/实时中文通话 测试'),'');
});
