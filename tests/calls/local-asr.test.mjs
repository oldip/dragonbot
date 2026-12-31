import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {createCalls} from '../../src/calls/live.mjs';
import {asrAvailable,asrFiles,asrManifest,localSession,maxPcm,qwenAsr,qwenAsrFiles,senseAsr,startAsr} from '../../src/calls/local-asr.mjs';
import {speechSamples} from '../../src/calls/local-asr-gate.mjs';
import {chineseFor} from '../../src/chinese.mjs';
import {callTranscript} from '../../src/calls/local-asr-runtime.mjs';
import {parseCompanion,installCompanion} from '../../src/companion.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {answer} from '../../src/chat/model.mjs';
import {forCall} from '../../src/chat/provider.mjs';
import {CodexSession} from '../../src/subscription/codex.mjs';
import {createRecall} from '../../src/memory/recall.mjs';
import {initial} from '../../src/memory/memory.mjs';

const micScript=readFileSync(new URL('../../web/call/local-mic.js',import.meta.url),'utf8');
const token=()=>randomBytes(24).toString('hex');
const from64=s=>Buffer.from(s,'base64');
const curve={name:'ECDH',namedCurve:'P-256'};
const aes={name:'AES-GCM',length:256};

test('local ASR is explicit, separate from API chat and never inferred from an older subscription',()=>{
  assert.equal(parseCompanion({callSource:'subscription'}).localAsr,false);
  const p=parseCompanion({callSource:'subscription',localAsr:true,subscriptionChatModel:'chat',subscriptionCallModel:'helper'});
  assert.equal(p.chatSource,'api');
  assert.equal(p.localAsr,true);
  assert.throws(()=>parseCompanion({callSource:'api',localAsr:true}));
  assert.throws(()=>parseCompanion({callSource:'subscription',localAsr:'false'}));
  assert.throws(()=>createCalls({localAsr:true}));
  assert(!asrAvailable('no-test-asr-model'));
  assert.throws(()=>startAsr({dir:'no-test-asr-model'}),/unavailable/);
});

test('SenseVoice call vocabulary fixes direct greetings without rewriting ordinary mentions or Qwen',()=>{
  for(const [heard,expected] of [
    ['嗯，大飞鱼。','嗯，大肥鱼。'],
    ['大飞宇，今天吃什么？','大肥鱼，今天吃什么？'],
    ['龙粮，陪我打会儿游戏。','龙娘，陪我打会儿游戏。'],
    ['大飞鱼帮我看一下。','大肥鱼帮我看一下。'],
    ['你好，大贼鱼。','你好，大肥鱼。'],
    ['嘿，龙粮，你在吗？','嘿，龙娘，你在吗？'],
    ['龙鸟。','龙娘。'],
    ['龙良早安！大非鱼醒醒。','龙娘早安！大肥鱼醒醒。']
  ]){
    const raw=' <|zh|><|NEUTRAL|><|Speech|>'+heard+' ';
    assert.equal(callTranscript(senseAsr,raw),expected);
    assert.equal(callTranscript(qwenAsr,raw),heard);
    assert.equal(callTranscript(senseAsr,expected),expected);
  }
  for(const line of ['我刚刚看到一条大飞鱼。','大飞鱼能飞多远？','我说的是大肥鱼，它听成了大飞鱼。',
    '中华龙鸟。','龙年快乐！','今年是龙年。','你好，大肥龙。','大肥鱼和龙娘。','']){
    assert.equal(callTranscript(senseAsr,line),line);
  }
});

test('local decoders share the detector but require only their own verified model files',()=>{
  assert.equal(asrManifest(senseAsr),asrFiles);
  assert.equal(asrManifest(qwenAsr),qwenAsrFiles);
  assert.equal(qwenAsrFiles['silero_vad.onnx'],asrFiles['silero_vad.onnx']);
  assert.equal(Object.keys(qwenAsrFiles).length,7);
  for(const [file,meta] of Object.entries(qwenAsrFiles)){
    assert(file==='silero_vad.onnx'||file.startsWith(qwenAsr+'/'));
    assert.match(meta.hash,/^[a-f0-9]{64}$/);
    assert(meta.size>0);
  }
  assert.equal(asrAvailable(undefined,'not-installed'),false);
  assert.throws(()=>startAsr({model:'../wrong'}),/unavailable/);
});

test('weak ASR detections need sustained voicing, while confident speech can be unvoiced',()=>{
  function detector(...regions){
    let queue=[];
    return {reset(){queue=[];},acceptWaveform(){},flush(){queue=[...regions];},
      isEmpty(){return !queue.length;},front(){return queue[0];},pop(){queue.shift();},clear(){queue=[];}};
  }
  const signal=new Float32Array(16000);
  const weak=detector({start:4000,samples:signal.subarray(4000,8000)});
  const none=detector();
  // A tap with a very short ringing tail can look speech-like to the first detector.
  for(let i=0;i<900;i++)signal[4400+i]=0.8*Math.exp(-i/400)*Math.sin(i/15);
  assert.equal(speechSamples(signal,weak,none),null);
  // A quiet 125 Hz syllable. A short reply should survive with both margins.
  for(let i=4000;i<8000;i++)signal[i]=0.012*Math.sin(i*2*Math.PI/128);
  const word=speechSamples(signal,weak,none);
  assert.equal(word.byteOffset/4,2080);
  assert.equal(word.length,7840);
  assert.equal(speechSamples(signal,none,weak),null);
  // A different alignment can recover a short vowel even when normal VAD
  // missed it. Only one intact buffer is returned for recognition.
  let passes=0;
  const shifted={...weak,reset(){passes++;},isEmpty(){return passes===1||weak.isEmpty();}};
  assert.equal(speechSamples(signal,shifted,none),signal);
  assert.equal(passes,2);
  const early=detector({start:0,samples:signal.subarray(0,1920)});
  assert.equal(speechSamples(signal,early,none),signal,'never crop away the actual voiced part');
  signal.fill(0);
  for(let i=0;i<signal.length;i++)signal[i]=i%2?0.01:-0.01;
  const whole=detector({start:400,samples:signal.subarray(400,15100)});
  assert.equal(speechSamples(signal,whole,none),null);
  assert.equal(speechSamples(signal,whole,weak),signal);
  const split=detector({start:800,samples:signal.subarray(800,4400)},{start:10000,samples:signal.subarray(10000,14200)});
  assert.equal(speechSamples(signal,split,whole),signal,'keep both clauses, their pause and their ends');
});

