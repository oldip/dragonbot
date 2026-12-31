import childProcess from 'node:child_process';
import {isAbsolute} from 'node:path';
import {buffer} from 'node:stream/consumers';
import {fileURLToPath} from 'node:url';
import {maxPcm,startAsr} from '../calls/local-asr.mjs';

const file=fileURLToPath(import.meta.url),second=16000*2,seconds=120;
const bad=()=>Error('invalid voice note');

// Run the synchronous WASM decoder in a cancellable child, just like FFmpeg.
if(process.argv[1]===file&&process.argv[2]==='--decode-silk'){
  const {decode}=await import('silk-wasm');
  let bytes=await buffer(process.stdin);
  if(bytes[0]!==2)bytes=Buffer.concat([Buffer.from([2]),bytes]);
  // Each SILK packet holds at least 20 ms. Check framing before allocating PCM.
  for(let i=10,count=0;i<bytes.length;){
    const size=bytes.readUInt16LE(i);i+=2;
    if(size===0xffff&&i===bytes.length)break;
    if(!size||i+size>bytes.length||++count>seconds*50)throw bad();
    i+=size;
  }
  const {data}=await decode(bytes,16000);
  process.stdout.write(data);
}

function decodeNote(bytes,ffmpeg,signal){
  const raw=bytes.toString('latin1',0,6)==='#!AMR\n'?bytes.subarray(6):bytes;
  const offset=raw[0]===2?1:0;
  const silk=raw.toString('latin1',offset,offset+9)==='#!SILK_V3';
  if(!silk&&(!ffmpeg||!isAbsolute(ffmpeg)))throw bad();
  const args=silk?[file,'--decode-silk']:['-nostdin','-loglevel','error','-xerror','-max_alloc','33554432','-protocol_whitelist','pipe',
    '-threads','1','-i','pipe:0','-vn','-ac','1','-ar','16000','-f','s16le','pipe:1'];
  return new Promise((resolve,reject)=>{
    const child=childProcess.execFile(silk?process.execPath:ffmpeg,args,{
      encoding:'buffer',timeout:10000,signal,windowsHide:true,maxBuffer:seconds*second,
      env:{SystemRoot:process.env.SystemRoot}
    },(error,pcm)=>{
      if(error||pcm.length<3200||pcm.length%2){
        pcm.fill(0);reject(signal?.reason??bad());
      }else resolve(pcm);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(silk?raw:bytes);
  });
}

// Prefer a quiet 100 ms window near the end, leaving at least a second for the tail.
function boundary(pcm,start){
  if(pcm.length-start<=maxPcm)return pcm.length;
  const frame=second/10;
  let best=Infinity,end;
  for(let i=start+maxPcm-second;i>=start+12*second;i-=frame){
    let volume=0;
    for(let j=i-frame;j<i;j+=2)volume+=Math.abs(pcm.readInt16LE(j));
    if(volume<best){best=volume;end=i-frame/2;}
  }
  return end;
}

export async function transcribeVoice(bytes,{ffmpeg=process.env.ASTRA_FFMPEG,model,signal,recognizer=startAsr}={}){
  signal?.throwIfAborted();
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>10*1024*1024)throw bad();
  const pcm=await decodeNote(bytes,ffmpeg,signal);
  let asr;
  try{
    signal?.throwIfAborted();
    asr=recognizer({model,senseLanguage:'auto',signal});
    const parts=[];
    for(let i=0;i<pcm.length;){
      const end=boundary(pcm,i);
      const text=(await asr.recognize(pcm.subarray(i,end))).trim();
      signal?.throwIfAborted();
      if(text)parts.push(text);
      i=end;
    }
    return parts.join(' ');
  }finally{pcm.fill(0);asr?.close();}
}
