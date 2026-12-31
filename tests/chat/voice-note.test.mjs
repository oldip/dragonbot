import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import childProcess from 'node:child_process';
import {PassThrough} from 'node:stream';
import {encode} from 'silk-wasm';
import {qwenAsr,maxPcm} from '../../src/calls/local-asr.mjs';
import {transcribeVoice} from '../../src/chat/voice-note.mjs';

async function silk(seconds){
  const pcm=Buffer.alloc(seconds*32000);
  for(let i=0;i<pcm.length;i+=2){
    if(i<13*32000||i>=14*32000)pcm.writeInt16LE(Math.round(9000*Math.sin(i/20)),i);
  }
  return Buffer.from((await encode(pcm,16000)).data);
}

test('A 21 second QQ SILK note keeps both sides of a quiet pause and reuses one local recognizer',async()=>{
  const chunks=[];let opens=0,closes=0;
  const text=await transcribeVoice(Buffer.concat([Buffer.from('#!AMR\n'),await silk(21)]),{
    ffmpeg:'',recognizer:({senseLanguage})=>{
      opens++;assert.equal(senseLanguage,'auto');
      return {recognize:async pcm=>{
        assert(Buffer.isBuffer(pcm)&&pcm.length<=maxPcm);
        chunks.push(pcm);
        return chunks.length===1?'前段':'後段';
      },close:()=>closes++};
    }
  });
  assert.match(text,/^前段\s*後段$/);
  assert.equal(opens,1);assert.equal(closes,1);assert.equal(chunks.length,2);
  assert(chunks[0].length>=13*32000&&chunks[0].length<14*32000);
  assert.equal(chunks[0].length+chunks[1].length,21*32000);
  assert(chunks.every(pcm=>pcm.every(byte=>byte===0)));
});

test('Plain and QQ-prefixed SILK work without FFmpeg, with the chosen Qwen model',async()=>{
  const data=await silk(1);
  assert.equal(data[0],2);
  for(const bytes of [data,data.subarray(1)]){
    const text=await transcribeVoice(bytes,{model:qwenAsr,ffmpeg:'',recognizer:({model})=>{
      assert.equal(model,qwenAsr);
      return {recognize:async pcm=>{assert.equal(pcm.length,32000);return '  早晨  ';},close(){}};
    }});
    assert.equal(text,'早晨');
  }
});

test('FFmpeg uses only pipes, requests mono signed 16 kHz, and closes ASR on cancellation',async t=>{
  const input=Buffer.from('#!AMR\nactual AMR'),controller=new AbortController();
  let closed=false;
  t.mock.method(childProcess,'execFile',(exe,args,options,done)=>{
    assert.equal(exe,process.execPath);
    for(const [name,value] of [['-i','pipe:0'],['-protocol_whitelist','pipe'],['-ac','1'],['-ar','16000'],['-f','s16le']]){
      assert.equal(args[args.indexOf(name)+1],value);
    }
    assert.equal(args.at(-1),'pipe:1');
    assert(options.timeout>0&&options.maxBuffer<=120*32000);
    assert.equal(options.signal,controller.signal);
    const stdin=new PassThrough();
    stdin.once('data',bytes=>{assert.deepEqual(bytes,input);done(null,Buffer.alloc(32000));});
    return {stdin};
  });
  await assert.rejects(transcribeVoice(input,{ffmpeg:process.execPath,signal:controller.signal,
    recognizer:()=>({recognize:async()=>{controller.abort();return 'stale';},close:()=>{closed=true;}})}),{name:'AbortError'});
  assert(closed);
});

test('Reject empty, oversized, truncated, overlong and cancelled notes before opening ASR',async()=>{
  let opened=0;
  const options={ffmpeg:'',recognizer:()=>{opened++;throw Error('unexpected recognition');}};
  const data=await silk(1);
  const long=Buffer.concat([data.subarray(0,10),...Array(121).fill(data.subarray(10))]);
  for(const bytes of [Buffer.alloc(0),Buffer.alloc(10*1024*1024+1),data.subarray(0,-1),long,Buffer.from('not audio')]){
    await assert.rejects(transcribeVoice(bytes,options));
  }
  await assert.rejects(transcribeVoice(data,{...options,signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(opened,0);
});

test('Silence stays empty and an ASR failure releases the worker and wipes PCM',async()=>{
  const bytes=await silk(1);
  let closed=0,decoded;
  const options={recognizer:()=>({
    recognize:async pcm=>{
      decoded=pcm;
      if(closed)throw Error('ASR unavailable');
      return '  ';
    },
    close:()=>closed++
  })};
  assert.equal(await transcribeVoice(bytes,options),'');
  await assert.rejects(transcribeVoice(bytes,options),/ASR unavailable/);
  assert.equal(closed,2);assert(decoded.every(byte=>byte===0));
});
