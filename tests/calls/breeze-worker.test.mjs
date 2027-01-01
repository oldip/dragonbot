import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {openSpeech} from '../../src/calls/live-speech.mjs';
import {createVoiceReplies} from '../../src/chat/voice-reply.mjs';

const pcm=Buffer.alloc(11520,1).toString('base64');
const audio={fmt:'wav',sound:'A'.repeat(110),duration:400};
function worker(t,streaming=true,breezeEmotion=false,drainOnCancel=false){
  const sent=[],child=Object.assign(new EventEmitter(),{
    stdin:new PassThrough(),stdout:new PassThrough(),kill(){this.exitCode=0;}
  });
  child.stdin.on('data',line=>sent.push(JSON.parse(line)));
  const reply=packet=>child.stdout.write(JSON.stringify(packet)+'\n');
  // Pretend the Breeze installation exists, but intercept the spawn itself.
  const exists=t.mock.method(fs,'existsSync',()=>true);
  const spawn=t.mock.method(cp,'spawn',()=>child);
  syncBuiltinESMExports();
  let voice;
  try{
    voice=openSpeech({language:'zh',breezeEmotion,drainOnCancel});
    const {env}=spawn.mock.calls[0].arguments[2];
    assert.equal(env.USERNAME,'DragonBot');
    assert.ok(!env.OPENAI_API_KEY&&!env.DEEPSEEK_API_KEY&&!env.CODEX_API_KEY);
  }
  finally{exists.mock.restore();spawn.mock.restore();syncBuiltinESMExports();}
  t.after(()=>voice.close());
  const init=sent.shift();
  assert.ok(init.refText);
  assert.equal(init.emotion,breezeEmotion===true);
  assert.equal(voice.dynamicTone,init.emotion);
  assert.equal(voice.stream,undefined);
  reply({type:'ready',...audio,streaming,accelerated:true});
  return {voice,reply,sent};
}

test('only the opted-in Breeze speaker advertises tone to QQ and a borrowed call',async t=>{
  for(const option of [true,false,'true']){
    const {voice,sent,reply}=worker(t,true,option);
    const pool=createVoiceReplies({speech:()=>voice});
    t.after(()=>pool.close());
    pool.select('whale','zh');
    assert.equal(pool.dynamicTone,option===true);
    pool.call(true);
    const lease=pool.borrow({language:'zh',voiceId:'whale',accelerated:true,signal:new AbortController().signal});
    assert.equal(lease.dynamicTone,option===true);
    const clip=lease.speak('今天能再来一碗吗？','bright');
    assert.deepEqual(sent,[{id:1,text:'今天能再来一碗吗？',tone:'bright'}]);
    reply({type:'reply',id:1,...audio});await clip;
    lease.close();pool.call(false);
    pool.select(null);
    assert.equal(pool.dynamicTone,false);
  }
});

test('Breeze streams before completion, cancels the lease and reuses the same worker for QQ',async t=>{
  const {voice,reply,sent}=worker(t);
  const pool=createVoiceReplies({speech:()=>voice});
  t.after(()=>pool.close());
  pool.select('whale','zh');pool.call(true);
  const call=new AbortController();
  const lease=pool.borrow({language:'zh',voiceId:'whale',signal:call.signal,accelerated:true});
  await lease.ready;
  const chunks=[];
  const result=lease.stream('第一句','warm',undefined,block=>chunks.push(block));
  assert.equal(sent[0].stream,true);
  reply({type:'pcm',id:1,index:0,pcm});
  assert.deepEqual(chunks,[pcm]);
  call.abort();
  await assert.rejects(result,/cancelled/);
  assert.deepEqual(sent[1],{cancel:1});
  pool.call(false);
  const qq=voice.speak('下一句','warm');
  reply({type:'pcm',id:1,index:1,pcm});
  assert.equal(chunks.length,1);
  assert.equal(sent.length,2);
  reply({type:'cancelled',id:1});
  assert.deepEqual(sent[2],{id:2,text:'下一句',tone:'warm'});
  reply({type:'reply',id:2,...audio});
  assert.equal((await qq).sound,audio.sound);
  assert.equal(voice.closed,false);
});

test('A shared Breeze worker stays occupied until Python acknowledges a cancelled stream',async t=>{
  const {voice,reply,sent}=worker(t,true,false,true);
  await voice.ready;
  const controller=new AbortController();
  const result=voice.stream('切到下一句','warm',controller.signal,()=>assert.fail('late PCM'));
  let released=false;
  result.catch(()=>{released=true;});
  controller.abort();
  reply({type:'pcm',id:1,index:0,pcm});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(released,false);
  assert.deepEqual(sent.at(-1),{cancel:1});
  reply({type:'cancelled',id:1});
  await assert.rejects(result);
  assert.equal(released,true);
  assert.equal(voice.closed,false);
});