test('the audio worklet ignores silence and clicks, discards a muted partial word and splits long speech',()=>{
  for(const rate of [8000,12000,16000,44100,48000]){
    const packets=[];
    let Processor;
    runInNewContext(micScript,{sampleRate:rate,
      AudioWorkletProcessor:class{port={postMessage:data=>packets.push(data)};},
      registerProcessor(name,ctor){assert.equal(name,'dragonbot-listen');Processor=ctor;}
    });
    const p=new Processor();
    const feed=(frames,vol=0)=>{
      const n=rate*frames/50;
      const pcm=Float32Array.from({length:n},(_,i)=>vol*Math.sin(2*Math.PI*i*300/rate));
      for(let i=0;i<n;i+=128)p.process([[pcm.subarray(i,i+128)]]);
    };
    const enable=(on,epoch)=>p.port.onmessage({data:{on,epoch}});
    feed(30,.8);enable(true,1);feed(70,.001);feed(2,.5);feed(30);
    assert.equal(packets.length,0);
    feed(20,.8);enable(false,2);feed(26);enable(true,3);feed(31);
    assert.equal(packets.length,0);
    feed(18,.1);feed(29);assert.equal(packets.length,0);feed(1);
    assert.equal(packets.length,1);assert.equal(packets[0].epoch,3);assert.equal(packets[0].more,false);
    assert.equal(packets[0].pcm.byteLength,33*320*2);
    feed(730,.2);feed(30);
    assert.equal(packets.length,3);
    assert.equal(packets[1].more,true);
    assert.equal(packets[2].continuing,true);assert.equal(packets[2].more,false);
    assert(packets.every(x=>x.pcm.byteLength<=maxPcm));
  }
});

// Test the page's enable/disable path as well as the processor running in
// its own realm. The fallback is used by some embedded mobile browsers.
async function browserMic(worklet,asrPauseMs,boundary){
  const window={},packets=[];
  const channel={connect(){},disconnect(){}};
  let push;
  const ctx={sampleRate:16000,createGain:()=>({...channel,gain:{}}),createMediaStreamSource:()=>channel,
    createScriptProcessor(){
      const node={...channel};
      push=pcm=>node.onaudioprocess({inputBuffer:{getChannelData:()=>pcm}});
      return node;
    }};
  if(worklet){
    let Processor;
    ctx.audioWorklet={async addModule(){
      runInNewContext(micScript,{sampleRate:ctx.sampleRate,currentTime:1,AudioWorkletProcessor:class{port={};},
        registerProcessor(name,ctor){Processor=ctor;}});
    }};
    window.AudioWorkletNode=class{
      constructor(){
        const p=new Processor();
        this.port={postMessage:data=>p.port.onmessage({data}),close(){}};
        p.port.postMessage=data=>this.port.onmessage({data});
        push=pcm=>p.process([[pcm]]);
      }
      connect(){} disconnect(){}
    };
  }
  runInNewContext(micScript,{window,AudioWorkletNode:window.AudioWorkletNode,AbortController,performance});
  const mic=await window.AstraLocalMic(ctx,{},(pcm,entry)=>{
    packets.push({...entry,bytes:pcm.byteLength});
  },reason=>assert.fail(reason),asrPauseMs,boundary);
  mic.enable(true);
  const feed=(frames,volume=0)=>push(new Float32Array(frames*320).fill(volume));
  return {mic,packets,feed};
}

for(const worklet of [true,false]){
  test((worklet?'worklet':'fallback')+' honors the selected silence interval and restores it after unmuting',async()=>{
    for(const [ms,frames] of [[undefined,30],[0,30],[6000,30],[100,5],[420,21],[601,31],[800,40],[5000,250]]){
      const {mic,packets,feed}=await browserMic(worklet,ms);
      for(let i=0;i<2;i++){
        if(i){mic.enable(false);mic.enable(true);}
        feed(16,.1);feed(frames-1);
        assert(!mic.busy);
        feed(10,.1);feed(frames-1);
        assert(!mic.busy);
        feed(1);
        assert(mic.busy);
        await wait(0);
        assert.equal(packets.length,i+1);
        assert.equal(packets[i].phrase,i+1);
        assert.equal(packets[i].bytes,(26+frames-1+Math.min(frames,6))*640);
      }
      mic.close();
    }
  });
}

test('a pause straddling a 14-second packet boundary is counted once and closes the same phrase',async()=>{
  const ends=[];
  const {mic,packets,feed}=await browserMic(true,800,(seq,ms)=>ends.push([seq,ms]));
  feed(680,.12);feed(39);await wait(0);
  assert.equal(packets.length,1);
  assert(packets[0].more);
  feed(1);await wait(0);
  assert.deepEqual(packets.map(x=>[x.phrase,x.more]),[[1,true],[1,false]]);
  assert.deepEqual(ends,[[2,800]]);
  assert(packets.every(x=>x.bytes>=3200&&x.bytes<=maxPcm));
  mic.close();
});

