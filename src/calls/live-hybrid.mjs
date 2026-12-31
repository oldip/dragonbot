import {webcrypto,randomBytes} from 'node:crypto';
import {sensitive,restorable} from '../memory/memory.mjs';
import {speechGate} from './live-interruption.mjs';
import {sessionBudget,topicPolicy} from './call-options.mjs';
import {maxPcm} from './local-asr.mjs';
import {networkFailure} from '../subscription/network.mjs';
import {measureVoiceRequests} from '../chat/provider.mjs';
import {setTimeout as wait} from 'node:timers/promises';
const {subtle}=webcrypto;
const enc=new TextEncoder();
const curve={name:'ECDH',namedCurve:'P-256'};
const algorithm={name:'AES-GCM',length:256};
const sightImageBytes=1024*1024;
// Base64 includes the AES-GCM authentication tag but not the JSON envelope.
export const sightPacketChars=4*Math.ceil((sightImageBytes+16)/3);
const id=()=>randomBytes(12).toString('hex');
const faceTone=tone=>['quiet','warm','tease','bright','soft'].includes(tone)?{tone}:{};
const validText=(s,max)=>typeof s==='string'&&s.trim().length>0&&s.length<=max&&
  !/[\x00-\x1f<>\[\]\\]|https?:|trycloudflare\.com|data:(?:audio|image)/i.test(s)&&!sensitive(s);
const validTurn=t=>validText(t?.user,1300)&&validText(t?.assistant,1050)&&restorable(t,'call');

// Only send the failing step and a fixed category to the browser. A local
// speaker deadline must never be interpreted as a failed network request.
export function speechIssue(error){
  return error?.code==='speech_timeout'||error?.name==='TimeoutError'?'voice-timeout':'voice';
}
function replyIssue(error){
  if(error?.code==='call_format'||error?.subscription==='format')return 'reply-format';
  if(['login','quota','model','timeout','connection','missing','unsupported','context'].includes(error?.subscription))
    return 'subscription-'+error.subscription;
  const issue=networkFailure(error)||(error?.http>=500?'service':
    ({400:'request',401:'access',402:'balance',403:'access',404:'model',422:'request',429:error?.quota?'balance':'rate'})[error?.http]);
  return issue?'api-'+issue:'thinking';
}

// Fresh WebCrypto keys per call. The tunnel relays encrypted captions, local
// voice and the occasional requested still. The optional offline recognizer
// receives separately authenticated microphone segments over this channel.
export async function exchange(peer){
  if(typeof peer!=='string'||!/^[a-zA-Z0-9+/]{87}=$/.test(peer))throw new Error('invalid public key');
  const theirs=await subtle.importKey('raw',Buffer.from(peer,'base64'),curve,false,[]);
  const ours=await subtle.generateKey(curve,false,['deriveKey']);
  const aes=await subtle.deriveKey({name:'ECDH',public:theirs},ours.privateKey,algorithm,false,['encrypt','decrypt']);
  const publicKey=Buffer.from(await subtle.exportKey('raw',ours.publicKey)).toString('base64');
  return {publicKey,
    async seal(payload,tag){
      const iv=randomBytes(12);
      const box=await subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(tag)},aes,enc.encode(JSON.stringify(payload)));
      return {iv:iv.toString('base64'),box:Buffer.from(box).toString('base64')};
    },
    async openAudio(packet,tag){
      if(typeof packet?.iv!=='string'||packet.iv.length!==16||typeof packet.box!=='string'||
         packet.box.length>4*Math.ceil((maxPcm+16)/3))return null;
      const iv=Buffer.from(packet.iv,'base64');
      if(iv.length!==12)return null;
      const pcm=Buffer.from(await subtle.decrypt({name:'AES-GCM',iv,additionalData:enc.encode(tag)},aes,Buffer.from(packet.box,'base64')));
      return pcm.length>=3200&&pcm.length<=maxPcm&&pcm.length%2===0?pcm:null;
    },
    async openImage(packet,tag){
      const sampled=tag.startsWith('sight:');
      if(typeof packet?.iv!=='string'||packet.iv.length!==16||typeof packet.box!=='string'||
         packet.box.length>(sampled?sightPacketChars:220000))return null;
      const iv=Buffer.from(packet.iv,'base64');
      if(iv.length!==12)return null;
      const buf=Buffer.from(await subtle.decrypt({name:'AES-GCM',iv,additionalData:enc.encode(tag)},aes,Buffer.from(packet.box,'base64')));
      if(buf.length<128||buf.length>(sampled?sightImageBytes:160000)||buf[0]!==255||buf[1]!==216||
         buf[2]!==255||buf.at(-2)!==255||buf.at(-1)!==217)return null;
      return buf.toString('base64');
    }
  };
}

