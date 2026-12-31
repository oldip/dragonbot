import {fork} from 'node:child_process';
import {statSync} from 'node:fs';
import {join} from 'node:path';
import {localRoot} from '../paths.mjs';

const hf='https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/';
export const asrFiles=Object.freeze({
  'model.int8.onnx':{url:hf+'model.int8.onnx',size:239233841,hash:'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'},
  'tokens.txt':{url:hf+'tokens.txt',size:315894,hash:'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'},
  'silero_vad.onnx':{url:'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',size:643854,hash:'9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'}
});
export const asrRoot=join(localRoot,'asr');
export const senseAsr='sensevoice',qwenAsr='qwen3-asr-0.6b-int8';
export const defaultSenseLanguage='zh';
export const validSenseLanguage=value=>value==='zh'||value==='auto';
const qwenBase='https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/68818b2313fe77bd06f6a7c5068ff3ef59d02b8a/';
// Both CPU engines use the same speech detector and sherpa runtime. Only
// validate and load the model selected when this invitation was created.
const qwenFile=(file,size,hash)=>[qwenAsr+'/'+file,{url:qwenBase+file,size,hash}];
export const qwenAsrFiles=Object.freeze(Object.fromEntries([
  ['silero_vad.onnx',asrFiles['silero_vad.onnx']],
  qwenFile('conv_frontend.onnx',44148281,'d22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e'),
  qwenFile('encoder.int8.onnx',182491662,'60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9'),
  qwenFile('decoder.int8.onnx',755914231,'4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771'),
  qwenFile('tokenizer/merges.txt',1671853,'8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5'),
  qwenFile('tokenizer/vocab.json',2776833,'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910'),
  qwenFile('tokenizer/tokenizer_config.json',12487,'4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c')
]));
export function asrManifest(model){
  return model===senseAsr?asrFiles:model===qwenAsr?qwenAsrFiles:null;
}
export const maxPcm=16*16000*2;
export function asrAvailable(dir=asrRoot,model=senseAsr){
  const files=asrManifest(model);
  if(!files)return false;
  try{
    const platform=process.platform==='win32'?'win':process.platform;
    return Object.entries(files).every(([file,meta])=>statSync(join(dir,file)).size===meta.size)&&
      statSync(join(dir,'node_modules','sherpa-onnx-node','sherpa-onnx.js')).isFile()&&
      statSync(join(dir,'node_modules','sherpa-onnx-'+platform+'-'+process.arch,'sherpa-onnx.node')).isFile();
  }catch{return false;}
}

// A separate, short-lived process keeps native ORT libraries isolated from BGE.
// Only signed 16-bit mono samples enter this pipe. No cloud credentials, user
// profile, transcript files or network services are needed by the recognizer.
export function startAsr({signal,dir=asrRoot,model=senseAsr,senseLanguage=defaultSenseLanguage}={}){
  if(signal?.aborted||!asrAvailable(dir,model))throw Error('asr unavailable');
  if(model===senseAsr&&!validSenseLanguage(senseLanguage))throw Error('asr language');
  const env={};
  for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
  const args=model===senseAsr?[model,senseLanguage]:[model];
  const child=fork(new URL('./local-asr-worker.mjs',import.meta.url),args,{cwd:dir,execArgv:[],env,
    serialization:'advanced',windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  let closed=false,job=Promise.withResolvers(),timeout=setTimeout(close,24000);
  const ready=job.promise;
  ready.catch(()=>{});
  function close(){
    if(closed)return;
    closed=true;
    clearTimeout(timeout);
    signal?.removeEventListener('abort',close);
    job?.reject(Error('asr unavailable'));job=null;
    if(child.connected)child.disconnect();
    child.kill();
  }
  child.on('error',close).on('exit',close).on('disconnect',close);
  signal?.addEventListener('abort',close,{once:true});
  child.on('message',data=>{
    if(!job||closed)return;
    if(typeof data?.text!=='string'&&data?.ready!==true)return close();
    clearTimeout(timeout);
    job.resolve(data.text??true);
    job=null;
  });
  return {ready,close,get closed(){return closed;},async recognize(pcm){
    await ready;
    if(closed||job||!Buffer.isBuffer(pcm)||pcm.length<3200||pcm.length%2||pcm.length>maxPcm)throw Error('asr input');
    job=Promise.withResolvers();
    timeout=setTimeout(close,12000);
    const task=job.promise;
    try{child.send(pcm,error=>{if(error)close();});}catch{close();}
    return task;
  }};
}

// Exactly one decoder per answered call. Sequence and grouping are part of
// the authenticated data. Long stretches of speech produce one user turn.
export function localSession({recognizer,hybrid,sight,remember,signal,onClosed,now=Date.now,timing=false}){
  let busy=false,closed=false,last=0,group=0,draft='',begin=0,prior=0;
  const start=now();
  function close(){
    if(closed)return;
    closed=true;draft='';
    recognizer.close();
    const turns=remember?hybrid.resume():[];
    hybrid.stop();
    onClosed({graceful:true,turns});
  }
  async function hear({seq,phrase,more,packet},box){
    if(closed||signal.aborted||busy||!Number.isSafeInteger(seq)||seq<=last||
       !Number.isSafeInteger(phrase)||phrase<1||phrase>seq||typeof more!=='boolean')return false;
    busy=true;
    let pcm;
    try{
      pcm=await box.openAudio(packet,'mic:'+seq+':'+phrase+':'+Number(more));
      if(!pcm||closed||signal.aborted)return false;
      const end=Math.max(prior+1,now()-start);
      if(phrase!==group||seq!==last+1||end-prior>23000){
        draft='';group=phrase;begin=Math.max(0,end-Math.round(pcm.length/32));
      }
      last=seq;prior=end;
      // Only the final packet contributes to the latency after speech ends.
      const measure=timing&&!more?{seq,at:performance.now()}:null;
      const words=await recognizer.recognize(pcm);
      if(measure)measure.asrMs=performance.now()-measure.at;
      if(closed||signal.aborted)return false;
      draft=(draft+words).slice(0,1301);
      if(!more){
        if(draft)hybrid.listen({type:'session.input_transcript.delta',event_id:'mic_'+seq,
          start_ms:begin,end_ms:end,delta:draft,...(measure?{measure}:{})});
        draft='';group=0;
      }
      return true;
    }catch{return false;}
    finally{pcm?.fill(0);busy=false;}
  }
  return {sight,hear,close,get closed(){return closed||recognizer.closed;}};
}
