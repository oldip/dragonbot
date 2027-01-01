import http from 'node:http';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {localRoot} from '../paths.mjs';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {connectLive} from './live-model.mjs';
import {connectSubscription,subscriptionSight} from '../subscription/voice.mjs';
import {createPhoneSession} from '../subscription/text.mjs';
import {networkFailure} from '../subscription/network.mjs';
import {asrAvailable,startAsr,localSession,maxPcm} from './local-asr.mjs';
import {loadAvatar} from './avatar.mjs';
import {createAuxReactions} from './aux-reaction.mjs';
import {reactionFeed} from './reply-cues.mjs';
import {activeRules,enabledSpecials,renderProfile} from '../../web/call/avatar-options.js';
import {isStockVoice,voiceName} from './voice-settings.mjs';
import {canSpeak,openSpeech} from './live-speech.mjs';
import {isBreeze} from './tts-models.mjs';
import {conversation,exchange,sightPacketChars,speechIssue} from './live-hybrid.mjs';
import {liveConversation} from './live-japanese.mjs';
import {canConvert,openConverter} from './live-vc-worker.mjs';
import {conversionSession,liveSubtitles} from './live-vc.mjs';
import {tunnel,verifyOrigin} from './live-tunnel.mjs';
import {desktopPort as defaultDesktopPort,validFixedRoute} from './phone-tunnel.mjs';
import {defaultDuration,defaultInviteMs,defaults,acceptsCallOption,topicPolicy,sightPolicy} from './call-options.mjs';
import {invitationLine} from './call-skill.mjs';