// Encrypted long polling for both local voices. Hold the current packet until
// the client confirms playback, a newer utterance supersedes it, or the call ends.
export function voiceFeed(waitMs=9500){
  const listeners=new Set();
  let seq=0,value={type:'waiting'},ended=false,base=0,caption;
  function publish(next){
    if(ended)return;
    // A late translation takes one cursor position without replacing the
    // current PCM clip. An earlier HTTP read may still be in flight.
    if(next.type==='subtitle'&&value.type==='pcm'&&next.id===value.header.id){
      if(caption)return;
      caption={seq:++seq,value:next};
    }else{
      if(next!==value){base=seq;caption=null;}
      // Prefetched chunks only acquire versions once playback reaches them.
      if(next.type==='pcm')seq=base+next.chunks.length+Number(!!next.duration)+Number(!!caption);
      else seq++;
      value=next;
    }
    for(const wake of [...listeners])wake();
  }
  function snapshot(after){
    if(ended||after>=seq)return null;
    if(value.type!=='pcm')return {seq,value};
    // Keep the bounded clip until ACK, even after a successful HTTP write.
    // Retries use the same cursor. Freeze this prefix before async sealing.
    const clip=value,current=()=>value===clip;
    if(caption&&after===caption.seq-1)return {...caption,current};
    // Translate the cursor back to a sample chunk index. A batch must not
    // jump over the caption, even when synthesis has already finished.
    const passed=Number(!!caption&&after>=caption.seq);
    const limit=caption&&!passed?caption.seq-base-1:Infinity;
    const offset=Math.max(0,after-base-passed);
    let to=offset,size=0;
    while(to<limit&&to<clip.chunks.length&&size+clip.chunks[to].length<=128000){
      size+=clip.chunks[to++].length;
    }
    const done=!!clip.duration&&to===clip.chunks.length&&to<limit;
    return {seq:base+to+Number(done)+passed,current,
      value:{type:'pcm',...(offset?{id:clip.header.id}:clip.header),offset,chunks:clip.chunks.slice(offset,to),done}};
  }
  function poll(after,cancel){
    if(ended||after!==seq)return Promise.resolve(snapshot(after));
    if(listeners.size>=3)throw new Error('too many reads');
    return new Promise(resolve=>{
      const finish=()=>{
        clearTimeout(timeout);listeners.delete(finish);
        cancel?.removeEventListener('abort',finish);
        resolve(snapshot(after));
      };
      const timeout=setTimeout(finish,waitMs);
      listeners.add(finish);cancel?.addEventListener('abort',finish,{once:true});
      if(cancel?.aborted)finish();
    });
  }
  function close(){
    ended=true;value=null;caption=null;
    for(const wake of [...listeners])wake();
  }
  return {publish,poll,close,get type(){return value?.type;},get version(){return seq;}};
}

// The worker validates the bounded 24 kHz mono stream. A single clip owns
// both the unacknowledged prefix and any chunks rendered ahead of playback.
export async function streamPcm(voice,line,tone,signal,header,update){
  const clip={type:'pcm',header,chunks:[]};
  const {duration}=await voice.stream(line,tone,signal,chunk=>{
    if(signal.aborted)return;
    clip.chunks.push(chunk);
    update(clip);
  });
  if(signal.aborted)return;
  clip.duration=duration;
  update(clip);
}