async function fixture(t,overrides={}){
  const inputs=[],asked=[],commits=[],workers=[],words=[],control=token();
  let live=0,translations=0;
  const audio={duration:420,fmt:'wav',sound:'YQ=='};
  const instance=createCalls({subscription:true,localAsr:true,desktopPort:0,provider:()=>{live++;throw Error('no Live');},
    available:l=>l==='ja',canRecognize:()=>true,readContext:()=>({notes:[],turns:[]}),
    artwork:()=>null,avatar:()=>null,callTuning:()=>({callSound:'native',topicsEnabled:false}),
    recognizer:()=>{
      const engine={ready:Promise.resolve(),async recognize(buffer){inputs.push(buffer);return words.shift()??'';},
        close(){engine.closed=true;}};
      workers.push(engine);return engine;
    },
    speech:()=>({ready:Promise.resolve(audio),speak:async()=>audio,close(){}}),
    delegate:async opts=>{asked.push(opts);return {out:'好啊，去海边吧。',ja:'いいよ、海に行こう。',tone:'warm'};},
    translate:async()=>{translations++;},
    describe:async()=> '有一枚贝壳。',onCommit:turns=>commits.push(turns),...overrides});
  t.after(()=>{instance.stop();assert.equal(live,0);assert.equal(translations,0,'local ASR replies already include subtitles');});
  const {origin,hash}=new URL(await instance.invite({desktop:true,video:false}));
  const post=(path,values={})=>fetch(origin+'/api/'+path,{method:'POST',headers:{origin,'Content-Type':'application/json'},
    body:JSON.stringify({control,...values}),signal:AbortSignal.timeout(4800)});
  const json=async(...args)=>{
    const response=await post(...args);
    assert(response.ok,args[0]+' '+response.status);
    return response.json();
  };
  const pair=await crypto.subtle.generateKey(curve,false,['deriveKey']);
  const pub=Buffer.from(await crypto.subtle.exportKey('raw',pair.publicKey)).toString('base64');
  const auth={token:hash.slice(1)};
  const request={...auth,pub,mode:'ja',localAsr:true,remember:true};
  let after=0,key;
  const start=async (remember=true)=>{
    assert.equal((await json('warm',{...auth,revision:1,language:'ja'})).ready,true);
    const session=await json('session',{...request,remember});
    assert.equal(session.localAsr,true);assert.equal(session.realtime,false);assert.equal(session.sdp,undefined);
    const remote=await crypto.subtle.importKey('raw',from64(session.pub),curve,false,[]);
    key=await crypto.subtle.deriveKey({name:'ECDH',public:remote},pair.privateKey,aes,false,['encrypt','decrypt']);
    await json('ping');
    return session;
  };
  const seal=async(tag,bytes)=>{
    const iv=randomBytes(12);
    const box=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from(tag)},key,bytes);
    return {iv:iv.toString('base64'),box:Buffer.from(box).toString('base64')};
  };
  const next=async type=>{
    for(let i=0;i<10;i++){
      const r=await json('next',{after});if(!r.packet)continue;
      after=r.seq;
      const dec=await crypto.subtle.decrypt({name:'AES-GCM',iv:from64(r.packet.iv),additionalData:Buffer.from('reply:'+after)},key,from64(r.packet.box));
      const m=JSON.parse(Buffer.from(dec).toString());
      if(m.type===type)return m;
      assert.notEqual(m.type,'error',m.kind);
    }
    assert.fail('no '+type);
  };
  const ack=async(id,action)=>assert.equal((await json('action',{action,id})).accepted,true);
  const play=async()=>{const m=await next('speak');await ack(m.id,'began');await ack(m.id,'played');return m;};
  const packet=async(seq,phrase=seq,more=false,bytes=Buffer.alloc(12000,5))=>({
    seq,phrase,more,packet:await seal('mic:'+seq+':'+phrase+':'+Number(more),bytes)});
  const hear=async(...args)=>(await json('listen',await packet(...args))).accepted;
  const reaction=async after=>{
    const r=await json('reactions',{after});
    const dec=await crypto.subtle.decrypt({name:'AES-GCM',iv:from64(r.packet.iv),additionalData:Buffer.from('reaction:'+r.seq)},key,from64(r.packet.box));
    return JSON.parse(Buffer.from(dec).toString());
  };
  return {post,json,instance,auth,request,inputs,asked,commits,workers,words,start,seal,packet,hear,next,play,ack,reaction};
}

test('each local ASR route keeps the companion streaming settings captured at invitation time',async t=>{
  for(const source of ['api','deepseek','custom','subscription']){
    const enabled=['api','subscription'].includes(source);
    const prefs={modelStreaming:enabled,audioStreaming:!enabled,topicsEnabled:false};
    const f=await fixture(t,{subscription:source==='subscription',localService:source,callTuning:()=>prefs});
    Object.assign(prefs,{modelStreaming:!enabled,audioStreaming:enabled});
    const check=await f.json('check',f.auth);
    assert.equal(check.modelStreaming,undefined);assert.equal(check.audioStreaming,undefined);
    Object.assign(f.request,{modelStreaming:!enabled,audioStreaming:enabled});
    await f.start();await f.play();
    f.words.push('要去哪里呢？');await f.hear(1);await f.play();
    assert.equal(typeof f.asked[0].onSpeechText==='function',enabled,source);
    assert.equal(f.asked[0].modelStreaming,undefined);
    f.instance.stop('ended',false);
  }
});

