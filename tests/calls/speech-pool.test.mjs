import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {createSpeechPool} from '../../src/calls/speech-pool.mjs';
import {sharedSpeech,speechServer} from '../../src/calls/speech-ipc.mjs';
import {createVoiceReplies} from '../../src/chat/voice-reply.mjs';

const clip=sound=>({fmt:'wav',sound,duration:820});
async function until(predicate){
  for(let i=0;i<500;i++){
    if(predicate())return;
    await wait(5);
  }
  assert.fail('Timed out waiting for a speech event');
}

// Real panel-session pipes, with an instrumented engine so the tests can hold
// one utterance in flight, inspect queue order and deliver late PCM explicitly.
async function fixture(t,{warm=true,lazy=false}={}){
  let version=1;
  const workers=[],requests=[],received=[],clients=[];
  function resolve({voiceId,language,accelerated}){
    const key=[voiceId,accelerated,version].join('-');
    return {key,language,model:'voxcpm',dynamicTone:false,start({onClose}){
      const gate=Promise.withResolvers();
      function start(text,signal,chunk,lang){
        const p=Promise.withResolvers();
        requests.push({text,signal,chunk,lang,...p});
        return p.promise;
      }
      const worker={key,ready:gate.promise,load:()=>gate.resolve(clip('hello '+language)),closes:0,
        speak:(text,tone,signal,lang)=>start(text,signal,undefined,lang),
        stream:(text,tone,signal,chunk)=>start(text,signal,chunk),
        greeting:async lang=>clip('hello '+lang),
        fail:()=>onClose(Error('lost Python')),
        close(){this.closes++;gate.reject(Error('closed'));}};
      workers.push(worker);
      if(warm)worker.load();
      return worker;
    }};
  }
  const secret=randomBytes(32).toString('hex');
  const pool=createSpeechPool(resolve);
  const host=speechServer(secret,{close:()=>pool.close(),acquire(options,fail){
    const voice=pool.acquire(options,fail);
    const speak=voice.speak;
    voice.speak=(data,...args)=>{received.push(data);return speak(data,...args);};
    return voice;
  }});
  let starts=0;
  if(!lazy)await once(host.listen(),'listening');
  const connect=sharedSpeech(secret,()=>{
    if(!lazy)assert.fail('host already listening');
    if(++starts===1)host.listen();
  },resolve);
  function open(options={}){
    const client=connect({voiceId:'iro',call:false,...options});
    clients.push(client);
    return client;
  }
  t.after(()=>{
    for(const client of clients)client.close();
    host.close();
  });
  return {open,secret,workers,requests,received,edit(){version++;},get starts(){return starts;}};
}

test('Concurrent opens request the panel host once and a cancelled client stays closed',async t=>{
  const f=await fixture(t,{lazy:true});
  const a=f.open(),b=f.open({call:true}),c=f.open();
  c.close();
  await assert.rejects(c.ready,/closed/);
  await Promise.all([a.ready,b.ready]);
  assert.equal(f.starts,1);
  assert.equal(f.workers.length,1);
  a.close();b.close();
  await until(()=>f.workers[0].closes===1);
});

test('Idle QQ companions notice a lost shared model and reuse one replacement on demand',async t=>{
  const f=await fixture(t);
  const residents=[1,2].map(()=>createVoiceReplies({speech:f.open,available:()=>true}));
  for(const qq of residents){
    t.after(()=>qq.close());
    qq.select('iro');
  }
  await until(()=>residents.every(qq=>qq.phase==='ready'));
  f.workers[0].fail();
  await until(()=>residents.every(qq=>qq.phase==='failed'));
  assert.equal(f.workers.length,1);
  const clips=await Promise.all(residents.map(qq=>qq.audition('ja','iro')));
  assert.ok(clips.every(clip=>clip.result==='ok'));
  assert.equal(f.workers.length,2);
  assert.ok(residents.every(qq=>qq.phase==='ready'));
});