const secret=()=>randomBytes(24).toString('hex');
const valid=s=>typeof s==='string'&&/^[a-f0-9]{48}$/.test(s);
const equal=(a,b)=>valid(a)&&valid(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const minutes=60000;
export const invitationMs=defaultInviteMs,callMs=defaultDuration;
// A stable browser origin lets desktop calls reuse site permissions.
// Each call still owns its own short-lived listener and one-time ticket.
export const desktopCallPort=defaultDesktopPort;
export const fallback='QQ 没能发出通话链接。打开电脑上的「通话中心」，用手机相机扫一次性二维码就能接听。';
export const inviteText=(url,{greeting,autoCamera=true,remaining=invitationMs}={})=>{
  const button=autoCamera?'开视频接听（默认前摄，随时可关）':'语音接听（可手动开镜头）';
  const seconds=Math.ceil(remaining/1000);
  const hours=Math.floor(seconds/3600),mins=Math.floor(seconds/60)%60;
  const left=hours===24?'1 天':[hours&&hours+' 小时',mins&&mins+' 分钟',seconds%60&&seconds%60+' 秒'].filter(Boolean).join(' ');
  return [invitationLine(greeting),button+' · 还剩 '+left+' · 请勿转发',url].filter(Boolean).join('\n');
};
// Also cover a custom hostname, including a previously configured domain.
export const hasCallLink=s=>/\b[a-z0-9-]+\.trycloudflare\.com\b|\/(?:#|%23)[a-f0-9]{48}/i.test(s);
export {voiceCommand} from './call-skill.mjs';

function loadArtwork(){
  try{return readFileSync(join(localRoot,'assets','astra-ns.jpg'));}
  catch{return null;} // The call page has a built-in star avatar.
}
const files=new Map([
  ['/', ['live.html','text/html; charset=utf-8']],
  ['/phone.css',['live.css','text/css; charset=utf-8']],
  ['/phone.js',['live-client.js','text/javascript; charset=utf-8']],
  ['/local-mic.js',['local-mic.js','text/javascript; charset=utf-8']],
  ['/timing.js',['live-timing.js','text/javascript; charset=utf-8']],
  ['/avatar.css',['live-avatar.css','text/css; charset=utf-8']],
  ['/wide.css',['live-wide.css','text/css; charset=utf-8']],
  ['/pet.css',['live-pet.css','text/css; charset=utf-8']],
  ['/pet.js',['live-pet.js','text/javascript; charset=utf-8']],
  ['/captions.js',['live-captions.js','text/javascript; charset=utf-8']],
  ['/preview.js',['live-preview.js','text/javascript; charset=utf-8']],
  ['/avatar.js',['live-avatar.js','text/javascript; charset=utf-8']],
  ['/avatar-options.js',['avatar-options.js','text/javascript; charset=utf-8']],
  ['/cubism.js',['live-cubism.js','text/javascript; charset=utf-8']],
  ['/reactions.js',['live-reactions.js','text/javascript; charset=utf-8']],
  ['/breeze.js',['live-breeze.js','text/javascript; charset=utf-8']],
  ['/voice-stream.js',['live-vc-client.js','text/javascript; charset=utf-8']],
  ['/topics.js',['live-topics.js','text/javascript; charset=utf-8']],
  ['/scene.js',['live-scene.js','text/javascript; charset=utf-8']],
  ['/mp4.js',['live-mp4.js','text/javascript; charset=utf-8']],
  ['/record.js',['live-record.js','text/javascript; charset=utf-8']],
  ['/film.js',['live-film.js','text/javascript; charset=utf-8']],
  ['/pcm.js',['live-pcm.js','text/javascript; charset=utf-8']],
  ['/favicon.ico',['../../assets/astra.ico','image/x-icon']]
]);
const headers={
  'Cache-Control':'no-store, private, max-age=0','Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
  'Cross-Origin-Resource-Policy':'same-origin',
  'Permissions-Policy':'camera=(self), geolocation=(), microphone=(self), display-capture=()',
  'Content-Security-Policy':"default-src 'none'; img-src 'self' blob:; connect-src 'self'; media-src blob: 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
};
const json='application/json; charset=utf-8';
function end(res,status,body={},type=json,mediaOrigin,desktopPage=false,cubism=false){
  if(res.destroyed||res.writableEnded)return;
  const bytes=type===json?Buffer.from(JSON.stringify(body)):body;
  const extra=mediaOrigin?{'Content-Security-Policy':headers['Content-Security-Policy'].replace("connect-src 'self'",
    "connect-src 'self' "+new URL(mediaOrigin).origin.replace(/^http/,'ws'))}:{};
  // Only a locally dialled desktop page can ask for display access. A phone
  // invitation opened on a PC still gets the restrictive default.
  if(desktopPage)extra['Permissions-Policy']=headers['Permissions-Policy'].replace('display-capture=()','display-capture=(self)');
  if(cubism&&mediaOrigin)extra['Content-Security-Policy']=extra['Content-Security-Policy'].replace("script-src 'self'","script-src 'self' 'wasm-unsafe-eval'");
  res.writeHead(status,{...headers,...extra,'Content-Type':type,'Content-Length':Buffer.byteLength(bytes)});
  res.end(bytes);
}
async function read(req,limit){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')||
     (+req.headers['content-length']||0)>limit||req.headers['content-encoding'])return null;
  let bytes=0;
  const chunks=[];
  for await(const b of req){
    bytes+=b.length;
    if(bytes>limit)return null;
    chunks.push(b);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return null;}
}
export function validOffer(sdp){
  if(typeof sdp!=='string'||sdp.length>57000||!/^v=0\r?\n/.test(sdp))return false;
  const media=Array.from(sdp.matchAll(/^m=(\S+)/gm),m=>m[1]);
  const video=media.includes('video');
  if(media.length!==(video?3:2)||!media.includes('audio')||!media.includes('application')||
    !/^a=fingerprint:/m.test(sdp)||!/^a=ice-ufrag:/m.test(sdp))return false;
  if(!video)return true;
  const block=sdp.split(/^m=/m).find(section=>section.startsWith('video '));
  return !!block&&/^video \d+ UDP\/TLS\/RTP\/SAVPF \d+/i.test(block)&&/^a=sendonly\r?$/m.test(block)&&
    !/^a=(?:recvonly|inactive|sendrecv)\r?$/m.test(block)&&/^a=rtpmap:\d+ (?:H264|VP8|VP9|AV1)\/90000/im.test(block);
}

// Older QQ shortcuts and clients can still suggest a language, never a route.
const localLanguages=new Map([['ja','ja'],['zh','zh'],['hybrid','ja'],['live-ja','ja'],['hybrid-zh','zh'],['live-zh','zh']]);

export const recordingMode=value=>value==='audio'||value==='video'?value:'off';
export const callMode=value=>value==='deep'?'deep':'live';
export const cameraMode=value=>value===undefined||value==='on'?'on':value==='invite'?'invite':'off';
export const cameraOn=(mode,video)=>mode==='on'||(mode==='invite'&&video===true);

export function createCalls({key,subscription=false,readContext,callDefaults=()=>({}),recordingDefault=()=>'off',onCommit=()=>{},onStatus=()=>{},delegate,translate,
  localAsr=false,localService='',recognizer=startAsr,canRecognize=model=>asrAvailable(undefined,model),describe,judge,chinese,
  companionName,provider=subscription?connectSubscription:connectLive,expose=tunnel,verify=verifyOrigin,phoneRoute=()=>null,now=Date.now,artwork=loadArtwork,avatar=loadAvatar,desktopPort=desktopCallPort,
  available=canSpeak,speech=openSpeech,residentSpeech,
  converterAvailable=canConvert,converter=openConverter,makeConversation=conversation,prewarm=false,
  inviteLifetime,maxDuration,callTuning=()=>defaults,conversionSettings=()=>undefined,previewVoice=()=>undefined,heartbeat=38000}){
  const relay=subscription||localAsr;
  const canReact=avatar=>relay&&typeof judge==='function'&&!!avatar&&avatar.settings?.intensity!==0;
  if(localAsr&&!subscription&&(!['api','deepseek','custom'].includes(localService)||typeof describe!=='function'))
    throw Error('Local ASR requires a configured speech and vision route');
  let current=null,lastAttempt=-Infinity;
  const active=c=>c===current&&!c.abort.signal.aborted;
  function suggestedRecording(){
    try{return recordingMode(recordingDefault());}catch{return 'off';}
  }
  // Take a single snapshot before prewarming. A settings change takes
  // effect on the next invitation, including when switching languages.
  function snapshot(){
    let prefs;
    try{prefs=callTuning()??defaults;}catch{prefs=defaults;}
    const option=name=>acceptsCallOption(name,prefs[name])?prefs[name]:defaults[name];
    const duration=maxDuration??(acceptsCallOption('callMinutes',prefs.callMinutes)?prefs.callMinutes*minutes:callMs);
    const waitMs=inviteLifetime??(acceptsCallOption('inviteMinutes',prefs.inviteMinutes)?prefs.inviteMinutes*minutes:invitationMs);
    let rvc;
    try{rvc=conversionSettings();}catch{rvc=null;}
    return {duration,waitMs,topics:topicPolicy(prefs,duration),checked:new Map(),
      ...(relay?{sightTiming:sightPolicy(prefs),
        sightEdges:{camera:option('sightCameraEdge'),screen:option('sightScreenEdge')}}:{}),
      rvc:rvc?{...rvc}:rvc,
      captionModel:option('captionModel'),callTiming:option('callTiming'),
      modelStreaming:localAsr&&option('modelStreaming'),audioStreaming:option('audioStreaming'),
      ...(localAsr?{asrModel:option('asrModel'),senseLanguage:option('senseLanguage'),asrPauseMs:option('asrPauseMs')}:{}),
      defaultSound:relay&&prefs.callSound==='vc'?'native':option('callSound'),
      voices:{zh:prefs.ttsZh??defaults.ttsZh,ja:prefs.ttsJa??defaults.ttsJa}};
  }
  function supports(c,language){
    if(relay&&language==='vc')return false;
    // Warm-up polling should not read and hash a WAV every second. The
    // worker revalidates the chosen file whenever it is actually opened.
    if(!c.checked.has(language))c.checked.set(language,
      language==='vc'?converterAvailable(c.rvc):!!c.voices[language]&&available(language,c.voices[language]));
    return c.checked.get(language);
  }
  // Calls already connected own their running TTS worker. Only refresh an
  // unredeemed invitation in a language that lost its selected voice.
  function refreshInvitation(removed,retainedLanguage){
    const c=current;
    if(!c||!['opening','ready'].includes(c.phase))return;
    const prefs=callTuning();
    for(const language of ['zh','ja']){
      if(language===retainedLanguage||c.voices[language]!==removed)continue;
      c.voices[language]=language==='ja'?prefs.ttsJa:prefs.ttsZh;
      c.checked.delete(language);
      if(c.voiceLanguage!==language)continue;
      prepare(c,'native');
      if(supports(c,language))prepare(c,language);
    }
  }
  function conversionInfo(voice){
    // A preview needs no memory lookup. Only publish built-in voice labels.
    return {conversion:true,...(isStockVoice(voice)?{conversionVoice:voiceName(voice)}:{})};
  }
  function settings(c){
    try{
      const prefs=callDefaults();
      return {realtime:!localAsr&&(subscription||callMode(prefs.callMode)==='live'),autoCamera:c.desktop?c.video:cameraOn(cameraMode(prefs.cameraMode),c.video)};
    }catch{return {realtime:!localAsr,autoCamera:c.desktop&&c.video};}
  }
  function status(c,phase){
    if(c!==current)return;
    c.phase=phase;
    onStatus(phase,phase==='ready'?c.link:undefined,c.desktop?{desktop:true,video:c.video,...(c.wake?{wake:true}:{}),...(c.pet?{pet:true}:{}),
      ...(c.portUnavailable?{portUnavailable:true}:{})}:c.fixed?{fixed:true,
      ...(phase==='failed'&&c.phoneIssue?{phoneIssue:c.phoneIssue}:{})}:undefined,
      phase==='ready'?c.deadline:undefined);
  }
  function stop(reason='ended',discard=false){
    const c=current;
    if(!c)return false;
    c.discard=discard;
    status(c,reason);
    current=null;
    clearInterval(c.timer);
    c.token=c.control=c.link='';
    c.abort.abort();
    c.conversion?.close();
    c.voice?.close();c.box=null;
    residentSpeech?.call(false);
    c.socket?.close();
    c.listener?.close();
    c.listener=null;
    c.transport?.stop();
    if(c.page&&!c.page.destroyed)c.page.end('{}');
    if(c.server){
      c.server.close();
      c.server.closeAllConnections();
    }
    return true;
  }
  function expired(c){
    if(!active(c))return true;
    const t=now();
    if(t<c.start||t>=c.deadline||(c.lastBeat&&t-c.lastBeat>heartbeat)){
      stop(c.phase==='ready'?'expired':c.phase==='active'?'ended':'failed');
      return true;
    }
    return false;
  }
  function prepare(c,language){
    if(c.voiceLanguage===language&&(c.voice||c.warmFailed||language==='native'))return;
    // Keep just one local model on the GPU. A late result from a retired
    // worker must never unlock a call or disable the replacement voice.
    const previous=c.voice;
    c.voice=null;
    previous?.close();
    c.voiceLanguage=language;
    c.warm=c.warmFailed=c.graphReady=false;
    if(language==='native')return;
    try{
      const options={signal:c.abort.signal,accelerated:c.accelerated,language,voiceId:c.voices[language]};
      const worker=c.voice=residentSpeech?.borrow(options)??(language==='vc'?
        converter({signal:c.abort.signal,selection:c.rvc}):speech(options));
      worker.ready.then(audio=>{
        if(!active(c)||c.voice!==worker)return;
        c.warm=true;c.graphReady=audio?.accelerated===true;
      }).catch(error=>{if(active(c)&&c.voice===worker)c.warmFailed=speechIssue(error);});
    }catch(error){c.warmFailed=speechIssue(error);}
  }
  function warmListener(c){
    // Once a real page has selected a TTS voice, overlap CPU startup with
    // GPU warm-up. Never open a microphone or start a subscription turn here.
    if(!c.listener){
      if(!canRecognize(c.asrModel))throw Error('asr unavailable');
      const listener=c.listener=recognizer({signal:c.abort.signal,model:c.asrModel,senseLanguage:c.senseLanguage});
      listener.ready.catch(()=>{if(active(c)&&c.listener===listener)c.listenFailed=true;});
    }
    if(c.listenFailed||c.listener.closed)throw Error('asr unavailable');
    return c.listener;
  }
  function detachConverter(c){
    const relay=c.conversion;
    c.conversion=null;c.box=null;c.vcPub=null;
    if(relay){
      c.voice=null; // The relay owns and closes the converter.
      relay.close();
    }
    prepare(c,'native');
  }
  function attachConverter(c){
    const worker=c.voice;
    c.conversion=conversionSession({server:c.server,origin:c.origin,captions:c.subtitles,
      authorize:value=>active(c)&&equal(value,c.control),voice:worker,box:c.box,signal:c.abort.signal,
      onFailure:()=>{if(active(c)&&c.voice===worker)detachConverter(c)}});
  }
  // A native call can add RVC without redeeming another invitation, reading
  // memory again or reconnecting Live. Poll only while the GPU warms up.
  async function enableConverter(c,res,data){
    if(!equal(c.control,data.control)||c.hybrid)return end(res,403);
    if(!c.socket||!['connecting','active'].includes(c.phase))return end(res,409);
    if(!supports(c,'vc'))return end(res,503,{code:'voice'});
    if(typeof data.pub!=='string'||data.pub.length!==88)return end(res,400);
    if(c.vcPub&&data.pub!==c.vcPub)return end(res,409);
    if(data.cancel===true){
      if(c.vcPub)detachConverter(c);
      return end(res,200,{cancelled:true});
    }
    if(!c.vcPub){
      c.vcPub=data.pub;
      let box;
      try{box=await exchange(data.pub)}catch{
        if(c.vcPub===data.pub)c.vcPub=null;
        return end(res,400);
      }
      if(!active(c)||c.vcPub!==data.pub||!equal(c.control,data.control))return end(res,410);
      c.box=box;
      prepare(c,'vc');
    }
    if(c.warmFailed||c.voice?.closed){
      detachConverter(c);
      return end(res,503,{code:'voice'});
    }
    if(!c.warm||!c.box)return end(res,200,{ready:false});
    if(!c.conversion)attachConverter(c);
    return end(res,200,{ready:true,pub:c.box.publicKey,...conversionInfo(c.nativeVoice)});
  }
  function suggest(c,language){
    if(localAsr&&(!['ja','zh'].includes(language)||!supports(c,language))){
      language=supports(c,'zh')?'zh':'ja';
    }
    c.preferred=language;
    if(prewarm&&language&&language!=='native'&&supports(c,language))prepare(c,language);
  }
  async function serve(c,req,res){
    if(!active(c)||!c.origin||req.headers.host!==c.host||
       (c.origin.startsWith('https:')&&req.headers['x-forwarded-proto']!=='https'))return end(res,403);
    if(expired(c))return end(res,410);
    const path=req.url.split('?',1)[0];
    if(req.method==='GET'||req.method==='HEAD'){
      if(path===c.probe&&c.phase==='opening')return end(res,200,c.proof,'text/plain');
      const page=path===(c.landing??'/');
      const file=page?c.files.get('/'):path==='/'?null:c.files.get(path);
      if(!file)return end(res,404);
      return end(res,200,file.bytes,file.type,page?c.origin:undefined,page&&c.desktop,c.files.has('/cubism-core.js'));
    }
    const subControl=relay&&(path==='/api/view'||path==='/api/frame'||
      (localAsr?path==='/api/listen':path==='/api/topic'));
    const watchingReactions=path==='/api/reactions'&&!!c.faces;
    if(req.method!=='POST'||req.headers.origin!==c.origin||!subControl&&!watchingReactions&&!['/api/check','/api/watch','/api/art','/api/avatar','/api/session','/api/ping','/api/end','/api/cancel','/api/warm','/api/conversion','/api/next','/api/action','/api/frame'].includes(path))
      return end(res,403);
    if(subControl?(!c.socket||!c.control||!c.box):
      ['/api/frame','/api/action','/api/next'].includes(path)&&(!c.hybrid||!c.socket||!c.control))return end(res,403);
    const data=await read(req,path==='/api/session'?64000:path==='/api/frame'?(relay?sightPacketChars+1024:221500):
      path==='/api/listen'?4*Math.ceil((maxPcm+16)/3)+600:750);
    if(!data||expired(c))return end(res,400);
    if(subControl){
      if(!active(c)||!equal(c.control,data.control)||!['connecting','active'].includes(c.phase))return end(res,403);
      if(path==='/api/view'&&data.screen===true&&!c.desktop)return end(res,403);
      if(path==='/api/listen'){
        const accepted=await c.socket.hear(data,c.box);
        return end(res,c.socket.closed?503:200,{accepted,...(c.socket.closed?{code:'asr'}:{})});
      }
      const accepted=path==='/api/view'?(localAsr?c.hybrid.control({...data,action:'camera'}):c.socket.sight.setView(data)):path==='/api/frame'?
        await c.socket.sight.frame(data,c.box):await c.socket.topic(data).catch(()=>false);
      return end(res,200,{accepted:accepted===true});
    }
    if(path==='/api/conversion')return enableConverter(c,res,data);
    if(watchingReactions||['/api/frame','/api/action','/api/next'].includes(path)){
      const feed=watchingReactions?c.faces:c.hybrid;
      if(!equal(c.control,data.control)||!feed||!c.box||!c.socket)return end(res,403);
      if(path==='/api/action'){
        if(data.action==='camera'&&(localAsr||data.screen===true&&!c.desktop))return end(res,403);
        return end(res,200,{accepted:c.hybrid.control(data)});
      }
      if(path==='/api/frame')return end(res,200,{accepted:await c.hybrid.image(data,c.box)});
      if(!Number.isSafeInteger(data.after)||data.after<0)return end(res,400);
      const cancel=new AbortController();
      const disconnect=()=>cancel.abort();
      res.once('close',disconnect);
      const snap=await feed.poll(data.after,cancel.signal);
      res.off('close',disconnect);
      if(!active(c)||!snap||res.destroyed)return end(res,200,{});
      const value=!watchingReactions&&snap.value.type==='speak'&&isBreeze(c.voice?.model)
        ?{...snap.value,breeze:true}:snap.value;
      const packet=await c.box.seal(value,(watchingReactions?'reaction:':'reply:')+snap.seq);
      // A PCM prefix survives appends to its own clip, never an interruption or replacement.
      if(!active(c)||res.destroyed||!(snap.current?snap.current():snap.seq===feed.version))return end(res,200,{});
      return end(res,200,{seq:snap.seq,packet});
    }
    if(path==='/api/end'||path==='/api/ping'){
      if(!equal(c.control,data.control))return end(res,403);
      if(path==='/api/end'){
        end(res,200);
        c.control='';
        return setTimeout(()=>{if(active(c))stop();},120).unref();
      }
      if(!c.socket||!['connecting','active'].includes(c.phase))return end(res,409);
      c.lastBeat=now();
      if(c.phase!=='active'){status(c,'active');c.hybrid?.start();}
      return end(res,200,{remaining:Math.max(0,c.deadline-now())});
    }
    if(!equal(c.token,data.token)||c.phase!=='ready')return end(res,410);
    if(path==='/api/watch'){
      // A local tab may close without an unload beacon. Keep this response
      // open through the call. Whitespace keeps the socket live and the final
      // JSON is completed by stop(), without ever extending either deadline.
      if(!c.desktop||c.page)return end(res,409);
      c.page=res;
      res.writeHead(200,{...headers,'Content-Type':json});
      res.write(' ');
      const pulse=setInterval(()=>{if(!res.destroyed)res.write(' ');},15000);
      pulse.unref();
      res.once('close',()=>{
        clearInterval(pulse);
        if(active(c))stop();
      });
      return;
    }
    if(path==='/api/cancel'){
      c.token=c.link='';
      end(res,200);
      return setTimeout(()=>{if(active(c))stop();},120).unref();
    }
    // Only the panel can request this. A link option, reload, late browser
    // launch or repeated check must never turn an ordinary page into a dial.
    if(path==='/api/check'){
      const wake=c.wake&&now()<c.wakeUntil;
      c.wakeUntil=0;
      return end(res,200,{...(companionName?{companionName}:{}),remaining:c.deadline-now(),duration:c.duration,topics:c.topics,video:c.video,...(c.desktop?{desktop:true}:{}),
        ...(chinese?{chineseScript:chinese.options}:{}),
        ...(wake?{wake:true}:{}),...(c.callTiming?{callTiming:true}:{}),
        ...(subscription?{subscription:true}:{}),...(relay?{sightTiming:c.sightTiming,sightEdges:c.sightEdges}:{}),
        ...(localAsr?{localAsr:true,localService:subscription?'subscription':localService,
          asrReady:canRecognize(c.asrModel),asrPauseMs:c.asrPauseMs}:{}),
        ...(c.avatar?{avatar:{decisions:!relay&&c.avatar.decisions===true,...(canReact(c.avatar)?{replyCues:true}:{}),...(c.avatar.settings?{
          kind:c.avatar.kind??'langcore',custom:c.avatar.custom===true,...(c.avatar.id==='whale'?{id:'whale'}:{}),
          settings:renderProfile(c.avatar.settings),specials:enabledSpecials(c.avatar.settings)}: {})}}:{}),
        autoRecord:c.wake||c.pet?'off':suggestedRecording(),autoCamera:settings(c).autoCamera,
        hybrid:supports(c,'ja'),chinese:supports(c,'zh'),...(supports(c,'vc')?conversionInfo(previewVoice()):{}),
        preferred:c.preferred,revision:c.warmRevision});
    }
    if(path==='/api/warm'){
      const {language='ja',revision=0}=data;
      if(localAsr&&!['ja','zh'].includes(language))return end(res,400);
      if(!['ja','zh','vc','native'].includes(language)||!Number.isSafeInteger(revision)||revision<0||revision>1000000)
        return end(res,400);
      if(revision<c.warmRevision||(revision>0&&revision===c.warmRevision&&language!==c.voiceLanguage))
        return end(res,409,{code:'stale'});
      if(language!=='native'&&!supports(c,language))return end(res,503,{code:'voice'});
      if(localAsr){
        try{warmListener(c);}catch{return end(res,503,{code:'asr'});}
      }
      c.warmRevision=revision;
      prepare(c,language);
      if(language==='native')return end(res,200,{ready:true});
      // A resident speaker's ready promise is already fulfilled. Report it
      // on the first request instead of making the browser wait another poll.
      await Promise.resolve();
      return end(res,200,{ready:!!c.warm,failed:!!(c.voice?.closed||c.warmFailed),
        ...(c.warmFailed==='voice-timeout'?{code:c.warmFailed}:{}),
        requestedAcceleration:c.accelerated,accelerated:!!c.graphReady});
    }
    if(path==='/api/art')return end(res,c.art?200:204,c.art||'','image/jpeg');
    if(path==='/api/avatar')return c.avatar?end(res,200,c.avatar.model,'application/octet-stream'):end(res,404);
    // The desktop profile, never the browser, chooses the audio transport.
    if(!valid(data.control)||equal(data.token,data.control))return end(res,400);
    if(localAsr){
      if(data.localAsr!==true||data.sdp!==undefined||data.conversion||!['zh','ja'].includes(data.mode))return end(res,400);
      if(!canRecognize(c.asrModel))return end(res,503,{code:'asr'});
    }else if(data.localAsr||!validOffer(data.sdp))return end(res,400);

    const converted=data.mode==='native'&&data.conversion===true;
    if(relay&&(converted||/^m=video /m.test(data.sdp)||typeof data.pub!=='string'||data.pub.length!==88))return end(res,400);
    const language=converted?'vc':localLanguages.get(data.mode);
    if(!language&&data.mode!==undefined&&data.mode!=='native')return end(res,400);
    const {realtime:direct,autoCamera}=settings(c);
    if(language&&(!c.warm||c.voiceLanguage!==language||!c.voice||c.voice.closed||typeof data.pub!=='string'||data.pub.length!==88))
      return end(res,409,{code:c.voiceLanguage===language&&c.warmFailed||'voice'});
    if(!language)prepare(c,'native');
    // Redeem before any await. Two tabs / retries must never create two calls.
    c.token=c.link='';
    c.control=data.control;
    c.deadline=now()+40000;
    status(c,'connecting');
    const remember=data.remember===true;
    // Local animation works even without the optional metered triggers.
    const avatarMode=c.avatar&&['full','reduced'].includes(data.avatarMode)?data.avatarMode:null;
    const customAvatar=!!avatarMode&&c.avatar?.custom===true;
    const reactions=!relay&&c.avatar?.decisions===true&&data.reactions===true;
    const specials=avatarMode==='full'&&reactions?enabledSpecials(c.avatar.settings):[];
    const cueRules=reactions?activeRules(c.avatar.settings,avatarMode):undefined;
    const choices=canReact(c.avatar)&&data.replyCues===true?createAuxReactions(c.avatar.settings,avatarMode):undefined;
    if(choices)c.faces=reactionFeed({choices,judge,signal:c.abort.signal,now});
    c.avatar=null;
    try{
      const context=await readContext();
      if(!active(c)||!context||res.destroyed)throw new Error('cancelled');
      c.nativeVoice=context.nativeVoice;
      // The accepted invitation owns its translator, even when RVC is enabled
      // later. A browser or a preference change cannot replace it mid-call.
      const translateCaption=translate&&((text,opts)=>translate(text,{...opts,captionModel:c.captionModel}));
      // Keep the transcript on the call, not the replaceable RVC worker.
      // Native-only playback has no subtitle receiver and makes no requests.
      if(converted||(!language&&supports(c,'vc')))
        c.subtitles=liveSubtitles({signal:c.abort.signal,translate:translateCaption,duration:c.duration});
      if(language||subscription){
        c.box=await exchange(data.pub);
        if(!active(c)||res.destroyed)throw new Error('cancelled');
      }
      const sight=localAsr?subscriptionSight({append:async()=>{},describe,signal:c.abort.signal,now,sightTiming:c.sightTiming}):null;
      const subscriptionPhone=localAsr&&subscription?createPhoneSession(c.abort.signal):null;
      if(language){
        // The invitation owns both settings. The client only reports its
        // playback capability. Legacy clients supported PCM in Chinese only.
        const canPlayPcm=data.pcmPlayback===true||
          (data.pcmPlayback===undefined&&language==='zh'&&data.breezeStreaming===true);
        const streaming=c.audioStreaming&&canPlayPcm&&!converted&&typeof c.voice.stream==='function';
        if(converted){
          c.vcPub=data.pub;
          attachConverter(c);
        }else c.hybrid=direct?liveConversation({language,streaming,voice:c.voice,signal:c.abort.signal,translate:translateCaption,remember,reactions,faces:c.faces,duration:c.duration}):
          makeConversation({language,streaming,voice:c.voice,signal:c.abort.signal,remember,
            delegate:subscriptionPhone?args=>delegate({...args,subscriptionPhone}):delegate,
            ...(localAsr?{sight,modelStreaming:c.modelStreaming,settleMs:40,faces:c.faces,fullContext:true,resetThread:subscriptionPhone?.reset}:{}),
            duration:c.duration,topics:c.topics,topicContext:context});
      }
      const onClosed=({graceful,turns})=>{
        if(active(c))stop(graceful?'ended':'failed');
        if(!c.discard&&c.lastBeat&&remember&&graceful&&turns?.length)onCommit(turns,context);
      };
      if(localAsr){
        try{
          const engine=warmListener(c);
          await engine.ready;
          if(!active(c))return;
          if(engine.closed)throw Error('asr unavailable');
          c.socket=localSession({recognizer:engine,hybrid:c.hybrid,sight,remember,signal:c.abort.signal,onClosed,now,
            timing:data.callTiming===true});
          c.listener=null; // session owns cleanup after pickup
        }catch{throw Object.assign(Error('asr unavailable'),{localAsr:true});}
      }else c.socket=await provider({key:subscription?undefined:key,sdp:data.sdp,context,remember,signal:c.abort.signal,delegate,hybrid:c.hybrid,
        ...(subscription?{sightTiming:c.sightTiming,describe,faces:c.faces}:{}),
        topicQuietMs:c.topics.quietMs,topicIdeas:c.topics.ideas,avatarMode,customAvatar,reactions,specials,cueRules,
        getConversion:()=>c.conversion,nativeSubtitles:c.subtitles,onClosed});
      if(!active(c)||res.destroyed){
        c.socket.close();
        if(active(c))stop('ended');
        return;
      }
      c.lastBeat=now();
      c.deadline=c.lastBeat+c.duration;
      // A stale invitation can only lose automatic recording. Never silently
      // enable it or change audio to video after the caller saw the choice.
      const requested=recordingMode(data.autoRecord);
      const confirmed=!c.wake&&!c.pet&&requested!=='off'&&suggestedRecording()===requested;
      // A changed setting may cancel an automatic start, never upgrade a voice answer.
      const camera=data.autoCamera===true&&autoCamera&&(relay||/^m=video /m.test(data.sdp))&&settings(c).autoCamera;
      // If RVC failed during Live setup, the answer still carries the
      // negotiated WebRTC track. Let the browser keep this native call.
      end(res,201,{...(localAsr?{localAsr:true}:{sdp:c.socket.sdp}),remaining:c.duration,...((language||subscription)&&c.box?{pub:c.box.publicKey,realtime:converted||direct}:{}),
        ...(c.socket.localGain?{localGain:c.socket.localGain}:{}),
        ...(reactions?{reactions:c.socket.reactions===true}:{}),
        ...(choices?{replyCues:choices.ids}:{}),
        ...(reactions&&c.socket.reactions&&c.socket.cueIds?{cueIds:c.socket.cueIds}:{}),
        ...(converted&&c.conversion?conversionInfo(context.nativeVoice):{}),
        ...(camera?{autoCamera:true}:{}),
        ...(confirmed?{autoRecord:requested}:{})});
    }catch(e){
      if(!active(c))return;
      const network=networkFailure(e);
      const detail=subscription&&['login','missing','unsupported','quota','timeout','connection','context'].includes(e?.subscription)?'subscription-'+e.subscription:'';
      const issue=network&&subscription?'subscription-'+network:network;
      end(res,502,{code:e?.localAsr?'asr':detail||issue||([401,403].includes(e?.http)?'access':e?.http===429?'quota':'service')});
      setTimeout(()=>{if(active(c))stop('failed');},350).unref();
    }
  }
  async function invite({accelerated=true,video=false,preferred,desktop=false,wake=false,pet=false}={}){
    if(preferred!==undefined&&!localLanguages.has(preferred))throw new Error('unknown mode');
    const language=localLanguages.get(preferred);
    if(current&&!expired(current)){
      // A local launch is private to the panel. Never reuse it as a QQ invitation
      // (or silently replace a phone invitation with a desktop call).
      if(current.desktop||desktop)throw new Error('busy');
      if(current.phase==='ready'){
        if(current.accelerated!==accelerated)throw new Error('differentMode');
        // A new suggestion never grants mic/camera access or redeems a link.
        current.video=video===true;
        if(language&&language!==current.preferred){
          current.warmRevision++;
          suggest(current,language);
        }
        return current.link;
      }
      throw new Error('busy');
    }
    const start=now();
    if(!desktop){
      if(start>=lastAttempt&&start-lastAttempt<5000)throw new Error('cooldown');
      lastAttempt=start;
    }
    const c=current={start,...snapshot(),warmRevision:0,desktop:desktop===true,accelerated:accelerated===true,video:video===true,
      wake:wake===true&&desktop===true&&video===false,pet:pet===true&&desktop===true&&video===false,
      deadline:start+148000,abort:new AbortController(),files:new Map(),
      proof:secret(),probe:'/check/'+secret()};
    // A fixed hostname is bound to one specific loopback port. Snapshot it
    // once and never downgrade an invalid configuration to a public quick URL.
    let fixed=null;
    if(!c.desktop){
      try{
        const route=phoneRoute();
        if(route!==null){
          if(!validFixedRoute(route))throw Error('invalid');
          fixed={...route};c.fixed=true;
          // A fragment-only change can leave an expired call in the same tab.
          // Refresh the document with a non-secret path, keeping the actual
          // single-use ticket in the fragment, out of HTTP requests and logs.
          c.landing='/call/'+randomBytes(8).toString('hex')+'/';
        }
      }catch(e){
        c.fixed=true;c.phoneIssue=e.code==='testing'?'testing':'settings';
        stop('failed');throw Error('phoneSettings');
      }
    }
    residentSpeech?.call(true);
    status(c,'opening');
    c.timer=setInterval(()=>expired(c),1000);
    c.timer.unref();
    try{
      for(const [path,[name,type]] of files)c.files.set(path,{type,bytes:readFileSync(new URL('../../web/call/'+name,import.meta.url))});
      c.files.set('/opencc.js',{type:'text/javascript; charset=utf-8',bytes:chinese?.browser??Buffer.alloc(0)});
      c.art=artwork();
      c.avatar=avatar();
      if(c.avatar?.code)c.files.set('/dragon-runtime.js',{type:'text/javascript; charset=utf-8',bytes:c.avatar.code});
      if(c.avatar?.core&&c.avatar.framework){
        c.files.set('/cubism-core.js',{type:'text/javascript; charset=utf-8',bytes:c.avatar.core});
        c.files.set('/cubism-framework.js',{type:'text/javascript; charset=utf-8',bytes:c.avatar.framework});
      }
      const server=c.server=http.createServer({maxHeaderSize:8192,headersTimeout:8500,requestTimeout:12000,
        keepAliveTimeout:3500},(req,res)=>{serve(c,req,res).catch(()=>end(res,400));});
      server.maxConnections=32;
      server.setTimeout(30000,s=>s.destroy());
      server.listen(c.desktop?desktopPort:fixed?.port??0,'127.0.0.1');
      await once(server,'listening');
      server.on('error',()=>{if(active(c))stop('failed');});
      const signal=c.abort.signal;
      if(signal.aborted){server.close();throw new Error('cancelled');}
      // Only the bound QQ owner or the local panel can request an invitation.
      // Overlap GPU startup with opening the page or tunnel. A mere GET never
      // starts an API session or extends the original invitation deadline.
      suggest(c,language??c.defaultSound);
      const port=server.address().port;
      if(c.desktop){
        c.origin='http://127.0.0.1:'+port;
      }else{
        c.transport=await expose({port,signal,duration:c.duration,inviteLifetime:c.waitMs,...(fixed?{fixed}:{}),onExit:()=>{
          if(active(c)){if(c.fixed)c.phoneIssue='connector';stop('failed');}
        }});
        if(!active(c)){c.transport.stop();throw new Error('cancelled');}
        if(fixed&&c.transport.origin!==fixed.origin)throw Error('origin');
        c.origin=c.transport.origin;
      }
      c.host=new URL(c.origin).host;
      if(!c.desktop)await verify(c.origin,c.probe,c.proof,signal);
      if(expired(c))throw new Error('cancelled');
      c.deadline=now()+c.waitMs;
      if(c.wake)c.wakeUntil=now()+20000;
      c.token=secret();
      c.link=c.origin+(c.landing??'/')+'#'+c.token;
      status(c,'ready');
      return c.link;
    }catch(e){
      if(active(c)){
        // Never open the browser on someone else's listener or silently
        // switch the caller to a different browser origin.
        c.portUnavailable=c.desktop&&!c.origin&&['EADDRINUSE','EACCES'].includes(e.code);
        if(c.fixed)c.phoneIssue=['EADDRINUSE','EACCES'].includes(e.code)?'occupied':c.origin?'route':'connector';
        stop('failed');
      }
      // The connector exit handler and the setup timer may already have stopped this call.
      if(c.phase!=='failed')throw new Error('cancelled');
      throw new Error(c.portUnavailable?'desktopPort':c.desktop?'desktop':c.fixed?'fixedTunnel':'tunnel');
    }
  }
  return {invite,stop,refreshInvitation,
    // The QQ delivery can follow this invitation's lifetime without holding
    // a second copy of the one-time link in its own cache.
    get inviteSignal(){return current?.abort.signal;},
    get inviteRemaining(){return current?.phase==='ready'?Math.max(0,current.deadline-now()):0;},
    get phase(){return current?.phase||'idle';},get busy(){return !!current;},get desktop(){return current?.desktop===true;}};
}