test('timing follows the temporary switch and returns only durations on the encrypted reply',async t=>{
  for(const enabled of [true,false]){
    const f=await fixture(t,{callTuning:()=>({callTiming:!enabled,topicsEnabled:false})});
    assert.equal(!!(await f.json('check',f.auth)).callTiming,!enabled);
    if(enabled)f.request.callTiming=true;
    await f.start(!enabled);
    assert.equal((await f.play()).timing,undefined);
    f.words.push('大肥鱼，','去海边吗？');
    await f.hear(1,1,true);await f.hear(2,1);
    const {timing}=await f.play();
    if(enabled){
      assert.deepEqual(Object.keys(timing).sort(),['asrMs','hostMs','seq','ttsMs']);
      assert.equal(timing.seq,2);
      assert.ok(timing.hostMs>=timing.asrMs+timing.ttsMs);
    }else assert.equal(timing,undefined);
    assert.doesNotMatch(JSON.stringify(f.asked),/asrMs|hostMs|ttsMs|timing/);
    f.instance.stop('ended',false);
    assert.doesNotMatch(JSON.stringify(f.commits),/asrMs|hostMs|ttsMs|timing/);
    assert.equal(f.commits.length,enabled?0:1);
  }
});

test('all local ASR providers use the separate encrypted auxiliary channel. No rules enter speech, phone or memory',async t=>{
  for(const mode of ['full','reduced','hidden','disabled','zero','custom','api','subscription']){
    const source=['custom','api','subscription'].includes(mode)?mode:'deepseek';
    const enabled=!['hidden','disabled','zero'].includes(mode);
    const settings={intensity:mode==='zero'?0:100,gestures:{move_7:{kind:'motion',index:0}},
      rules:{gestures:{move_7:{name:'抬手',when:'临别告别',side:'output'}}}};
    const asked=[],spoken=[],sound={duration:300,fmt:'wav',sound:'YQ=='};
    const judged=[];
    const f=await fixture(t,{subscription:source==='subscription',localService:source,
      judge:async(choices,text)=>{
        judged.push({choices,text});
        return {expression:'tender',gesture:mode==='reduced'||judged.length===1?'none':'move_7',intensity:'low'};
      },
      avatar:()=>({decisions:false,custom:true,kind:'cubism',settings,model:Buffer.from('test')}),
      speech:()=>({ready:Promise.resolve(sound),speak:async(...args)=>{spoken.push(args.slice(0,2));return sound;},close(){}}),
      delegate:async args=>{
        asked.push(args);
        return {out:'晚安，明天见。',ja:'おやすみ、また明日。',tone:'soft',
          reaction:{expression:'tender',gesture:mode==='reduced'?'none':'move_7',intensity:'low',extra:'ignored'}};
      }});
    const preview=await f.json('check',f.auth);
    assert.equal(preview.avatar.decisions,false);
    assert.equal(!!preview.avatar.replyCues,mode!=='zero');
    assert.doesNotMatch(JSON.stringify(preview),/抬手|临别告别/);
    if(mode!=='hidden')f.request.avatarMode=mode==='reduced'?'reduced':'full';
    Object.assign(f.request,{replyCues:mode!=='disabled',cueRules:{gestures:{move_9:{when:'注入的条件'}}},reactions:true});
    const session=await f.start(mode!=='reduced');
    assert.equal(!!session.replyCues,enabled);
    assert.doesNotMatch(JSON.stringify(session),/抬手|临别告别|注入的条件/);
    assert.equal((await f.post('reactions',{control:token(),after:0})).status,403);
    if(!enabled)assert.equal((await f.post('reactions',{after:0})).status,403);
    assert.equal((await f.play()).reaction,undefined);
    f.words.push('我要去','睡觉了，晚安。');
    assert(await f.hear(1,1,true));assert(await f.hear(2,1));
    const m=await f.play();
    assert.equal(asked.length,1);
    assert.equal(asked[0].question,'我要去睡觉了，晚安。');
    assert.equal(asked[0].replyCues,undefined);
    assert.doesNotMatch(JSON.stringify(asked),/注入的条件|临别告别/);
    assert.deepEqual(judged.map(x=>x.text),enabled?['我要去睡觉了，晚安。','おやすみ、また明日。']:[]);
    assert.doesNotMatch(JSON.stringify(judged),/注入的条件/);
    if(enabled){
      assert.doesNotMatch(judged[0].choices.prompt,/临别告别/);
      if(mode!=='reduced')assert.match(judged[1].choices.prompt,/临别告别/);
      const cue=await f.reaction(0);
      assert.equal(cue.side,'output');assert.equal(cue.id,m.id);
      assert.deepEqual(cue.reaction,{expression:'tender',gesture:mode==='reduced'?'none':'move_7',intensity:'low'});
    }
    assert.equal(m.zh,'晚安，明天见。');
    assert.deepEqual(spoken,[['おやすみ、また明日。','soft']]);
    assert.equal(m.reaction,undefined);
    f.instance.stop();
    assert.deepEqual(f.commits,mode==='reduced'?[]:[[{user:'我要去睡觉了，晚安。',assistant:'晚安，明天见。'}]]);
  }
});