// Live often emits ASCII punctuation even between Chinese words. Match the
// caption to the Mandarin prosody without changing decimals or digit groups.
export function mandarinLine(text){
  const line=text.trim();
  if(!/\p{Script=Han}/u.test(line))return line;
  return line.replace(/(?<!\d),|,(?!\d)/gu,'，').replaceAll('!','！').replaceAll('?','？')
    .replaceAll(';','；').replace(/([，。！？；]) +/gu,'$1')
    .replace(/(\p{Script=Han})[ \u3000]+(?=\p{Script=Han})/gu,'$1');
}

// Both Live transcripts and structured phone replies can start a complete
// clause before the model finishes. Keep short pickups and digit groups intact.
export function phraseBoundary(text,chinese){
  const end=/[。！？!?]|[.](?=\s|$)/u.exec(text);
  if(end)return end.index+1;
  if(!chinese){
    const cut=text.length>=22?text.lastIndexOf('、'):-1;
    return cut>=13?cut+1:0;
  }
  let letters=0;
  for(let i=0;i<text.length;i++){
    if(/[\p{Script=Han}a-zA-Z]/u.test(text[i]))letters++;
    if(letters>=6&&/[，,；;]/.test(text[i])&&!/\d/.test(text[i-1]))return i+1;
  }
  return 0;
}

