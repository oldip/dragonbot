'use strict';

// One local utterance. The speaker, recorder and avatar all observe the same
// bus, including when a recording begins halfway through a sentence.
window.AstraBreeze=function({ctx,decode,targetMs,canStart,started,finished,paused,failed,scheduled}){
  const rate=24000,bus=ctx.createGain(),nodes=new Set(),waiting=[];
  const first=performance.now();
  let offset=0,total=0,queued=0,next=0,done=false,closed=false,drained=false;
  let startedAt,underruns=0,gapMs=0,refilling=false;
  let lastArrival,lastDuration,delay,previous;
  bus.connect(ctx.destination);

  function close(){
    if(closed)return;
    closed=true;
    ctx.removeEventListener('statechange',change);
    window.AstraBreeze.stop(ctx,bus,nodes);
    nodes.clear();waiting.length=0;
  }
  function checkEnd(){
    // A drained queue without EOF may still receive more audio. Conversely,
    // EOF can arrive after the last source has already fired onended.
    if(closed||drained||!done||nodes.size||queued)return;
    drained=true;
    const budget=underruns?targetMs+80:delay!=null?
      targetMs*.75+(160+delay)*.25:targetMs;
    finished({startMs:Math.round(startedAt-first),underruns,gapMs:Math.round(gapMs),
      targetMs:Math.round(Math.min(600,Math.max(160,budget)))});
  }
  function pump(){
    if(closed||drained)return;
    if(ctx.state==='closed')return failed();
    if(!queued)return checkEnd();
    if(ctx.state!=='running'){paused(true);return;}
    const opening=startedAt===undefined;
    if(!opening&&ctx.currentTime>next)refilling=true;
    const bufferMs=refilling?Math.min(600,targetMs+80):targetMs;
    if((opening||refilling)&&!done&&queued*1000<bufferMs*rate)return;
    if(opening&&!canStart())return failed(true);
    // A separate 24 kHz source per batch would interpolate its last half
    // sample in isolation. Carry that sample across the 48 kHz call timeline.
    const buf=ctx.createBuffer(1,queued*2,rate*2),samples=buf.getChannelData(0);
    let at=0;
    for(const bytes of waiting){
      const pcm=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
      for(let i=0;i<bytes.length;i+=2){
        const value=pcm.getInt16(i,true)/32768;
        samples[at++]=((previous??value)+value)*.5;
        samples[at++]=previous=value;
      }
    }
    waiting.length=0;queued=0;
    // Give the rendering thread six 128-sample quanta at 48 kHz on a
    // fresh start. A late first node can overlap its on-time successor.
    const now=ctx.currentTime;
    const start=opening||now>next?now+.016:next;
    if(!opening&&start>next){
      underruns++;gapMs+=(start-next)*1000;
      const fade=Math.min(at,144); // 3 ms after a gap only
      for(let i=0;i<fade;i++)samples[i]*=i/fade;
    }
    const node=ctx.createBufferSource();
    node.buffer=buf;node.connect(bus);
    node.onended=()=>{
      nodes.delete(node);node.disconnect();
      checkEnd();
    };
    node.start(start);nodes.add(node);next=start+buf.duration;refilling=false;
    if(opening){startedAt=performance.now();started();}
    scheduled?.(start,buf);
  }
  function change(){
    if(closed||drained)return;
    if(ctx.state==='closed')return failed();
    paused(ctx.state!=='running');
    if(ctx.state==='running')try{pump();}catch{failed();}
  }
  ctx.addEventListener('statechange',change);
  function push(m){
    if(closed||drained)return;
    if(!Number.isSafeInteger(m.offset)||m.offset<0||m.offset>offset||!Array.isArray(m.chunks)||
       typeof m.done!=='boolean'||(!m.done&&!m.chunks.length)||m.offset+m.chunks.length>300)
      return failed();
    if(done)return;
    const before=total;
    for(let i=offset-m.offset;i<m.chunks.length;i++){
      const part=m.chunks[i];
      if(typeof part!=='string'||!part.length||part.length>128000)return failed();
      const raw=decode(part);
      if(!raw.length||raw.length%2||total+raw.length/2>=24*rate)return failed();
      total+=raw.length/2;queued+=raw.length/2;offset++;waiting.push(raw);
    }
    if(m.done){
      if(total<.23*rate||m.offset+m.chunks.length!==offset)return failed();
      done=true;
    }
    if(total>before){
      const now=performance.now();
      // Late packets increase the next utterance's budget. A prefetched burst
      // provides no evidence about the model's actual generation speed.
      if(lastArrival!=null&&now-lastArrival>=lastDuration/4)
        delay=Math.max(delay??0,Math.min(440,now-lastArrival-lastDuration));
      lastDuration=(total-before)*1000/rate;lastArrival=now;
    }
    pump();
  }
  return {bus,push,close};
};

// Abort the logical clip immediately. Only the retiring graph lives for
// another 5 ms, including the recorder and avatar taps on the gain node.
window.AstraBreeze.stop=function(ctx,bus,sources){
  const list=[...sources];
  let pending=list.length;
  if(!pending){bus.disconnect();return;}
  const now=ctx.currentTime,end=now+.005;
  const fade=ctx.state==='running';
  if(fade){
    bus.gain.setValueAtTime(1,now);
    bus.gain.linearRampToValueAtTime(0,end);
  }
  for(const node of list){
    function release(){
      node.onended=null;
      node.disconnect();
      if(!--pending)bus.disconnect();
    }
    node.onended=release;
    try{node.stop(fade?end:0);}
    catch{console.warn('Breeze source already stopped');release();continue;}
    if(!fade)release();
  }
};