test('warm-up reuses one recognizer and cancelling a never-answered link releases it',async t=>{
  const f=await fixture(t);
  await f.json('check',f.auth);
  assert.equal(f.workers.length,0);
  await f.json('warm',{...f.auth,revision:1,language:'ja'});
  await f.json('warm',{...f.auth,revision:1,language:'ja'});
  assert.equal(f.workers.length,1);
  assert.equal(f.inputs.length,0);
  f.instance.stop();
  assert(f.workers[0].closed);
  assert.deepEqual(f.commits,[]);
});
test('the invitation pins its CPU decoder and timing through check, warm and answer, ignoring client overrides',async t=>{
  for(const [model,language,ms] of [[qwenAsr,'zh',420],[senseAsr,'auto',820],[senseAsr,'zh',600]]){
    const saved=ms===600?{}:{asrModel:model,senseLanguage:language,asrPauseMs:ms,sightCameraEdge:864,sightScreenEdge:1600};
    const checks=[],started=[];
    const f=await fixture(t,{
      callTuning:()=>({...saved,topicsEnabled:false}),
      canRecognize:id=>{checks.push(id);return id===model;},
      recognizer:opts=>{
        started.push([opts.model,opts.senseLanguage]);
        return {ready:Promise.resolve(),close(){}};
      }
    });
    Object.assign(saved,{asrModel:model===senseAsr?qwenAsr:senseAsr,senseLanguage:language==='zh'?'auto':'zh',asrPauseMs:1600,
      sightCameraEdge:1728,sightScreenEdge:720});
    Object.assign(f.auth,saved);Object.assign(f.request,saved);
    const result=await f.json('check',f.auth);
    assert(result.asrReady);
    assert.equal(result.asrPauseMs,ms);
    assert.deepEqual(result.sightEdges,ms===600?{camera:720,screen:1728}:{camera:864,screen:1600});
    assert(!Object.hasOwn(result,'senseLanguage'));
    assert(!Object.hasOwn(result,'asrModel'));
    await f.start(false);
    await f.play();
    assert(checks.length>=3&&checks.every(v=>v===model));
    assert.deepEqual(started,[[model,language]]);
    f.instance.stop();
  }
});

test('missing Qwen cannot silently select the installed SenseVoice decoder',async t=>{
  const f=await fixture(t,{callTuning:()=>({asrModel:qwenAsr}),canRecognize:id=>id===senseAsr});
  assert.equal((await f.json('check',f.auth)).asrReady,false);
  assert.equal((await f.post('warm',{...f.auth,language:'ja'})).status,503);
  assert.equal((await f.post('session',f.request)).status,503);
  assert.equal(f.workers.length,0);
});

test('a missing ASR component or TTS engine cannot route a local call to Live or an API',async t=>{
  const f=await fixture(t,{canRecognize:()=>false,available:()=>false});
  const check=await f.json('check',f.auth);
  assert(check.subscription&&check.localAsr&&!check.asrReady&&!check.hybrid&&!check.chinese);
  for(const mode of ['native','vc','live-ja','deep',''])assert.equal((await f.post('session',{...f.request,mode})).status,400);
  assert.equal((await f.post('session',{...f.request,localAsr:false})).status,400);
  assert.equal((await f.post('session',{...f.request,sdp:'invalid'})).status,400);
  assert.equal((await f.post('warm',{...f.auth,language:'native'})).status,400);
  assert.equal((await f.post('warm',{...f.auth,language:'zh'})).status,503);
  assert.equal((await f.post('session',f.request)).status,503);
  assert.equal(f.workers.length,0);
});
test('local session accepts only encrypted microphone input, authenticates each fragment and saves played answers',async t=>{
  const f=await fixture(t);
  const check=await f.json('check',f.auth);
  assert(check.localAsr&&check.asrReady&&check.hybrid&&!check.chinese);
  assert.equal(check.preferred,'ja');
  assert.equal((await f.post('listen')).status,403);
  await f.start();
  await f.play();
  assert.equal((await f.post('action',{action:'camera',on:true,version:1})).status,403);
  assert.equal((await f.post('topic')).status,403);
  const x=await f.packet(1,1,true);
  assert.equal((await f.post('listen',{...x,control:token()})).status,403);
  assert(!(await f.json('listen',{...x,more:false})).accepted);
  assert(!(await f.json('listen',{...x,packet:{iv:'',box:''}})).accepted);
  assert(!await f.hear(1,1,false,Buffer.alloc(4001)));
  assert(!await f.hear(1,1,false,Buffer.alloc(64)));
  assert.equal(f.inputs.length,0);
  f.words.push('要不要和我','一起去海边玩？','','那明天几点去？');
  assert((await f.json('listen',x)).accepted);
  assert(!(await f.json('listen',x)).accepted);
  assert.equal(f.inputs.length,1);
  assert(f.inputs[0].every(x=>x===0),'PCM cleared after decoding');
  assert.equal(f.asked.length,0);
  assert(await f.hear(2,1));
  const answer=await f.play();
  assert.equal(f.asked[0].question,'要不要和我一起去海边玩？');
  assert.equal(f.asked[0].frame,null);
  assert.equal(f.asked[0].subscriptionView,undefined);
  assert(await f.hear(3));
  assert.equal(f.asked.length,1);
  assert(await f.hear(4));
  const m=await f.next('speak');
  await f.ack(m.id,'skipped');
  assert.deepEqual(f.asked[1].history,[{user:f.asked[0].question,assistant:answer.zh}]);
  assert.equal(f.commits.length,0);
  f.instance.stop();
  assert(f.workers[0].closed);
  assert.deepEqual(f.commits,[[{user:f.asked[0].question,assistant:answer.zh}]]);
});
test('local ASR keeps one caption through a cancelled draft, fresh deltas and one remembered reply',async t=>{
  const asked=[];
  const f=await fixture(t,{delegate:async opts=>{
    asked.push(opts);
    if(asked.length===1)await new Promise(resolve=>opts.signal.addEventListener('abort',resolve,{once:true}));
    return {out:'好啊，去海边吧。',ja:'いいよ、海に行こう。',tone:'warm'};
  }});
  await f.start();await f.play();
  const first='我在想，',second='要不要一起去海边？';
  f.words.push(first,second,second);
  assert(await f.hear(1));
  const a=await f.next('listening');
  await f.next('thinking');
  assert(await f.hear(2));
  const b=await f.next('listening');
  assert(Number.isSafeInteger(a.utterance)&&a.utterance>0);
  assert.equal(b.utterance,a.utterance);
  assert.equal(b.heard,first+second);assert.equal(b.delta,second);
  assert(asked[0].signal.aborted);
  await f.play();
  assert(await f.hear(3));
  const c=await f.next('listening');
  assert(c.utterance>b.utterance);
  assert.equal(c.heard,second);
  await f.play();f.instance.stop();
  assert.deepEqual(f.commits[0].map(r=>r.user),[first+second,second]);
});
test('subscription timeout after a subtitle never reaches TTS and a synthesis failure stays distinct',async t=>{
  const failures=['timeout','connection'];
  const audio={duration:320,fmt:'wav',sound:'YQ=='};
  let renders=0;
  const f=await fixture(t,{
    delegate:async()=>{
      if(failures.length)throw Object.assign(Error('private proxy address'),{subscription:failures.shift()});
      return {out:'听得见。',ja:'聞こえるよ。',tone:'warm'};
    },
    speech:()=>({ready:Promise.resolve(audio),close(){},async speak(){
      if(++renders===1)throw Error('private voice path');
      return audio;
    }})
  });
  await f.start(false);await f.play();
  for(const [i,kind] of ['subscription-timeout','subscription-connection','voice'].entries()){
    const question=['你在听吗？','现在能听到吗？','再试一次。'][i];
    f.words.push(question);
    assert(await f.hear(i+1));
    assert.equal((await f.next('listening')).heard,question);
    const result=await f.next('error');
    assert.equal(result.kind,kind);
    assert.equal(renders,kind==='voice'?1:0);
    assert.doesNotMatch(JSON.stringify(result),/private/);
  }
  f.words.push('那这次呢？');
  assert(await f.hear(4));
  assert.equal((await f.play()).zh,'听得见。');
  f.instance.stop();
  assert.deepEqual(f.commits,[]);
});
test('local model failures stay distinct from speech recognition failures',async t=>{
  const issues=[401,402,403,404,429];
  const f=await fixture(t,{subscription:false,localService:'deepseek',
    delegate:async()=>{throw Object.assign(Error('private test detail'),{http:issues.shift()});}});
  await f.start(false);await f.play();
  for(const [seq,kind] of ['access','balance','access','model','rate'].entries()){
    f.words.push('这是第'+seq+'次测试。');
    assert(await f.hear(seq+1));
    const result=await f.next('error');
    assert.equal(result.kind,'api-'+kind);
    assert.doesNotMatch(JSON.stringify(result),/private test detail/);
  }
  assert.equal((await f.post('end')).status,200);
});

