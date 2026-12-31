import {canSpeak,openSpeech} from '../calls/live-speech.mjs';
import {sensitive} from '../memory/memory.mjs';

// Only an approved short reply or its paired translation can become a voice message.
// Never read a command, URL, list, synthetic speech markup or private identifier.
function plain(text,max){
  return typeof text==='string'&&text.trim()&&Array.from(text).length<=max&&!sensitive(text)&&
    !/[\x00-\x1f<>\\\[\]{}`|]|(?:www\.|:\/\/|data:|(?:\w+\.)+(?:com|net|org|cn|io|tv)\b)|^(?:\/|[-#*]\s|\d+[.、)]\s)/iu.test(text);
}
export function voiceLine(reply,language='ja'){
  const {out,ja,tone,more}=reply;
  if(more?.length||!plain(out,90)||!/[\p{L}\p{N}]/u.test(out))return null;
  const delivery=['quiet','warm','tease','bright','soft'].includes(tone)?tone:undefined;
  if(language==='zh'){
    // Never ask for or read a second transcript in Mandarin. Caption,
    // memory and the input to local speech all use the same original reply.
    if(reply.speak!==true||!/\p{Script=Han}/u.test(out)||/[ぁ-んァ-ヿ*_]|~~/u.test(out))return null;
    return {text:out.trim(),tone:delivery};
  }
  if(language!=='ja'||!plain(ja,110)||!/[ぁ-んァ-ヿ]/u.test(ja))return null;
  return {text:ja.trim(),tone:delivery??'warm'};
}

// A companion has one resident QQ speaker. Calls pause QQ synthesis, but
// the matching local voice can keep its weights and captured CUDA graphs.
const desktopSpeech=options=>openSpeech({...options,waveGreeting:true});
export function createVoiceReplies({upload,speech=desktopSpeech,available=canSpeak,
  onPhase=()=>{},prepareMs=45000}){
  let worker,loaded=false,lease,selected,selectedLanguage='ja',job,trial,paused=false,phase='off';
  const ready=new Map();
  function supports(id,language='ja'){
    if(!id||!['ja','zh'].includes(language))return false;
    // The same WAV may work in both engines. openSpeech verifies it again
    // on startup, and an import refreshes previously missing references.
    const key=language+':'+id;
    if(!ready.has(key))ready.set(key,available(language,id));
    return ready.get(key);
  }
  function publish(next){
    if(phase!==next){phase=next;onPhase(phase);}
  }
  function release(){
    job?.abort();
    // A settings change can retire the speaker for QQ, but the live call
    // keeps its own snapshot until it releases the borrowed worker.
    if(!lease)worker?.close();
    worker=null;loaded=false;
  }
  function resident(){
    if(worker&&!worker.closed)return worker;
    loaded=false;
    const active=worker=speech({language:selectedLanguage,voiceId:selected,accelerated:true});
    active.ready.then(()=>{
      if(active!==worker)return;
      loaded=true;
      if(!paused)publish('ready');
    },()=>{
      if(active!==worker)return;
      active.close();worker=null;
      if(!paused)publish('failed');
    });
    return active;
  }
  function warm(){
    if(!selected||paused||trial)return;
    try{
      resident();
      publish(loaded?'ready':'loading');
    }catch{worker=null;publish('failed');}
  }
  function select(id,language='ja'){
    if(selected!==id||selectedLanguage!==language){
      cancelAudition(false);release();selected=id;selectedLanguage=language;
    }
    if(!selected)publish('off');
    else if(paused)publish('paused');
    else warm();
  }
  function call(active){
    if(paused===active)return;
    paused=active;
    if(active){
      cancelAudition(false);
      job?.abort();
      if(selected)publish('paused');
    }else{
      lease?.close();
      queueMicrotask(warm);
    }
  }
  // Native Live needs no local worker. For a local choice, either borrow the
  // resident speaker or free the GPU before starting a different engine/RVC.
  function borrow({language,voiceId,accelerated,signal}){
    if(!paused||!selected)return;
    if(lease)throw Error('speech in use');
    if(language!==selectedLanguage||voiceId!==selected||!accelerated){
      release();
      return;
    }
    signal.throwIfAborted();
    const active=resident(),scope=new AbortController();
    function close(){
      if(scope.signal.aborted)return;
      signal.removeEventListener('abort',close);
      lease=null;
      scope.abort();
      if(worker!==active)active.close();
    }
    signal.addEventListener('abort',close,{once:true});
    async function speech(text,tone,cancel,onChunk){
      const stop=cancel?AbortSignal.any([scope.signal,cancel]):scope.signal;
      stop.throwIfAborted();
      const clip=await (onChunk?active.stream(text,tone,stop,pcm=>{
        if(!stop.aborted)onChunk(pcm);
      }):active.speak(text,tone,stop));
      stop.throwIfAborted();
      return clip;
    }
    return lease={
      model:active.model,dynamicTone:active.dynamicTone,ready:active.ready,close,get closed(){return scope.signal.aborted||active.closed;},
      get stream(){return active.stream?speech:undefined;},
      speak(text,tone,cancel){return speech(text,tone,cancel);}
    };
  }
  // This path reads only the fixed local warm-up greeting. There is no
  // free-form input, QQ destination, upload, recording or model API call.
  function cancelAudition(resume=true){
    if(!trial)return;
    const current=trial;
    trial=null;
    if(!current.shared)current.worker?.close();
    if(resume)queueMicrotask(warm);
  }
  async function audition(language,voiceId){
    if(paused||job||trial)return {result:'busy'};
    if(!['ja','zh'].includes(language)||typeof voiceId!=='string'||!available(language,voiceId))return {result:'missing'};
    const shared=language===selectedLanguage&&selected===voiceId;
    if(shared)warm();
    else{
      release();
      if(selected)publish('paused');
    }
    const current=trial={shared,language,voiceId};
    try{
      current.worker=shared?worker:speech({language,voiceId,accelerated:true});
      const clip=await current.worker.ready;
      if(trial!==current)return {result:'cancelled'};
      if(clip?.fmt!=='wav'||!clip.sound)return {result:'failed'};
      return {result:'ok',sound:clip.sound,duration:clip.duration};
    }catch{return {result:trial===current?'failed':'cancelled'};}
    finally{if(trial===current)cancelAudition();}
  }
  async function prepare(target,voiceId,line,signal,language='ja'){
    if(signal.aborted||job||paused||!selected||selected!==voiceId||selectedLanguage!==language)return {};
    cancelAudition(false);
    warm();
    if(!worker)return {issue:'speech'};
    const active=worker;
    const current=job=new AbortController();
    const cancel=AbortSignal.any([current.signal,signal,AbortSignal.timeout(prepareMs)]);
    let stage='speech',cancelled;
    const stopped=new Promise(resolve=>{
      cancelled=()=>resolve({issue:current.signal.aborted||signal.aborted?'':stage});
      cancel.addEventListener('abort',cancelled,{once:true});
    });
    async function produce(){
      await active.ready; // A call greeting is warm-up only. Never upload it.
      cancel.throwIfAborted();
      const clip=await active.speak(line.text,line.tone,cancel);
      cancel.throwIfAborted();
      stage='upload';
      const send=await upload(target,clip);
      return {send};
    }
    try{
      return await Promise.race([produce(),stopped]);
    }catch{
      return {issue:cancel.aborted?'':stage};
    }finally{
      cancel.removeEventListener('abort',cancelled);
      job=null;
    }
  }
  function refresh(routes=[]){
    ready.clear();
    // IDs are tied to WAVs. A model or transcript edit can keep the same ID.
    // Release that speaker only; an active call still owns any borrowed lease.
    const changed=(id,lang)=>routes.some(v=>v.id===id&&v.language===lang);
    if(trial&&changed(trial.voiceId,trial.language))cancelAudition(false);
    if(changed(selected,selectedLanguage))release();
  }
  return {supports,select,prepare,call,borrow,audition,cancelAudition,refresh,get phase(){return phase;},
    get dynamicTone(){return worker?.dynamicTone===true&&!worker.closed;},
    close(){cancelAudition(false);lease?.close();select(null);}};
}
