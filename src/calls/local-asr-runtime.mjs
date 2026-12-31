import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {asrManifest,qwenAsr,senseAsr,validSenseLanguage} from './local-asr.mjs';

// Sherpa's stream hotwords require a transducer. Keep SenseVoice's token IDs
// intact and correct only direct forms of address in answered calls. The
// desktop wake matcher deliberately uses the unmodified recognition result.
const senseNames=[
  [/大(?:飞鱼|非鱼|飞宇|肥余|肥渔|贼鱼)/gu,'大肥鱼'],
  [/(?:龙粮|龙良|龙酿|龙鸟|隆娘|农娘|浓娘)/gu,'龙娘']
];
const greeting=/(?:^|[。！？!?])\s*(?:(?:嗯+|喂|嗨|嘿|哎|哈喽|你好呀?|早安|晚上好|晚安)[，,、\s]*)?$/u;
const address=/^[啊呀哎]?[，,、\s]*(?:$|[。！？!?…]|你|在吗|在不在|帮我|听[得到见]|醒醒|早安|晚安|早上好|晚上好|陪我|能不能|我们|咱们|今天|明天|怎么|别闹)/u;
export function callTranscript(model,raw){
  let text=raw.replace(/<\|[^|]*\|>/gu,'').trim().slice(0,1300).toWellFormed();
  if(model===senseAsr){
    for(const [variants,name] of senseNames){
      text=text.replace(variants,(word,index,line)=>
        greeting.test(line.slice(0,index))&&address.test(line.slice(index+word.length))?name:word);
    }
  }
  return text;
}

// Both workers run in the installed ASR directory, without account access.
// Validate the same pinned artifacts before either process loads a model.
export async function openAsrEngine(model,language){
  const files=asrManifest(model);
  if(!files)throw Error('Unknown ASR model');
  if(!validSenseLanguage(language))throw Error('Unknown ASR language');
  for(const [file,{hash}] of Object.entries(files)){
    const digest=createHash('sha256');
    for await(const chunk of createReadStream(file))digest.update(chunk);
    if(digest.digest('hex')!==hash)throw Error('ASR model mismatch');
  }
  const sherpa=createRequire(import.meta.url)(join(process.cwd(),'node_modules','sherpa-onnx-node'));
  const sampleRate=16000;
  const backend=model===qwenAsr?{
    qwen3Asr:{convFrontend:qwenAsr+'/conv_frontend.onnx',encoder:qwenAsr+'/encoder.int8.onnx',
      decoder:qwenAsr+'/decoder.int8.onnx',tokenizer:qwenAsr+'/tokenizer',hotwords:''},tokens:''
  }:{
    senseVoice:{model:'model.int8.onnx',language,useInverseTextNormalization:1},tokens:'tokens.txt'
  };
  const recognizer=new sherpa.OfflineRecognizer({
    featConfig:{sampleRate,featureDim:80},
    modelConfig:{...backend,numThreads:3,provider:'cpu',debug:0}
  });
  return {sherpa,recognizer,sampleRate};
}
