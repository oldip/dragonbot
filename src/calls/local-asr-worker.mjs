import {maxPcm,defaultSenseLanguage} from './local-asr.mjs';
import {callTranscript,openAsrEngine} from './local-asr-runtime.mjs';
import {speechSamples} from './local-asr-gate.mjs';

if(!process.send)throw Error('ASR requires a private pipe');
process.once('disconnect',()=>process.exit(0));
const {sherpa,recognizer,sampleRate}=await openAsrEngine(process.argv[2],process.argv[3]??defaultSenseLanguage);
const detector=threshold=>new sherpa.Vad({sileroVad:{model:'silero_vad.onnx',threshold,
  minSpeechDuration:0.12,minSilenceDuration:0.2,maxSpeechDuration:16,windowSize:512},
  sampleRate,numThreads:1,provider:'cpu',debug:0},20);
const vad=detector(0.42),strict=detector(0.94);
function recognize(pcm){
  if(!Buffer.isBuffer(pcm)||pcm.length<3200||pcm.length>maxPcm||pcm.length%2)return '';
  const samples=new Float32Array(pcm.length/2);
  for(let i=0;i<samples.length;i++)samples[i]=pcm.readInt16LE(i*2)/32768;
  pcm.fill(0);
  try{
    const speech=speechSamples(samples,vad,strict);
    if(!speech)return '';
    const stream=recognizer.createStream();
    stream.acceptWaveform({sampleRate,samples:speech});
    recognizer.decode(stream);
    return callTranscript(process.argv[2],recognizer.getResult(stream).text);
  }finally{samples.fill(0);}
}
process.on('message',pcm=>process.send({text:recognize(pcm)}));
process.send({ready:true});