test('DeepSeek accepts short answers immediately after a failed reply or voice and remembers only played turns',async t=>{
  const sound={duration:350,fmt:'wav',sound:'YQ=='};
  const f=await fixture(t,{subscription:false,localService:'deepseek',
    delegate:async opts=>{
      f.asked.push(opts);
      if(opts.question==='我们去看海吗？')throw Error('private test detail');
      if(opts.question==='明天呢？')return {};
      if(opts.question==='带上帽子吧。')return {out:'没问题。',ja:'もちろん。',tone:'warm'};
      return {out:'我在听。',ja:'聞いてるよ。',tone:'soft'};
    },
    speech:()=>({ready:Promise.resolve(sound),close(){},async speak(line){
      if(line==='もちろん。')throw Error('private synthesis detail');
      return sound;
    }})});
  await f.start();await f.play();
  const played=[];
  let seq=0;
  for(const [failed,short,voice] of [['我们去看海吗？','嗯。',false],['明天呢？','好。',false],['带上帽子吧。','你说。',true]]){
    f.words.push(failed,short);
    assert(await f.hear(++seq));
    const error=await f.next('error');
    assert.ok(error.kind);
    assert.equal(error.kind==='voice',voice);
    assert.doesNotMatch(JSON.stringify(error),/private|detail/);
    // These are acknowledgements during playback, but here nothing is playing.
    assert(await f.hear(++seq));
    const spoken=await f.play();
    const {question,history}=f.asked.at(-1);
    assert.equal(question,short);
    assert.deepEqual(history,played);
    played.push({user:short,assistant:spoken.zh});
  }
  assert.equal(f.workers.length,1);
  f.instance.stop();
  assert.deepEqual(f.commits,[played]);
});