export function conversation({voice,delegate,signal,language='ja',streaming=false,modelStreaming=false,remember=false,fullContext=false,settleMs=620,frameMs=2400,waitMs=9500,now=Date.now,
  duration,topics=topicPolicy({},duration),topicContext,sight,faces,resetThread}){
  if(!['ja','zh'].includes(language))throw new Error('unsupported language');
  const chinese=language==='zh';
  // Only local ASR delegates text incrementally. Streaming audio from a
  // capable voice is independent of when the text becomes available.
  const earlySpeech=!!sight&&modelStreaming===true;
  const history=[],seen=new Set(),feed=voiceFeed(waitMs),gate=speechGate(language);
  // Keep the cacheable transcript separate from the pairs eligible for
  // post-call memory. A played aside has no caller turn of its own.
  const timeline=fullContext?[]:null;
  function turnContext(){
    return timeline?{history:history.slice(),callContext:topicContext,callTimeline:timeline.slice()}:
      {history:history.slice(-6)};
  }
  const {publish}=feed;
  // Do not replace an unacknowledged audio packet with a subtitle. After
  // playback starts the caption can arrive either during or after the clip.
  let lateCaption;
  function sendCaption(part){
    const header=part.pcm?.header??part.packet;
    if(!part.started||!header?.captionPending||!part.zh||lateCaption?.id===part.id)return;
    const {id,zh}=part;
    publish({type:'subtitle',id,zh});
    lateCaption={seq:feed.version,id,zh};
  }
  async function poll(after,cancel){
    const snap=await feed.poll(after,cancel);
    // Polling coalesces updates. If the tail or idle replaced a caption
    // before the browser received it, carry it on the next packet instead.
    if(snap&&lateCaption&&after<lateCaption.seq&&lateCaption.seq<snap.seq){
      const {id,zh}=lateCaption;
      return {...snap,value:{...snap.value,subtitle:{id,zh}}};
    }
    return snap;
  }
  let begun=false,ended=false;
  let timer,turn,revision=0,fragments=[],utterance=0,committedEnd=-1,latestEnd=-1;
  let camera=0,screen=false,highest=0,frameJob,capture,staged,received=0,windowAt=Date.now(),turns=0;
  let sightTicket;
  // Only the phone can offer a quiet moment. Never pair an unsolicited line
  // with a fabricated user turn or reuse its camera frame for a real question.
  let topic=null,unanswered='',previousTopic='',quietUntil=0,nextTopic=0,checks=0;
  let streak=0,ordinaryAt=0,sceneAt=0;
  const recentRemarks=[];
  const maxTurns=sessionBudget(125,duration);
  // The phone measures playback locally. Allow for its acknowledgement
  // reaching us slightly later, without accepting immediate follow-ups.
  const resetQuiet=()=>{quietUntil=now()+topics.quietMs-500;};
  function clearFrame(){
    clearTimeout(capture?.ttl);
    frameJob?.resolve(null);frameJob=null;capture=null;
  }
  function discard(continuation=false){
    revision++;turn?.abort();turn=null;
    lateCaption=null;
    clearTimeout(topic?.timer);topic=null;
    clearTimeout(timer);
    if(!continuation)clearFrame();
    staged=null;
  }
  function stop(){
    if(ended)return;
    ended=true;discard();gate.clear();feed.close();fragments=[];seen.clear();
    if(timeline)timeline.length=0;
    if(!remember)history.length=0;
    voice.close();
  }
  signal.addEventListener('abort',stop,{once:true});
  if(signal.aborted)stop();
  function resume(){
    if(!remember)return [];
    return history.filter(validTurn).map(p=>({...p}));
  }
  function start(){
    if(begun||ended)return;
    begun=true;
    if(fragments.length){plan();return;}
    const rev=revision;
    voice.ready.then(audio=>{
      if(ended||revision!==rev||fragments.length)return;
      const zh=chinese?'喂，听得见吗？我在呢。':'喂？……呵呵，等你呢。';
      staged={id:id(),greeting:true,line:chinese?zh:'もしもし。……ふふ、待ってたよ。'};
      publish({type:'speak',id:staged.id,end:-1,zh,...audio,...(faces?{aux:false}:{})});
    }).catch(error=>{if(!ended&&revision===rev)failTurn(speechIssue(error));});
  }
  function listen(e){
    if(ended||typeof e.delta!=='string'||!e.delta||!Number.isFinite(e.start_ms)||
      !Number.isFinite(e.end_ms)||e.end_ms<e.start_ms||e.end_ms<committedEnd)return;
    const marker=e.event_id||[e.start_ms,e.end_ms,e.delta].join('/');
    if(seen.has(marker))return;
    seen.add(marker);if(seen.size>1400)seen.delete(seen.values().next().value);
    const next=gate.push(e,{busy:!!(staged||turn),draft:!!turn&&(!staged||!!topic&&!staged.started),voiceText:staged?.line});
    if(next)acceptSpeech(next);
  }
  function acceptSpeech(e){
    if(!fragments.length&&!/[\p{N}\p{L}]/u.test(e.delta))return;
    // Preserve the last aside for the reply, but restore normal pacing.
    streak=0;ordinaryAt=0;sceneAt=0;
    resetQuiet();
    // A delayed final word can cross the silence threshold while the
    // previous frame is in flight. Cancel the draft, keep just that still.
    const samePhrase=!!(!topic&&capture&&capture.version===camera&&Date.now()-capture.at<1300&&
      e.end_ms-capture.end<=1400&&e.start_ms-latestEnd<900);
    discard(samePhrase);
    latestEnd=Math.max(latestEnd,e.end_ms);
    // Local recognition sends whole phrases. A pause may cancel an answer
    // without committing the question. Keep its caption until shift().
    if(sight&&!fragments.length)utterance++;
    fragments.push({at:e.start_ms,text:e.delta.slice(0,1500),measure:sight?e.measure:null});fragments=fragments.slice(-240);
    sight?.speech('user',e.delta);
    const recent=words();
    if(capture&&(!validText(recent,1300)||recent.startsWith('/')))clearFrame();
    if(sight)listenForView({utterance,heard:recent.slice(-1300).toWellFormed(),delta:e.delta,end:latestEnd});
    else if(feed.type!=='listening'&&!frameJob)publish({type:'listening',heard:recent.slice(-110),end:latestEnd});
    if(begun)plan();
  }
  function words(){
    return fragments.slice().sort((a,b)=>a.at-b.at).map(p=>p.text).join('').trim();
  }
  function listenForView(transcript={}){
    const text=words();
    sightTicket=camera&&validText(text,1300)&&!text.startsWith('/')?sight?.ask():undefined;
    publish({type:'listening',...transcript,...(sightTicket?{sightTicket,version:camera}:{})});
  }
  function plan(){
    clearTimeout(timer);
    const t=words();
    const delay=settleMs<100?settleMs:/[，,、…]$|(?:我想|就是|然后|那个|还有|因为|等一下)$/.test(t)?1400:
      /[。？！?!]$/.test(t)?Math.max(480,settleMs-190):settleMs;
    timer=setTimeout(()=>void respond(revision),delay);
  }
  function requestFrame(){
    if(!camera)return null;
    if(capture?.version===camera)return capture.promise;
    const snap=capture={version:camera,at:Date.now(),end:latestEnd};
    snap.ttl=setTimeout(()=>{if(capture===snap)clearFrame();},Math.max(2500,frameMs+50));
    snap.promise=new Promise(resolve=>{
      const ticket=id(),version=camera;
      const job=frameJob={ticket,version,resolve:img=>{
        clearTimeout(job.timeout);
        if(frameJob===job)frameJob=null;
        resolve(img);
      }};
      job.timeout=setTimeout(()=>job.resolve(null),frameMs);
      publish({type:'frame',ticket,version,...(topic?{topic:topic.id}:{})});
    });
    return snap.promise;
  }
  // A server-issued ticket joins this particular transcript to the next
  // capture, even when the browser is still in cooldown or uploading it.
  async function visual(job,asked){
    if(!camera)return {frame:null};
    if(!sight)return {frame:await requestFrame()};
    const version=camera;
    if(asked){
      const description=await sight.forTurn(sightTicket,job.signal);
      if(camera!==version||job.signal.aborted||!sight.visible)return {};
      return {subscriptionView:description};
    }
    for(let i=0;i<48&&sight.pending&&camera===version;i++)await wait(100,undefined,{signal:job.signal});
    if(camera!==version||!sight.visible||sight.version!==version)return {};
    return {subscriptionView:sight.pending?'':sight.latest()};
  }
  function shift(){
    clearFrame();
    committedEnd=Math.max(committedEnd,latestEnd);fragments=[];
  }
  function failTurn(kind){
    // No playback acknowledgement will arrive. Release the draft now so a
    // short answer is not mistaken for an interruption of an ongoing reply.
    discard();shift();gate.clear();resetQuiet();
    publish({type:'error',kind});
    const failed=feed.version;
    timer=setTimeout(()=>{
      if(!ended&&feed.version===failed&&feed.type==='error')publish({type:'idle'});
    },4500);
    timer.unref?.();
  }
  function dropTopic(){
    if(!topic)return;
    discard();publish({type:'idle'});resetQuiet();
  }
  function offerTopic(d){
    // The revision also advances when video *stops*. An old audio cue must
    // never reopen after a camera -> voice round trip or bypass scene pacing.
    const audioOnly=d.audioOnly===true;
    if(!begun||highest!==d.version||audioOnly!==(camera===0)||(audioOnly&&d.scene===true)||
        typeof d.id!=='string'||!/^[a-f0-9]{48}$/.test(d.id))return false;
    if(topic?.id===d.id)return true;
    const t=now(),scene=d.scene===true;
    // An early check can skip only the unanswered delay. Never skip the
    // user's quiet period, minimum interval, cooldown or total budget.
    if(d.after!==feed.version||turn||staged||fragments.length||t<quietUntil||
        t<nextTopic||checks>=topics.limit||feed.type!=='idle')return false;
    if(t<ordinaryAt){
      if(!scene||t<sceneAt)return false;
      sceneAt=t+topics.sceneGapMs;
    }else if(streak)ordinaryAt=t+topics.retryMs[streak-1];
    checks++;nextTopic=t+topics.intervalMs;
    clearFrame();
    const job=turn=new AbortController();
    const slot=topic={id:d.id,timer:setTimeout(dropTopic,14000)};
    const alive=()=>!ended&&topic===slot&&highest===d.version&&!job.signal.aborted;
    void (async()=>{
      const view=audioOnly?{frame:null}:await visual(job,false);
      if(!alive()||(!audioOnly&&!view.frame&&!view.subscriptionView))return;
      clearFrame();
      const result=await delegate({proactive:true,hybrid:true,language,...turnContext(),scene,unanswered:streak>0,
        audioOnly,topicIdeas:topics.ideas===true,topicContext:scene?undefined:topicContext,previousTopic,...view,screen,signal:job.signal,alive});
      if(!alive()||!validText(result?.out,100)||result.searchQuery)return;
      const line=chinese?mandarinLine(result.out):result.ja;
      if(!validText(line,95)||!(chinese?/[\p{L}\p{N}]/u:/[ぁ-んァ-ヿ]/u).test(line))return;
      const zh=chinese?line:result.out.trim();
      if(recentRemarks.some(r=>r.zh===zh||r.line===line.trim())||streak&&/[?？]/u.test(line+zh))return;
      const clip=id();
      faces?.decide('output',line.trim(),clip,job.signal);
      const sound=await voice.speak(line.trim(),result.tone,job.signal);
      if(!alive())return;
      staged={id:clip,line:line.trim(),topic:slot.id,zh,started:false};
      publish({type:'speak',id:staged.id,topic:slot.id,end:latestEnd,zh,...sound,...faceTone(result.tone)});
    })().catch(()=>{}).finally(()=>{
      // Poor visibility, a deliberate pass and a failed optional lookup are
      // all silence. Never show them as an error in the middle of a call.
      if(alive()&&!staged)dropTopic();
    });
    return true;
  }
  async function respond(rev){
    if(ended||rev!==revision||!begun)return;
    const question=words();
    if(!question||!/[\p{L}\p{N}]/u.test(question)){shift();publish({type:'idle'});return;}
    const job=turn=new AbortController();
    const alive=()=>!ended&&revision===rev&&!job.signal.aborted;
    if(Date.now()-windowAt>60000){windowAt=Date.now();received=0;}
    if(++received>14||++turns>maxTurns){failTurn('pace');return;}
    let stage='thinking';
    try{
      const measure=fragments.at(-1)?.measure;
      const stats=measure?{seq:measure.seq,asrMs:measure.asrMs}:null;
      const safe=validText(question,1300)&&!question.startsWith('/');
      if(safe)faces?.decide('input',question,'',job.signal);
      const waitView=stats&&safe&&camera?performance.now():null;
      const view=safe&&camera?await visual(job,true):{frame:null};
      if(!alive())return;
      if(waitView!==null)stats.viewMs=performance.now()-waitView;
      publish({type:stage});
      // Only one early cut per answer. The next clip may render in parallel
      // with playback, but cannot replace the first packet until its ACK.
      let head,rendering,tail;
      function offer(part){
        if(!alive()||!part.packet||part===tail&&!head.played)return;
        staged=part;
        publish(part.packet);
        if(part.pcm?.duration)timer=setTimeout(()=>control({action:'skipped',id:part.id}),part.pcm.duration+18000);
      }
      async function render(part){
        if(!alive())return;
        const {line,tone}=part;
        const first=part!==tail;
        const header={id:part.id,end:latestEnd,zh:part.zh,...faceTone(tone),...(!first?{aux:false}:{})};
        const synthesis=performance.now();
        function update(packet){
          if(!alive())return;
          if(stats&&first&&!header.timing){
            const at=performance.now();
            header.timing={...stats,ttsMs:at-synthesis,hostMs:at-measure.at};
          }
          if(part===head&&!chinese&&!part.packet){
            // The translation may have finished during synthesis.
            header.zh=part.zh;
            if(!part.zh)header.captionPending=true;
          }
          if(streaming)part.pcm=packet;
          part.packet=streaming?packet:{type:'speak',...header,...packet};
          offer(part);
        }
        if(streaming)await streamPcm(voice,line,tone,job.signal,header,update);
        else update(await voice.speak(line,tone,job.signal));
      }
      function firstPart(line,zh,tone){
        const part={id:id(),line,zh,tone,started:false};
        faces?.decide('output',line,part.id,job.signal);
        publish({type:'rendering'});
        return part;
      }
      function onSpeechText({text,tone,complete=false}){
        if(!alive()||head||!validText(text,110)||!faceTone(tone).tone)return false;
        const partial=chinese?mandarinLine(text):text.trim();
        // Even without punctuation, closing the Japanese field is a safe
        // boundary. The model still has the Chinese subtitle left to write.
        const finished=!chinese&&complete;
        const cut=finished?partial.length:phraseBoundary(partial,chinese);
        // A period at a packet boundary can still turn into a decimal.
        if(!cut||!finished&&cut===partial.length&&partial.endsWith('.'))return false;
        const line=partial.slice(0,cut).trim();
        if(!finished&&(line.match(/[\p{L}\p{N}]/gu)?.length??0)<3||
          !chinese&&!/[ぁ-んァ-ヿ]/u.test(line))return false;
        head=firstPart(line,chinese?line:'',tone);
        head.advance=()=>{
          head.played=true;
          if(tail?.packet)offer(tail);
          else publish({type:'rendering'});
        };
        rendering=Promise.resolve().then(()=>render(head)).catch(error=>{
          if(alive())failTurn(speechIssue(error));
        });
        return true;
      }
      const answer=()=>delegate({question,...turnContext(),hybrid:true,language,signal:job.signal,...view,screen:!!(view.frame||view.subscriptionView)&&screen,
        ...(earlySpeech?{onSpeechText}:{}),...(!timeline&&unanswered?{opener:unanswered}:{}),alive});
      const result=safe?await (stats?measureVoiceRequests(stats,answer):answer()):
        {ja:'その話は、ここだけの秘密にしておこう。',out:'这件事，就当作我们之间的秘密吧。',tone:'soft'};
      if(!alive())return;
      const line=chinese?result?.out:result?.ja;
      if(!validText(line,110)||!(chinese?/[\p{L}\p{N}]/u:/[ぁ-んァ-ヿ]/u).test(line)||
         !validText(result?.out,240)||result.searchQuery){failTurn('reply-format');return;}
      const spoken=chinese?mandarinLine(line):line.trim();
      const zh=chinese?spoken:result.out.trim();
      const pair=safe?{user:question,assistant:zh}:null;
      stage='voice';
      if(!head){
        const single=firstPart(spoken,zh,result.tone);
        single.pair=pair;
        await render(single);
        return;
      }
      if(!spoken.startsWith(head.line)||head.tone!==result.tone){
        failTurn('reply-format');return;
      }
      if(!chinese){
        head.zh=zh;
        sendCaption(head);
      }
      const rest=spoken.slice(head.line.length).trim();
      if(!/[\p{L}\p{N}]/u.test(rest)){
        head.advance=null;
        head.pair=pair;
        head.whole=spoken;
        if(head.played)finishReply(pair,spoken);
        return;
      }
      // One translation belongs to the first clip, even if it arrived late.
      tail={id:id(),line:rest,zh:chinese?rest:'',tone:result.tone,pair,whole:spoken,started:false};
      await rendering;
      if(alive())await render(tail);
    }catch(error){
      if(!alive())return;
      failTurn(stage==='voice'?speechIssue(error):replyIssue(error));
    }
  }
  function finishReply(pair,line){
    if(pair)unanswered='';
    if(pair&&validTurn(pair)){
      history.push(pair);
      timeline?.push(pair);
      if(!timeline&&!remember&&history.length>6)history.shift();
    }
    if(line)sight?.speech('assistant',line);
    staged=null;turn=null;
    const follow=gate.atBoundary();
    if(follow)acceptSpeech(follow);
    else publish({type:'idle'});
  }
  function control(d){
    if(ended)return false;
    if(d.action==='topic')return offerTopic(d);
    if(d.action==='skipTopic'){
      if(!topic||topic.id!==d.id||d.version!==highest)return false;
      dropTopic();return true;
    }
    if(d.action==='camera'&&sight&&(d.version>=1000000||!sight.setView(d)))return false;
    if(d.action==='camera'&&highest>0&&d.version===highest&&d.on===!!camera)return screen===(d.on&&d.screen===true);
    if(d.action==='camera'&&Number.isSafeInteger(d.version)&&d.version>highest&&d.version<1000000&&typeof d.on==='boolean'){
      dropTopic();resetQuiet();
      clearFrame();highest=d.version;camera=d.on?highest:0;screen=d.on&&d.screen===true;
      const inflight=!!turn&&!staged&&fragments.length>0;
      if(inflight||sight&&!staged&&fragments.length&&begun){
        discard();listenForView();plan();
      }
      // A new capture version is a different visual source, even when
      // the first frame happens to have the same description.
      resetThread?.({finishTurn:!!(turn&&(!fragments.length||staged?.advance))});
      return true;
    }
    if(!staged||d.id!==staged.id)return false;
    if(d.action==='began'){
      faces?.cancel('input');
      if(topic){
        clearTimeout(topic.timer);
        topic.timer=setTimeout(dropTopic,30000);
      }
      if(!staged.greeting)shift();
      staged.started=true;
      sendCaption(staged);
      return true;
    }
    if(d.action==='played'||d.action==='skipped'){
      if(staged.pcm){
        if(d.action==='played'&&(!staged.started||!staged.pcm.duration))return false;
        clearTimeout(timer);
      }
      faces?.cancel('output');
      resetQuiet();
      if(d.action==='skipped'||sight&&!staged.started)turn?.abort();
      if(staged.advance&&staged.started&&d.action==='played'){
        const first=staged;
        staged=null;
        gate.rememberVoice(first.line);
        first.advance();
        return true;
      }
      if(topic){
        if(staged.started&&d.action==='played'){
          previousTopic=unanswered=staged.zh;
          timeline?.push({assistant:staged.zh});
          recentRemarks.push({zh:staged.zh,line:staged.line});
          if(recentRemarks.length>4)recentRemarks.shift();
          streak=Math.min(streak+1,topics.retryMs.length);
          // The browser measures from playback end. Allow for the same
          // slight acknowledgement delay as the normal quiet period.
          ordinaryAt=now()+topics.retryMs[streak-1]-500;
          nextTopic=Math.max(nextTopic,now()+topics.cooldownMs);
        }
        clearTimeout(topic.timer);topic=null;
      }
      if(!staged.greeting)shift();
      if(d.action==='played')gate.rememberVoice(staged.line);
      const played=d.action==='played'&&(!sight||staged.started);
      finishReply(played?staged.pair:null,played&&!staged.greeting?(staged.whole??staged.line):'');
      return true;
    }
    return false;
  }
  async function image(d,box){
    const pending=frameJob;
    if(!pending||ended||d.version!==camera||d.ticket!==pending.ticket||d.version!==pending.version||pending.busy)return false;
    pending.busy=true;
    let picture=null;
    try{if(d.packet)picture=await box.openImage(d.packet,'frame:'+d.ticket);}catch{}
    if(frameJob!==pending||ended||camera!==d.version)return false;
    pending.resolve(picture);return true;
  }
  return {start,listen,control,image,poll,resume,stop,get version(){return feed.version;}};
}
