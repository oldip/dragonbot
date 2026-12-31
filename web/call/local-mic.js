// Loaded both by the page and as an AudioWorklet. Only utterances leave the
// browser, never a live microphone stream. Keep a short lead-in for consonants.
(()=>{
  'use strict';
  const rate=16000,frame=320,lead=12,maxFrames=700;
  function segmenter(inputRate,emit,asrPauseMs){
    const pause=Number.isInteger(asrPauseMs)&&asrPauseMs>=100&&asrPauseMs<=5000?asrPauseMs:600;
    const tail=Math.ceil(pause/(1000*frame/rate));
    let input=0,sum=0,n=0,pos=0,energy=0,peak=0,chunk=new Int16Array(frame);
    let before=[],parts=[],attack=0,quiet=0,floor=0.0012,more=false;
    function send(continuePhrase){
      // A long utterance can reach the packet limit in the middle of a
      // pause. Carry those quiet frames forward so the wait is counted once.
      const carry=continuePhrase?quiet:0;
      const end=continuePhrase?parts.length-carry:parts.length-Math.max(0,quiet-6);
      const block=new Int16Array(end*frame);
      for(let i=0;i<end;i++)block.set(parts[i],i*frame);
      emit({pcm:block.buffer,more:continuePhrase,continuing:more,quietMs:quiet*frame*1000/rate});
      parts=carry?parts.slice(end):[];more=continuePhrase;attack=0;quiet=carry;
    }
    function accept(samples){
      const rms=Math.sqrt(energy/frame);
      const threshold=Math.max(0.0045,Math.min(0.025,floor*2.9));
      const audible=rms>(parts.length||more?threshold*0.68:threshold)&&peak>0.008;
      if(parts.length||more){
        parts.push(samples);
        quiet=audible?0:quiet+1;
        if(quiet>=tail)send(false);
        else if(parts.length>=maxFrames)send(true);
      }else{
        before.push(samples);
        if(before.length>lead)before.shift();
        if(!audible)floor=floor*0.97+rms*0.03;
        attack=audible?attack+1:0;
        if(attack>=3){parts=before;before=[];}
      }
    }
    return buffer=>{
      for(let i=0;i<buffer.length;i++){
        sum+=buffer[i];n++;
        input+=rate;
        if(input<inputRate)continue;
        const value=Math.max(-1,Math.min(1,sum/n));
        sum=n=0;
        // Some hands-free headsets expose narrowband audio. Preserve its
        // duration when the device sample rate falls below the ASR rate.
        do{
          input-=inputRate;
          energy+=value*value;peak=Math.max(peak,Math.abs(value));
          chunk[pos++]=Math.round(value*32767);
          if(pos===frame){
            accept(chunk);
            chunk=new Int16Array(frame);pos=energy=peak=0;
          }
        }while(input>=inputRate);
      }
    };
  }
  if(typeof registerProcessor==='function'){
    registerProcessor('dragonbot-listen',class extends AudioWorkletProcessor{
      constructor(){
        super();
        this.port.onmessage=({data})=>{
          this.push=data.on?segmenter(sampleRate,packet=>{
            // Main-thread delivery can lag the audio clock in a background tab.
            if(data.timed)packet.clock=currentTime;
            this.port.postMessage({...packet,epoch:data.epoch},[packet.pcm]);
          },data.asrPauseMs):null;
        };
      }
      process(inputs){
        const samples=inputs[0]?.[0];
        if(this.push&&samples)this.push(samples);
        return true;
      }
    });
    return;
  }
  async function microphone(ctx,stream,send,error,asrPauseMs,boundary){
    let node,push,epoch=0,on=false,closed=false,serial=0,phrase=0,waiting=0;
    let abort=new AbortController(),flight=Promise.resolve();
    const source=ctx.createMediaStreamSource(stream),silent=ctx.createGain();
    silent.gain.value=0;
    function queue(data){
      if(!on||closed||data.epoch!==epoch)return;
      if(waiting>=3){error('slow');return;}
      const seq=++serial;
      if(!data.continuing)phrase=seq;
      const entry={seq,phrase,more:data.more};
      if(boundary&&!data.more){
        const queued=Number.isFinite(data.clock)?Math.max(0,ctx.currentTime-data.clock)*1000:0;
        boundary(seq,data.quietMs,performance.now()-queued);
      }
      const signal=abort.signal;
      waiting++;
      flight=flight.then(async()=>{
        if(!signal.aborted)await send(data.pcm,entry,signal);
      }).catch(e=>{if(!signal.aborted)error(e?.reason||'network');}).finally(()=>{
        new Uint8Array(data.pcm).fill(0);
        waiting--;
      });
    }
    if(ctx.audioWorklet&&window.AudioWorkletNode){
      try{
        await ctx.audioWorklet.addModule('/local-mic.js');
        node=new AudioWorkletNode(ctx,'dragonbot-listen',{channelCount:1,channelCountMode:'explicit'});
        node.port.onmessage=e=>queue(e.data);
        node.onprocessorerror=()=>{if(!closed)error('audio');};
      }catch{} // Older embedded browsers can fall back to a local processor.
    }
    if(!node){
      node=ctx.createScriptProcessor(2048,1,1);
      node.onaudioprocess=e=>push?.(e.inputBuffer.getChannelData(0));
    }
    source.connect(node);node.connect(silent);silent.connect(ctx.destination);
    function enable(next){
      if(closed||next===on)return;
      on=next;epoch++;
      if(!on){abort.abort();abort=new AbortController();}
      if(node.port)node.port.postMessage({on,epoch,asrPauseMs,timed:!!boundary});
      else push=on?segmenter(ctx.sampleRate,data=>queue({...data,epoch}),asrPauseMs):null;
    }
    return {enable,get busy(){return waiting>0;},close(){
      if(closed)return;
      enable(false);closed=true;abort.abort();
      if(node.port){node.port.onmessage=null;node.port.close();}
      else node.onaudioprocess=null;
      source.disconnect();node.disconnect();silent.disconnect();
    }};
  }
  window.AstraLocalMic=microphone;
})();