for(const service of ['subscription','deepseek','api','custom']){
test(service+' local ASR accepts only an active view and disabling memory still permits in-call context',async t=>{
  const f=await fixture(t,{subscription:service==='subscription',localService:service});
  const info=await f.json('check',f.auth);
  assert.equal(info.localService,service);assert.equal(!!info.subscription,service==='subscription');
  assert.equal(info.localAsr,true);assert.equal(info.preferred,'ja');
  assert.deepEqual(info.sightTiming,{activeMs:2500,idleMs:6000});
  assert.deepEqual(info.sightEdges,{camera:720,screen:1728});
  assert.equal((await f.post('session',{...f.request,sdp:'no native peer'})).status,400);
  await f.start(false);await f.play();
  const ticket=token(),version=1;
  const jpg=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(512*1024),Buffer.from([255,217])]);
  const frame={ticket,version,packet:await f.seal('sight:1:'+ticket,jpg)};
  assert(!(await f.json('frame',frame)).accepted);
  assert((await f.json('view',{version,on:true,screen:true})).accepted);
  f.words.push('我屏幕上有什么？','那我们什么时候出发？');
  assert(await f.hear(1));
  const {sightTicket}=await f.next('listening');
  assert.match(sightTicket,/^[a-f0-9]{48}$/);
  if(service==='deepseek'){await wait(560);assert.equal(f.asked.length,0);}
  const packet=await f.seal('sight:1:'+sightTicket,jpg);
  assert((await f.json('frame',{version,ticket:sightTicket,packet})).accepted);
  await f.play();
  assert.match(f.asked[0].subscriptionView,/当前画面（约\d+秒前拍摄）：有一枚贝壳。/);
  assert(f.asked[0].screen&&!f.asked[0].frame);
  assert((await f.json('view',{version:2,on:false})).accepted);
  assert(!(await f.json('frame',frame)).accepted);
  assert(await f.hear(2));await f.play();
  assert.equal(f.asked[1].history.length,1);
  assert(!f.asked[1].subscriptionView&&!f.asked[1].screen);
  // The eighth reply should still see the opening turn, even without
  // post-call storage. The old screen description is not a transcript line.
  f.words.push('我想坐火车去。','周末人多吗？','带上相机吧。','拍个日落怎么样？','想去捡贝壳。','开头我问了什么？');
  for(let seq=3;seq<=8;seq++){assert(await f.hear(seq));await f.play();}
  const last=f.asked.at(-1);
  assert.equal(last.history.length,7);
  assert.deepEqual(last.callTimeline,last.history);
  assert.equal(last.callTimeline[0].user,'我屏幕上有什么？');
  assert.doesNotMatch(JSON.stringify(last.callTimeline),/有一枚贝壳/);
  assert.equal(f.asked[0].callContext,last.callContext);
  assert.equal(typeof last.subscriptionPhone?.send,service==='subscription'?'function':'undefined');
  assert.equal(f.asked[0].subscriptionPhone,last.subscriptionPhone);
  assert.deepEqual(last.callContext,{notes:[],turns:[]});
  assert.equal((await f.post('end')).status,200);
  await wait(180);
  assert.equal(f.instance.phase,'idle');assert(f.workers[0].closed);
  assert.deepEqual(f.commits,[]);
});
}

test('local speech controls see raw ASR before script conversion for the text model',async()=>{
  for(const [profile,expected] of [[{id:'astra'},'頭髮和廣東話 OK'],[{promptPreset:'whale'},'头发和广东话 OK']]){
    const heard=[],words=['头','发和廣東話 OK'];
    let call,sent;
    const bot=createDialogue({owner:'fixture',chinese:chineseFor(profile),report:()=>{},
      openStorage:()=>({load:()=>initial(Date.now()),save(){}}),
      voiceFactory:hooks=>{call=hooks;return {stop(){}};},
      ask:async(history,text)=>{sent=text;return {out:'OK'};}});
    bot.ready();
    const s=localSession({signal:new AbortController().signal,
      recognizer:{recognize:()=>words.shift()},hybrid:{listen:e=>heard.push(e.delta)}});
    const box={openAudio:async()=>Buffer.alloc(3600)};
    for(const seq of [1,2])assert.ok(await s.hear({seq,phrase:1,more:seq===1},box));
    assert.deepEqual(heard,['头发和廣東話 OK']);
    await call.delegate({question:heard[0],history:[],alive:()=>true,hybrid:true});
    assert.equal(sent,expected);
    bot.disconnect();
  }
});

test('a transcript ticket preempts an unfinished idle observation even during a long sight cooldown',async t=>{
  let clock=Date.now();
  const started=Promise.withResolvers(),old=Promise.withResolvers(),contexts=[];
  const f=await fixture(t,{subscription:false,localService:'deepseek',now:()=>clock,
    callTuning:()=>({sightActive:300,sightIdle:300,topicsEnabled:false}),
    describe:async(jpeg,screen,signal,context)=>{
      contexts.push(context);
      if(from64(jpeg)[3]===1){started.resolve(signal);return old.promise;}
      return '手里拿着蓝色水杯。';
    }});
  await f.start(false);await f.play();
  const version=1;
  assert.ok((await f.json('view',{version,on:true})).accepted);
  const send=async(ticket,pixel)=>{
    const jpg=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(200,pixel),Buffer.from([255,217])]);
    return f.json('frame',{ticket,version,packet:await f.seal('sight:1:'+ticket,jpg)});
  };
  const pending=send(token(),1);
  try{
    const signal=await Promise.race([started.promise,pending.then(()=>assert.fail('idle observation never started'))]);
    clock+=80;
    f.words.push('我现在拿着什么？');
    assert.ok(await f.hear(1));
    const {sightTicket}=await f.next('listening');
    // Let the reply start waiting for the upload. The ordinary five-minute
    // sampling interval must neither skip that wait nor block the new image.
    await wait(70);
    assert.equal(f.asked.length,0);
    assert.ok((await send(sightTicket,2)).accepted);
    assert.ok(signal.aborted);
  }finally{old.resolve('手里拿着一把红伞。');}
  assert.equal((await pending).accepted,false);
  await f.play();
  assert.equal(f.asked.length,1);
  assert.match(f.asked[0].subscriptionView,/当前画面.*蓝色水杯/);
  assert.equal(contexts[1].currentUser,'我现在拿着什么？');
  clock+=1000;
  f.words.push('看清了吗？');
  assert.ok(await f.hear(2));
  const {sightTicket}=await f.next('listening');
  assert.ok((await send(sightTicket,3)).accepted);
  await f.play();
  assert.equal(contexts[2].previous,'手里拿着蓝色水杯。');
  assert.doesNotMatch(f.asked[1].subscriptionView,/红伞/);
});