test('Concurrent companions share one warm-up and only release the last matching model',async t=>{
  const f=await fixture(t,{warm:false});
  const a=f.open(),b=f.open(),c=f.open({call:true});
  await until(()=>f.workers.length===1);
  f.workers[0].load();
  const greetings=await Promise.all([a.ready,b.ready,c.ready]);
  assert.deepEqual(greetings,[clip('hello ja'),clip('hello ja'),clip('hello ja')]);
  assert.equal(f.workers.length,1);
  a.close();b.close();
  const audio=c.speak('まだ聞こえる？','warm');
  await until(()=>f.requests.length===1);
  assert.equal(f.workers[0].closes,0);
  f.requests[0].resolve(clip('c'));
  assert.deepEqual(await audio,clip('c'));
  c.close();
  await until(()=>f.workers[0].closes===1);
});

test('An independent companion process uses the same model and releases it even without a close message',async t=>{
  const f=await fixture(t),resident=f.open();
  await resident.ready;
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {sharedSpeech} from './src/calls/speech-ipc.mjs';
    let config='';
    for await(const chunk of process.stdin)config+=chunk;
    const {secret,key}=JSON.parse(config);
    const open=sharedSpeech(secret,()=>process.exit(2),()=>({key}));
    const voice=open({voiceId:'iro',call:true});
    const audio=await voice.speak('call');
    process.exit(audio.sound==='answer'?0:3);
  `],{cwd:new URL('../../',import.meta.url),windowsHide:true,timeout:8000,
    env:{SystemRoot:process.env.SystemRoot},stdio:['pipe','ignore','inherit']});
  const exited=once(child,'exit');
  child.stdin.end(JSON.stringify({secret:f.secret,key:f.workers[0].key}));
  await until(()=>f.requests.length===1);
  assert.equal(f.workers.length,1);
  assert.equal(f.requests[0].text,'call');
  resident.close();
  f.requests[0].resolve(clip('answer'));
  assert.equal((await exited)[0],0);
  await until(()=>f.workers[0].closes===1);
});

test('A borrowed QQ speaker gets call priority, preserves FIFO and returns to normal after hangup',async t=>{
  const f=await fixture(t);
  const a=f.open(),b=f.open();
  const pool=createVoiceReplies({speech:f.open,available:()=>true});
  t.after(()=>pool.close());
  pool.select('iro');
  await until(()=>pool.phase==='ready');
  pool.call(true);
  const lease=pool.borrow({language:'ja',voiceId:'iro',accelerated:true,signal:new AbortController().signal});
  await Promise.all([a.ready,b.ready,lease.ready]);
  const first=a.speak('A');
  await until(()=>f.requests.length===1);
  const second=b.speak('B');
  await until(()=>f.received.length===2);
  const third=a.speak('C');
  await until(()=>f.received.length===3);
  const urgent=lease.speak('call');
  await until(()=>f.received.length===4);
  assert.deepEqual(f.received.map(r=>r.call),[false,false,false,true]);
  for(const [i,label] of ['A','call','B','C'].entries()){
    await until(()=>f.requests.length===i+1);
    assert.equal(f.requests[i].text,label);
    f.requests[i].resolve(clip(label));
  }
  assert.deepEqual(await Promise.all([first,second,third,urgent]),['A','B','C','call'].map(clip));
  pool.call(false);
  await until(()=>pool.phase==='ready');
  assert.equal(f.workers.length,1);
});

test('Cancelling a stream drops late PCM and does not interrupt another companion',async t=>{
  const f=await fixture(t);
  const a=f.open({call:true}),b=f.open(),cancel=new AbortController(),heard=[];
  await Promise.all([a.ready,b.ready]);
  const stream=a.stream('hello','soft',cancel.signal,chunk=>heard.push(chunk));
  await until(()=>f.requests.length===1);
  const first=f.requests[0];
  first.chunk('one');
  await until(()=>heard.length===1);
  const queued=b.speak('other');
  cancel.abort();
  await assert.rejects(stream,/cancelled/);
  await until(()=>first.signal.aborted);
  first.chunk('late');
  assert.equal(f.requests.length,1);
  first.reject(Error('drained'));
  await until(()=>f.requests.length===2);
  f.requests[1].resolve(clip('other'));
  assert.deepEqual(await queued,clip('other'));
  assert.deepEqual(heard,['one']);
  assert.equal(f.workers[0].closes,0);
});

test('A voice edit, a different speaker and an unaccelerated call stay independent',async t=>{
  const f=await fixture(t);
  const live=f.open({call:true}),other=f.open({voiceId:'nagi'}),slow=f.open({accelerated:false});
  await Promise.all([live.ready,other.ready,slow.ready]);
  assert.equal(f.workers.length,3);
  f.edit();
  const a=f.open(),b=f.open();
  await Promise.all([a.ready,b.ready]);
  assert.equal(f.workers.length,4);
  const old=f.workers.find(w=>w.key==='iro-true-1');
  assert.equal(old.closes,0);
  live.close();
  await until(()=>old.closes===1);
  assert.equal(f.workers.filter(w=>!w.closes).length,3);
  assert(!a.closed&&!b.closed);
});

test('VoxCPM shares a bilingual voice while preserving the greeting and per-utterance language',async t=>{
  const f=await fixture(t);
  const a=f.open({language:'ja'});
  assert.deepEqual(await a.ready,clip('hello ja'));
  const b=f.open({language:'zh',call:true});
  assert.deepEqual(await b.ready,clip('hello zh'));
  assert.equal(f.workers.length,1);
  for(const [lang,voice] of [['zh',b],['ja',a],['zh',b]]){
    const result=voice.speak('Astra');
    await until(()=>f.requests.length>0);
    const next=f.requests.shift();
    assert.equal(next.lang,lang);
    next.resolve(clip(lang));
    assert.deepEqual(await result,clip(lang));
  }
});

test('A disconnected companion loses its queued reply without affecting an active call',async t=>{
  const f=await fixture(t);
  const live=f.open({call:true}),qq=f.open();
  await Promise.all([live.ready,qq.ready]);
  const speaking=live.speak('live');
  await until(()=>f.requests.length===1);
  const queued=qq.speak('discard');
  await until(()=>f.received.length===2);
  qq.close();
  await assert.rejects(queued,/closed/);
  const next=live.speak('next');
  await until(()=>f.received.length===3);
  assert(!f.requests[0].signal.aborted);
  f.requests[0].resolve(clip('first'));
  await until(()=>f.requests.length===2);
  assert.equal(f.requests[1].text,'next');
  f.requests[1].resolve(clip('second'));
  assert.deepEqual(await Promise.all([speaking,next]),[clip('first'),clip('second')]);
  await wait(15);
  assert.equal(f.requests.length,2);
});

test('Failure closes only the matching leases, and concurrent retries warm one replacement',async t=>{
  const f=await fixture(t);
  const a=f.open(),b=f.open(),other=f.open({voiceId:'nagi'});
  await Promise.all([a.ready,b.ready,other.ready]);
  const pending=a.speak('now');
  await until(()=>f.requests.length===1);
  f.workers.find(w=>w.key.startsWith('iro-')).fail();
  await assert.rejects(pending,/closed/);
  await until(()=>b.closed);
  assert.equal(other.closed,false);
  const x=f.open(),y=f.open();
  await Promise.all([x.ready,y.ready]);
  assert.equal(f.workers.length,3);
  assert.equal(f.workers.filter(w=>w.closes).length,1);
  f.requests[0].resolve(clip('late'));
  assert.ok(!x.closed&&!y.closed);
});

test('Warm-up, on-demand sharing, and failed client validation never take another lease down',async t=>{
  const f=await fixture(t,{warm:false});
  const resident=f.open();
  await until(()=>f.workers.length===1);
  const disposable=f.open();
  const incompatible=sharedSpeech(f.secret,()=>{},()=>({key:'stale'}));
  const rejected=incompatible({voiceId:'iro'});
  await assert.rejects(rejected.ready,/closed/);
  disposable.close();
  await assert.rejects(disposable.ready,/closed/);
  f.workers[0].load();
  await resident.ready;
  const a=createVoiceReplies({speech:f.open,available:()=>true,upload:async(_,audio)=>()=>audio});
  t.after(()=>a.close());
  a.select('iro','ja',false);
  const reply=a.prepare({},'iro',{text:'こんばんは。'},new AbortController().signal);
  await until(()=>f.requests.length===1);
  f.requests[0].resolve(clip('hello'));
  assert.deepEqual((await reply).send(),clip('hello'));
  assert.equal(a.phase,'idle');
  assert.equal(f.workers.length,1);
  assert.equal(f.workers[0].closes,0);
  resident.close();
  await until(()=>f.workers[0].closes===1);
});
