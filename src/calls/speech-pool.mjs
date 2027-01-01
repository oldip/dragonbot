import {speechPlan} from './live-speech.mjs';

// One scheduler per loaded voice. Do not put another job into openSpeech's
// single pending slot: it supersedes earlier requests from the same caller.
function sharedSpeaker(plan,forget){
  const users=new Set(),waiting=[],greetings=new Map();
  let busy=false,closed=false;
  const worker=plan.start({waveGreeting:true,drainOnCancel:true,onClose:close});
  const ready=worker.ready.then(clip=>{
    greetings.set(plan.language,clip);
    return clip;
  });
  ready.catch(close);

  function close(error=new Error('speech closed')){
    if(closed)return;
    closed=true;
    forget();
    for(const user of users)user.close(error);
    worker.close();
  }
  function schedule(){
    if(closed||busy||!waiting.length)return;
    busy=true;
    // Collect requests arriving on different pipes in this I/O turn. An
    // in-flight sentence finishes first, then calls take priority, FIFO per lane.
    setImmediate(async()=>{
      const index=waiting.findIndex(job=>job.call);
      const [job]=waiting.splice(index<0?0:index,1);
      if(job){
        try{job.resolve(await job.run(job.signal));}
        catch(error){job.reject(error);}
        finally{job.signal.removeEventListener('abort',job.cancel);}
      }
      busy=false;
      schedule();
    });
  }
  function enqueue(run,call,signal){
    if(closed||signal.aborted)return Promise.reject(new Error('cancelled'));
    const job={...Promise.withResolvers(),run,call,signal};
    job.cancel=()=>{
      const index=waiting.indexOf(job);
      if(index>=0)waiting.splice(index,1);
      job.reject(new Error('cancelled'));
    };
    signal.addEventListener('abort',job.cancel,{once:true});
    waiting.push(job);
    schedule();
    return job.promise;
  }
  function acquire({language,call},onClose){
    const lifetime=new AbortController();
    const voice={
      ready:ready.then(()=>{
        lifetime.signal.throwIfAborted();
        // Only a bilingual VoxCPM reference can need a second greeting.
        return greetings.get(language)??enqueue(async signal=>{
          if(!greetings.has(language))greetings.set(language,await worker.greeting(language,signal));
          return greetings.get(language);
        },call,lifetime.signal);
      }),
      get streaming(){return typeof worker.stream==='function';},
      speak({text,tone,call},cancel,onChunk){
        const signal=AbortSignal.any([lifetime.signal,cancel]);
        return enqueue(stop=>onChunk?worker.stream(text,tone,stop,onChunk):
          worker.speak(text,tone,stop,language),call,signal);
      },
      close(error){
        if(!users.delete(voice))return;
        lifetime.abort();
        if(error)onClose?.(error);
        if(!users.size)close();
      }
    };
    users.add(voice);
    return voice;
  }
  return {acquire,close};
}

export function createSpeechPool(resolve=speechPlan){
  const speakers=new Map();
  return {
    acquire(options,onClose){
      // Recheck the library inside the host. Never accept a path, command or
      // synthesis configuration from a client. An old call can keep its lease.
      const plan=resolve(options);
      if(plan.key!==options.key)throw new Error('voice changed');
      if(!speakers.has(plan.key)){
        speakers.set(plan.key,sharedSpeaker(plan,()=>speakers.delete(plan.key)));
      }
      return speakers.get(plan.key).acquire(options,onClose);
    },
    close(){for(const speaker of speakers.values())speaker.close();}
  };
}