test('changing the view while waiting reissues one ticket and never answers from the old camera',async t=>{
  const old=Promise.withResolvers(),started=Promise.withResolvers();
  const f=await fixture(t,{subscription:false,localService:'deepseek',
    describe:async(jpeg,screen)=>{
      if(screen)return '屏幕上是白色花朵。';
      started.resolve();return old.promise;
    }});
  await f.start(false);await f.play();
  const send=async({version,sightTicket:ticket})=>{
    const jpg=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(200),Buffer.from([255,217])]);
    return f.json('frame',{ticket,version,packet:await f.seal('sight:'+version+':'+ticket,jpg)});
  };
  assert.ok((await f.json('view',{version:1,on:true,screen:false})).accepted);
  f.words.push('现在是什么颜色？');
  assert.ok(await f.hear(1));
  const camera=await f.next('listening'),pending=send(camera);
  await started.promise;
  try{
    assert.ok((await f.json('view',{version:2,on:true,screen:true})).accepted);
    const screen=await f.next('listening');
    assert.equal(screen.version,2);assert.notEqual(screen.sightTicket,camera.sightTicket);
    assert.ok((await send(screen)).accepted);
  }finally{old.resolve('红色杯子。');}
  assert.equal((await pending).accepted,false);
  await f.play();
  assert.equal(f.asked.length,1);assert.equal(f.asked[0].question,'现在是什么颜色？');
  assert.match(f.asked[0].subscriptionView,/白色花朵/);assert.doesNotMatch(f.asked[0].subscriptionView,/杯子/);
  assert.equal((await f.post('end')).status,200);
});

test('closing a local session cancels an in-flight recognition result without committing any transcript',async()=>{
  const ac=new AbortController(),work=Promise.withResolvers(),input=Buffer.alloc(3600,4);
  let closed=0,accepted=0,turns;
  const s=localSession({signal:ac.signal,remember:false,onClosed:r=>turns=r.turns,
    recognizer:{recognize:()=>work.promise,close:()=>closed++},
    hybrid:{resume:()=>assert.fail('memory off'),stop(){},listen(){accepted++;}}});
  const box={openAudio:async()=>input},packet={seq:1,phrase:1,more:false};
  const first=s.hear(packet,box);
  await Promise.resolve();
  assert.equal(await s.hear(packet,box),false);
  ac.abort();s.close();s.close();work.resolve('去海边吗？');
  assert.equal(await first,false);assert.equal(closed,1);
  assert.deepEqual(turns,[]);assert.equal(accepted,0);assert(input.every(b=>b===0));
});

test('a subscription call with API chat retrieves a past conversation, uses the reply model and never sends raw audio or screen data',async t=>{
  installCompanion({id:'c'.repeat(32),name:'小霁',personality:'测试银龙',voiceStyle:'轻快',
    chatSource:'api',callSource:'subscription',localAsr:true,subscriptionChatModel:'reply-model',subscriptionChatEffort:'medium',
    subscriptionCallModel:'picture-model',subscriptionCallEffort:'low'});
  const tasks=[];
  t.mock.method(CodexSession.prototype,'start',async function(){this.threadId='offline';});
  t.mock.method(CodexSession.prototype,'rpc',async function(method,params){
    if(method==='thread/start'){
      this.choice=params.model;
      this.personality=params.developerInstructions;
      return {model:params.model,thread:{ephemeral:true,id:'offline'},sandbox:{type:'readOnly'}};
    }
    assert.equal(method,'turn/start');
    tasks.push({model:this.choice,instructions:this.personality,params});
    const text=JSON.stringify({out:'在书店呀。',ja:'本屋だよ。',tone:'warm',searchQuery:''});
    this.emit('notice','turn/completed',{turn:{status:'completed',items:[{type:'agentMessage',text}]}});
    return {};
  });
  const turns=[{user:'我的蓝伞落在书店了。',assistant:'那就去书店找。'},
    ...Array.from({length:240},(_,i)=>({user:'第'+i+'天的旅行，山坡上的花开了。',assistant:'带上相机吧。'})),
    {user:'密码是极光山丘',assistant:'好。'}];
  let hooks;
  const bot=createDialogue({owner:'fixture',report:()=>{},
    openStorage:()=>({load:()=>({...initial(Date.now()),turns,notes:[],webMode:'off'}),save(){}}),
    send:()=>assert.fail('unexpected QQ message'),search:()=>assert.fail('unexpected web search'),
    voiceFactory:h=>{hooks=h;return {stop(){}};},recall:createRecall({loadEncoder:async()=>{throw Error('no BGE');}}),
    ask:(history,line,ctx)=>answer('',history,line,ctx)});
  bot.localReady('paused');t.after(()=>bot.disconnect());
  const delegate=forCall(hooks.delegate);
  const opts={question:'还记得我的蓝伞落在哪里了吗？',history:[],alive:()=>true,hybrid:true,language:'ja',
    subscriptionView:'画面中央有一块橙色的牌子。',screen:true};
  const result=await delegate(opts);
  assert.equal(result.out,'在书店呀。');
  assert.equal(tasks[0].model,'reply-model');
  assert.equal(tasks[0].params.effort,'medium');
  assert.match(tasks[0].instructions,/测试银龙/);
  assert.equal(tasks[0].params.input.length,1);
  const text=tasks[0].params.input[0].text;
  assert.match(text,/橙色的牌子/);
  assert.match(text,/相关旧对话摘录.*蓝伞落在书店/);
  assert.match(text,/第239天/);
  assert.doesNotMatch(text,/极光山丘|data:audio|data:image|第1天/);
  const ctx=await hooks.readContext();
  await delegate({...opts,question:'',proactive:true,topicContext:ctx});
  assert.equal(tasks[1].model,'reply-model');
  assert.match(tasks[1].params.input[0].text,/橙色的牌子/);
  await delegate({...opts,subscriptionView:'',screen:false,question:'',proactive:true,audioOnly:true,topicContext:ctx});
  assert.equal(tasks[2].model,'reply-model');
  assert.doesNotMatch(tasks[2].params.input[0].text,/橙色的牌子/);
});