test('Breeze checks the final sample count, aborts queued work and detaches old signals',async t=>{
  const {voice,reply,sent}=worker(t);
  const abort=new AbortController(),queued=new AbortController();
  const a=voice.stream('A','',abort.signal,()=>{});
  const b=voice.stream('B','',queued.signal,()=>{});
  queued.abort();
  await assert.rejects(b,/cancelled/);
  reply({type:'pcm',id:1,index:0,pcm});
  reply({type:'done',id:1,samples:5760});
  assert.deepEqual(await a,{duration:240});
  abort.abort();
  assert.equal(sent.length,1);
  const c=voice.stream('C','',undefined,()=>{});
  reply({type:'pcm',id:3,index:0,pcm});
  reply({type:'done',id:3,samples:5759});
  await assert.rejects(c,/failed/);
});

test('only the fast stream stall timer is refreshed by valid PCM, never its hard limit',async t=>{
  // node:test mock timers implement refresh() as a no-op. Observe the real
  // handles instead of using a simulated clock which ignores all progress.
  const {voice,reply}=worker(t);
  const scheduled=t.mock.method(globalThis,'setTimeout');
  const pending=voice.stream('长句','',undefined,()=>{});
  const [stall,limit]=scheduled.mock.calls;
  assert.deepEqual([stall.arguments[1],limit.arguments[1]],[20000,55000]);
  const extend=t.mock.method(stall.result,'refresh');
  const hard=t.mock.method(limit.result,'refresh');
  reply({type:'pcm',id:1,index:0,pcm});
  reply({type:'pcm',id:1,index:1,pcm});
  assert.equal(extend.mock.callCount(),2);
  assert.equal(hard.mock.callCount(),0);
  limit.arguments[0]();
  await assert.rejects(pending,{code:'speech_timeout'});
  assert.equal(voice.closed,true);
});

test('Breeze cancels a failed consumer without closing the worker and rejects malformed PCM',async t=>{
  const {voice,reply,sent}=worker(t);
  const pending=voice.stream('A','',undefined,()=>{throw Error('unavailable')});
  reply({type:'pcm',id:1,index:0,pcm});
  await assert.rejects(pending,/unavailable/);
  assert.deepEqual(sent.at(-1),{cancel:1});
  reply({type:'cancelled',id:1});
  const next=voice.stream('B','',undefined,()=>assert.fail());
  reply({type:'pcm',id:2,index:0,pcm:'!AQI='});
  await assert.rejects(next,/closed/);
});

test('Breeze rejects a gap before any delivery and retires the bad worker',async t=>{
  const {voice,reply}=worker(t);
  let chunks=0;
  const pending=voice.stream('A','',undefined,()=>chunks++);
  reply({type:'pcm',id:1,index:1,pcm});
  await assert.rejects(pending,/closed/);
  assert.equal(chunks,0);
  assert.equal(voice.closed,true);
});

test('Breeze malformed input rejects queued speech without crashing the host',async t=>{
  const {voice,reply}=worker(t);
  const pending=voice.stream('A','',undefined,()=>{});
  const queued=voice.speak('B','');
  reply(null);
  await Promise.all([assert.rejects(pending,/closed/),assert.rejects(queued,/closed/)]);
});

test('a loaned Breeze stream releases the old worker on a voice edit or crash and QQ warms a replacement',async t=>{
  for(const crash of [false,true]){
    const first=worker(t),next=worker(t);
    let starts=0;
    const pool=createVoiceReplies({speech:()=>++starts===1?first.voice:next.voice});
    t.after(()=>pool.close());
    pool.select('whale','zh');pool.call(true);
    const lease=pool.borrow({language:'zh',voiceId:'whale',signal:new AbortController().signal,accelerated:true});
    const result=lease.stream('A','',undefined,()=>{});
    first.reply({type:'pcm',id:1,index:0,pcm});
    if(crash)first.reply({type:'fatal'});
    else{
      pool.refresh([{id:'whale',language:'zh'}]);
      assert.equal(lease.closed,false);
    }
    pool.call(false);
    await assert.rejects(result);
    assert.equal(first.voice.closed,true);assert.equal(starts,2);
    assert.equal(next.voice.closed,false);
  }
});

test('old Breeze workers do not advertise streaming',async t=>{
  const {voice}=worker(t,false);
  await voice.ready;
  assert.equal(voice.stream,undefined);
});
