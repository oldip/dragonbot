import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {once} from 'node:events';
import {runInNewContext} from 'node:vm';
import http from 'node:http';
import {createCalls,hasCallLink,invitationMs} from '../../src/calls/live.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {initial} from '../../src/memory/memory.mjs';

const key=()=>randomBytes(24).toString('hex');
const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 F1:02\r\na=ice-ufrag:ef65\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\na=rtpmap:96 H264/90000\r\n';
function setup(t,extra={}){
  const log={tunnel:0,verify:0,provider:0,closed:0,status:[]};
  let time=17000000;
  const calls=createCalls({
    key:'secret-for-test-only',desktopPort:0,now:()=>time,readContext:async()=>({private:'never-in-html'}),available:()=>false,
    expose:async()=>{log.tunnel++;throw Error('tunnel forbidden');},
    verify:async()=>{log.verify++;throw Error('origin probe forbidden');},
    provider:async opts=>{
      log.provider++;return {sdp:'mock answer',close(){log.closed++;opts.onClosed({graceful:true,turns:[]});}};
    },
    onStatus:(phase,url,local)=>log.status.push({phase,url,local}),...extra
  });
  t.after(()=>calls.stop());
  return {calls,log,advance:n=>time+=n};
}
function client(url){
  const {origin,hash,hostname,port}=new URL(url);
  const token=hash.slice(1);
  const post=(p,payload={},from=origin)=>fetch(origin+'/api/'+p,{method:'POST',headers:{origin:from,'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const check=()=>post('check',{token});
  return {origin,hostname,port,token,post,check};
}

test('fullscreen is opt-in for desktop calls and hangup only exits the session the call opened',async()=>{
  const code=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
  const block=code.slice(code.indexOf('let callFullscreen='),code.indexOf('function setMode('));
  const button={setAttribute(k,v){this[k]=v;}};
  let phase='ready',exits=0,notice='';
  const document={
    fullscreenEnabled:true,fullscreenElement:null,
    documentElement:{async requestFullscreen(){document.fullscreenElement=this;}},
    async exitFullscreen(){exits++;this.fullscreenElement=null;},
    addEventListener(name,fn){this[name]=fn;}
  };
  const view={document,desktop:false,$:()=>button,show:(_,on)=>button.hidden=!on,
    mode:()=>phase,statusLine:text=>notice=text};
  const {sync,leave}=runInNewContext(block+'\n({sync:syncFullscreen,leave:leaveFullscreen})',view);
  sync();assert(button.hidden);
  phase='active';sync();assert(button.hidden);
  view.desktop=true;document.fullscreenEnabled=false;sync();assert(button.hidden);
  document.fullscreenEnabled=true;sync();assert(!button.hidden);
  assert.equal(document.fullscreenElement,null);
  await button.onclick();assert.equal(button['aria-pressed'],'true');
  document.fullscreenElement=null;document.fullscreenchange(); // User pressed Escape.
  assert.equal(button['aria-label'],'进入全屏');
  document.fullscreenElement=document.documentElement;document.fullscreenchange();
  leave();assert.equal(exits,0);
  document.fullscreenElement=null;document.fullscreenchange();
  await button.onclick();leave();assert.equal(exits,1);
  document.documentElement.requestFullscreen=async()=>{throw Error('unsupported');};
  await button.onclick();assert.match(notice,/F11/);
  phase='ended';sync();assert(button.hidden);
});

for(const desktop of [false,true])test((desktop?'desktop':'phone')+' visibility leaves a connected call and its topics running',()=>{
  const code=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
  const ready=code.slice(code.indexOf('const livePicture='),code.indexOf('function liveDirection('));
  const lifecycle=code.slice(code.indexOf("window.addEventListener('pagehide'"),code.indexOf('function desktopLayout('));
  const window={addEventListener(k,v){this[k]=v;}};
  const document={visibilityState:'visible',addEventListener:window.addEventListener};
  let closed=0,stopped=0,resumed=0,played=0;
  const changes=[],mic={readyState:'live',enabled:true};
  const preview={readyState:2,async play(){played++;}};
  const view={window,document,desktop,localAsr:false,redeemed:true,mode:()=>'active',finish:()=>closed++,tick(){},screenOn(){},
    $:()=>preview,muted:false,camBusy:'',sharing:true,camTrack:{readyState:'live',enabled:true,muted:false},
    stopCamera:()=>stopped++,joinWithVideo:true,pendingRecording:'video',
    ctx:{state:'running',async resume(){resumed++;}},localStream:{getAudioTracks:()=>[mic]},
    recorder:{hidden:()=>changes.push('hide'),visible:()=>changes.push('show')},
    events:{readyState:'open'},pc:{connectionState:'connected'},beat:Date.now(),deadline:Date.now()+60000};
  const canChat=runInNewContext(ready+lifecycle+'\ncanChat',view);
  assert.ok(canChat());
  document.visibilityState='hidden';document.visibilitychange();
  assert.equal(closed,0);assert.equal(stopped,0);assert.ok(canChat());
  assert.equal(view.joinWithVideo,false);assert.equal(view.pendingRecording,'off');
  preview.readyState=0;assert.ok(canChat());
  view.camTrack.muted=true;assert.ok(canChat(),'a paused camera can fall back to voice-only topics');
  view.sharing=false;assert.ok(canChat(),'voice-only topics stay available');
  view.muted=true;assert.ok(!canChat());
  view.muted=false;mic.muted=true;assert.ok(!canChat());
  mic.muted=false;view.ctx.state='interrupted';assert.ok(!canChat());
  view.ctx.state='running';view.camTrack.muted=false;view.sharing=true;
  document.visibilityState='visible';document.visibilitychange();
  assert.equal(resumed,1);assert.equal(played,1);assert.deepEqual(changes,['hide','show']);
  preview.readyState=2;assert.ok(canChat());
  document.visibilityState='hidden';
  view.camBusy='screen';document.visibilitychange();assert.equal(stopped,0);
  view.camBusy='camera';document.visibilitychange();assert.equal(stopped,1);
  assert.equal(closed,0);
  window.pagehide();assert.equal(closed,1,'leaving the page ends the call');
});

test('the call page distinguishes reply, translation, synthesis and session failures without private details',()=>{
  const code=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
  const handlers=code.slice(code.indexOf('function handleLocal('),code.indexOf('async function pollLocal('))+
    code.slice(code.indexOf('function sessionFailure('),code.indexOf('function desktopError('));
  let status,stops=0;
  const view={actor:null,converted:false,localAsr:false,breeze:null,wholeBreeze:null,
    stopReply(){stops++;view.breeze=view.wholeBreeze=null;},
    voiceStatus:s=>{status=s;},finish:(...s)=>{status=s.join(' ');}};
  runInNewContext(handlers,view);
  for(const [kind,pattern] of [
    ['api-timeout',/API.*回复超时/],['api-connection',/API 连接失败.*网络代理/],
    ['subscription-timeout',/订阅回复超时.*网络代理/],['subscription-connection',/订阅连接失败.*网络代理/],
    ['translation',/翻译失败.*通话设置 → 翻译模型/],['translation-timeout',/翻译超时.*网络.*通话设置 → 翻译模型/],
    ['voice',/配音合成失败/],['voice-timeout',/配音合成超时/]
  ]){
    view.handleLocal({type:'error',kind,message:'private'});
    assert.match(status,pattern);
    assert.doesNotMatch(status,/private/);
    if(!kind.startsWith('voice'))assert.doesNotMatch(status,/配音/);
  }
  assert.equal(stops,0);
  for(const active of ['breeze','wholeBreeze']){
    view[active]={};
    const before=stops;
    view.handleLocal({type:'error',kind:'voice-timeout',message:'private'});
    assert.equal(stops,before+1);
    assert.match(status,/配音合成超时/);
    assert.doesNotMatch(status,/private/);
  }
  for(const [reason,pattern] of [
    ['connection',/API 通话连接失败.*网络代理/],['subscription-timeout',/订阅通话连接超时.*网络代理/],
    ['voice-timeout',/配音预热超时/],['asr',/识别启动失败/],['page-connection',/无法连接电脑/]
  ]){
    view.sessionFailure({reason,message:'private'});
    assert.match(status,pattern);
    assert.doesNotMatch(status,/private/);
  }
});

test('a lost warm-up request is not a voice failure, and a recovered request reports the actual result',async()=>{
  const code=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
  const warm=code.slice(code.indexOf('async function prepare('),code.indexOf('function note('));
  for(const recover of [true,false]){
    let calls=0,notice='',voice='';
    const view={token:'fixture',localAsr:true,warmRevision:1,mode:()=>'ready',setTimeout:fn=>fn(),
      async post(){
        if(++calls===1||!recover)throw Error('private network details');
        return {failed:true,code:'voice-timeout'};
      },
      finish:s=>{notice=s;},unavailable:lang=>{voice=lang;}};
    assert.equal(await runInNewContext(warm+"\nprepare('zh',1,false)",view),false);
    if(recover){
      assert.equal(notice,'');assert.equal(voice,'zh');assert.ok(view.warmTimedOut);
    }else{
      assert.equal(voice,'');assert.match(notice,/连接中断/);assert.doesNotMatch(notice,/配音|private/);
    }
  }
});

test('voice wake in the call client uses microphone only and respects denial and hidden pages',async t=>{
  const code=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
  const clientFunctions=code.slice(code.indexOf('async function ice('),code.indexOf("$('start').onclick="))
    +code.slice(code.indexOf('function showRecordingChoice('),code.indexOf('function language('))
    +code.slice(code.indexOf('async function init()'),code.lastIndexOf('void init();'));
  for(const scenario of ['manual','hidden','denied','allowed']){
    const {calls,log}=setup(t,{recordingDefault:()=>'video'});
    const page=client(await calls.invite({desktop:true,wake:scenario!=='manual'}));
    const controls=new Map(),$=name=>{
      if(!controls.has(name))controls.set(name,{setAttribute(){},hidden:false});
      return controls.get(name);
    };
    let phase='',status='',failure='',answer,request;
    const devices=[],finished=Promise.withResolvers();
    const mediaDevices={async getUserMedia(options){
      devices.push(options);
      if(scenario==='denied')throw Object.assign(Error('denied'),{name:'NotAllowedError'});
      return {getAudioTracks:()=>[{}]};
    }};
    class LocalPeer{
      iceGatheringState='complete';
      addTrack(){}
      addTransceiver(){}
      createDataChannel(){return {};}
      async createOffer(){return {sdp:offer};}
      async setLocalDescription(desc){this.localDescription=desc;}
      async setRemoteDescription(desc){answer=desc;finished.resolve();}
    }
    const ctx={$,
      location:{hostname:'127.0.0.1'},document:{visibilityState:scenario==='hidden'?'hidden':'visible',body:{dataset:{}}},
      token:page.token,navigator:{mediaDevices},window:{RTCPeerConnection:LocalPeer},RTCPeerConnection:LocalPeer,
      labelCompanion(){},topics:{configure(){}},desktop:false,desktopLayout(){ctx.desktop=true;},
      show(id,on){$(id).hidden=!on;},say(){},mode:()=>phase,statusLine:msg=>{status=msg;},
      setMode(m,msg){phase=m;status=msg;if(m==='ready'&&devices.length)finished.resolve();},
      finish(msg){failure=msg;finished.resolve();},release(){},tick(){},setInterval(){},setTimeout(){},clearTimeout(){},
      serial:0,ctx:null,recorder:null,actor:null,hybrid:false,converted:false,redeemed:false,choices:[['chooseNative','native']],
      language(next){ctx.selection=next;},onEvent(){},remote(){},newControl:key,removeHash(){},
      async post(path,body){
        if(path==='art')return null;
        if(path==='session')request=body;
        const data=await page.post(path,body);
        assert.ok(data.ok);return data.json();
      }};
    await runInNewContext(clientFunctions+'\ninit()',ctx);
    if(scenario==='allowed'||scenario==='denied')await Promise.race([finished.promise,wait(1200,undefined,{ref:false})]);
    assert.equal(failure,'',scenario);
    assert.equal(devices.length,['manual','hidden'].includes(scenario)?0:1,scenario);
    for(const item of devices){assert.equal(item.video,false);assert.ok(item.audio);}
    assert.equal(log.provider,scenario==='allowed'?1:0,scenario);
    if(scenario==='denied'){assert.equal(phase,'ready');assert.match(status,/允许使用麦克风/);}
    if(scenario==='allowed'){
      assert.equal(answer?.sdp,'mock answer');
      assert.ok(!request.autoCamera&&!request.autoRecord);
    }
    calls.stop();
  }
});

test('the pet picker keeps the click gesture and restores its window before using the stream or handling cancellation',async()=>{
  const code=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
  const handler=code.slice(code.indexOf('async function openVideo('),code.indexOf("$('camera').onclick="));
  for(const scenario of ['selected','cancelled','denied','web']){
    const events=[],picker=Promise.withResolvers();
    const pet=scenario!=='web',track={readyState:'live'};
    const view={
      window:pet?{AstraPet:{picker:open=>events.push(open?'open':'closed')}}:{},
      document:{visibilityState:'visible'},mode:()=>'active',desktop:true,localAsr:false,subscription:false,
      lens:'user',camRequest:0,camBusy:'',sharing:false,videoSource:'',note(){},retire(){},
      cameraSlot:{currentDirection:'sendonly',sender:{replaceTrack(){events.push('replace');view.camRequest++;}}},
      navigator:{mediaDevices:{getDisplayMedia(){
        events.push('pick');
        if(scenario==='denied')throw Object.assign(Error(),{name:'NotAllowedError'});
        return picker.promise;
      }}}
    };
    const pending=runInNewContext(handler+"\nopenVideo('screen')",view);
    if(scenario!=='denied'){
      assert.deepEqual(events,pet?['open','pick']:['pick']);
      if(scenario==='cancelled')picker.reject(Object.assign(Error(),{name:'AbortError'}));
      else picker.resolve({getVideoTracks:()=>[track],getTracks:()=>[track]});
    }
    await pending;
    if(scenario==='cancelled'||scenario==='denied'){
      assert.deepEqual(events,['open','pick','closed']);
      assert.match(view.camProblem,/未共享屏幕/);
      assert.equal(view.camBusy,'');
    }else assert.deepEqual(events,pet?['open','pick','closed','replace']:['pick','replace']);
  }
});

test('a manual pet call waits for pickup, honors memory and keeps camera and recording off',async t=>{
  const turns=[{user:'再陪我看一集？',assistant:'好，就一集。'}];
  const stored=[],choices=[];
  const {calls,log}=setup(t,{recordingDefault:()=>'video',callDefaults:()=>({cameraMode:'on'}),
    provider:async opts=>{
      choices.push(opts.remember);
      return {sdp:'mock answer',close(){opts.onClosed({graceful:true,turns});}};
    },onCommit:history=>stored.push(history)});
  for(const remember of [false,true]){
    const {origin,token,check,post}=client(await calls.invite({desktop:true,pet:true}));
    assert.deepEqual(log.status.at(-1).local,{desktop:true,video:false,pet:true});
    const prefs=await (await check()).json();
    assert.equal(prefs.wake,undefined);
    assert.equal(prefs.autoCamera,false);
    assert.equal(prefs.autoRecord,'off');
    assert.equal(choices.length,Number(remember));
    for(const path of ['/pet.js','/pet.css']){
      const asset=await fetch(origin+path);
      assert.equal(asset.status,200);
      assert.ok(!(await asset.text()).includes(token));
    }
    const control=key();
    const session=await post('session',{mode:'native',sdp:offer,control,token,remember,autoCamera:true,autoRecord:'video'});
    assert.equal(session.status,201);
    const answer=await session.json();
    assert.ok(!answer.autoCamera&&!answer.autoRecord);
    assert.equal((await post('ping',{control})).status,200);
    calls.stop();
    assert.equal(stored.length,Number(remember));
  }
  assert.deepEqual(choices,[false,true]);
  assert.deepEqual(stored,[turns]);
  assert.equal(log.tunnel+log.verify,0);
  assert(log.status.every(event=>event.local.pet));
});

test('only a fresh panel voice wake can auto-answer, once and without auto recording',async t=>{
  const {calls,advance,log}=setup(t,{recordingDefault:()=>'video',callDefaults:()=>({cameraMode:'on'})});
  const wake=client(await calls.invite({desktop:true,wake:true}));
  assert.deepEqual(log.status.at(-1).local,{desktop:true,video:false,wake:true});
  assert.equal((await wake.post('check',{token:key()})).status,410);
  const first=await (await wake.check()).json();
  assert.equal(first.wake,true);
  assert.equal(first.autoCamera,false);
  assert.equal(first.autoRecord,'off');
  assert.equal((await (await wake.check()).json()).wake,undefined);
  assert.equal(log.provider,0);
  const session=await wake.post('session',{mode:'native',token:wake.token,control:key(),sdp:offer,autoCamera:true,autoRecord:'video'});
  assert.equal(session.status,201);
  const result=await session.json();
  assert.ok(!result.autoRecord&&!result.autoCamera);
  calls.stop();
  const late=client(await calls.invite({desktop:true,wake:true}));
  advance(21000);
  assert.equal((await (await late.check()).json()).wake,undefined);
  calls.stop();
  for(const opts of [{desktop:true,video:true,wake:true},{desktop:true}]){
    const ordinary=client(await calls.invite(opts));
    const response=await ordinary.post('check',{token:ordinary.token,wake:true});
    assert.equal((await response.json()).wake,undefined);
    calls.stop();
  }
  assert.equal(log.provider,1);
  assert.equal(log.tunnel,0);
});

for(const video of [false,true])test('desktop '+(video?'video':'voice')+' overrides phone defaults, skips public transport, redeems once',async t=>{
  const {calls,log}=setup(t,{recordingDefault:()=>'video',callDefaults:()=>({cameraMode:video?'off':'on'})});
  const url=await calls.invite({desktop:true,video});
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{48}$/);
  assert(hasCallLink(url));
  const {origin,token,post,check}=client(url);
  assert.equal(calls.desktop,true);
  assert.deepEqual(log.status.map(s=>s.phase),['opening','ready']);
  assert.deepEqual(log.status.at(-1),{phase:'ready',url,local:{desktop:true,video}});
  await assert.rejects(calls.invite({video:!video}),/busy/);
  await assert.rejects(calls.invite({desktop:true}),/busy/);
  const html=await fetch(origin);
  assert.equal(html.status,200);
  assert.equal(html.headers.get('referrer-policy'),'no-referrer');
  assert.match(html.headers.get('permissions-policy'),/display-capture=\(self\)/);
  assert.match(html.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const page=await html.text();
  assert.doesNotMatch(page,/demoPreference|演示模式|stopOnHide/);
  assert.match(page,/id="backgroundHint"/);
  assert.match(page,/id="shareScreen"[^>]*hidden disabled/);
  assert.match(page,/id="fullScreen"[^>]*aria-pressed="false"[^>]*hidden/);
  assert.match(page,/rel="stylesheet" href="\/wide.css"/);
  const wide=await fetch(origin+'/wide.css');
  assert.equal(wide.status,200);
  assert.match(wide.headers.get('content-type'),/^text\/css/);
  assert.match(await wide.text(),/body\[data-device=desktop\]\[data-mode=active\] #callView/);
  assert.doesNotMatch(page,new RegExp(token+'|secret-for-test-only|never-in-html'));
  const prefs=await (await check()).json();
  assert.equal(prefs.desktop,true);
  assert.equal(prefs.autoCamera,video);
  assert.equal(prefs.autoRecord,'video');
  assert.equal(log.provider,0);
  assert.equal((await post('check',{token},'https://example.invalid')).status,403);
  assert.equal((await post('check',{token:key()})).status,410);
  const badHost=await new Promise((resolve,reject)=>{
    http.get(origin,{headers:{host:'example.invalid'}},r=>{r.resume();resolve(r.statusCode);}).on('error',reject);
  });
  assert.equal(badHost,403);
  const control=key();
  const body={token,mode:'native',sdp:offer,control,autoCamera:true,autoRecord:'video'};
  const results=await Promise.all([post('session',body),post('session',body)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,410]);
  const answer=await results.find(r=>r.ok).json();
  assert.equal(!!answer.autoCamera,video);
  assert.equal(answer.autoRecord,'video');
  assert.equal(log.provider,1);
  assert.equal((await post('ping',{control})).status,200);
  assert.equal((await post('end',{control:key()})).status,403);
  assert.equal(calls.phase,'active');
  assert.equal((await post('end',{control})).status,200);
  await wait(225);
  assert.equal(calls.busy,false);
  assert.equal(calls.desktop,false);
  assert.equal(log.closed,1);
  assert.equal(log.tunnel+log.verify,0);
  assert.equal(log.status.filter(s=>!!s.url).length,1);
  assert.deepEqual(log.status.map(s=>s.phase),['opening','ready','connecting','active','ended']);
});
test('desktop voice and video request the same loopback port by default, phone tunnels use an ephemeral port',async t=>{
  // Observe the real default without binding the user's browser origin in CI.
  const binds=[],listen=http.Server.prototype.listen;
  t.mock.method(http.Server.prototype,'listen',function(port,host){
    binds.push([host,port]);
    return listen.call(this,0,host);
  });
  const {calls}=setup(t,{desktopPort:undefined});
  await calls.invite({desktop:true});calls.stop();
  await calls.invite({desktop:true,video:true});calls.stop();
  await assert.rejects(calls.invite(),/tunnel/);
  assert.deepEqual(binds,[['127.0.0.1',5200],['127.0.0.1',5200],['127.0.0.1',0]]);
});
test('desktop port conflicts fail closed and a retry reuses the origin with a fresh ticket',async t=>{
  const blocker=http.createServer();
  t.after(()=>{if(blocker.listening)blocker.close();});
  blocker.listen(0,'127.0.0.1');
  await once(blocker,'listening');
  const desktopPort=blocker.address().port;
  const {calls,log,advance}=setup(t,{desktopPort});
  await assert.rejects(calls.invite({desktop:true}),/desktopPort/);
  assert.equal(calls.busy,false);
  assert.deepEqual(log.status.map(s=>s.phase),['opening','failed']);
  assert.equal(log.status.at(-1).local.portUnavailable,true);
  assert(!log.status.some(s=>s.url));
  // A conflict on this machine must not block the independent phone path.
  await assert.rejects(calls.invite(),/tunnel/);
  await new Promise(resolve=>blocker.close(resolve));
  const first=client(await calls.invite({desktop:true}));
  assert.equal(first.origin,'http://127.0.0.1:'+desktopPort);
  assert.equal((await first.post('cancel',{token:first.token})).status,200);
  await wait(225);
  assert(!calls.busy);
  const second=client(await calls.invite({desktop:true,video:true}));
  assert.equal(second.origin,first.origin);
  assert.notEqual(second.token,first.token);
  assert.equal((await second.post('check',{token:first.token})).status,410);
  assert.equal((await second.check()).status,200);
  advance(invitationMs+1);
  await assert.rejects(second.check().then(response=>{if(!response.ok)throw Error('expired');}));
  assert(!calls.busy);
  assert.equal(log.tunnel,1);
  assert.equal(log.verify+log.provider,0);
  assert.equal(log.status.at(-1).phase,'expired');
});
for(const answered of [false,true])test('closing the only authenticated desktop tab ends '+(answered?'the connected call':'the pending call'),async t=>{
  const {calls,log}=setup(t);
  const {post,token}=client(await calls.invite({desktop:true}));
  assert.equal((await post('watch',{token:key()})).status,410);
  const tab=await post('watch',{token});
  assert.equal(tab.status,200);
  assert.equal((await post('watch',{token})).status,409);
  if(answered){
    const control=key();
    assert.equal((await post('session',{token,control,sdp:offer})).status,201);
    assert.equal((await post('ping',{control})).status,200);
    assert.equal(calls.phase,'active');
  }
  await tab.body.cancel();
  for(let i=0;i<40&&calls.busy;i++)await wait(25);
  assert.equal(calls.busy,false);
  assert.equal(log.closed,answered?1:0);
  assert.equal(log.status.at(-1).phase,'ended');
});
test('a pending mobile invitation cannot become a desktop capability',async t=>{
  const {calls}=setup(t,{expose:async()=>({origin:'https://mobile.example.invalid',stop(){}}),verify:async()=>{}});
  const mobile=await calls.invite();
  await assert.rejects(calls.invite({desktop:true,video:true}),/busy/);
  assert.equal(calls.desktop,false);
  assert.equal(await calls.invite(),mobile);
});
test('without QQ the panel can configure memory, redeem both PC modes and request a mobile code privately',async t=>{
  const saved=initial(Date.now()),messages=[],reports=[];
  let service,mobile=0,loaded=0,paired=0,review;
  const bot=createDialogue({
    report:(type,event)=>reports.push({type,...event}),
    setOwner:()=>paired++,send:async(...args)=>messages.push(args),
    openStorage:id=>{
      assert.equal(id,undefined);loaded++;
      return {load:()=>saved,save:data=>Object.assign(saved,data)};
    },
    voiceFactory:hooks=>{
      review=hooks;
      service=setup(t,{...hooks,expose:async()=>{mobile++;return {origin:'https://mobile.example.invalid',stop(){}};},verify:async()=>{}});
      return service.calls;
    },
    recall:{prune(){},async sync(){},async search(){return [];},mode:'local'}
  });
  bot.localReady();
  assert.equal(reports.at(-1).type,'local');
  assert.equal(reports.at(-1).qqState,'unbound');
  assert.equal(reports.at(-1).callAvailable,true);
  assert.equal(bot.configure('callMinutes',26),'ok');
  assert.equal(saved.callMinutes,26);
  assert.equal(loaded,1);
  await bot.tick({test:true});
  await bot.inviteOwnerOnce();
  await bot.handle({content:'/通话',kind:'c2c',messageId:'unpaired',author:{id:'guest'},
    replyTarget:{scope:'c2c',targetId:'guest',msgId:'unpaired'}});
  assert.equal(service.log.status.length,0);
  for(const video of [false,true]){
    assert.equal(await bot.localCall(video?'desktop-video':'desktop-voice'),true);
    const {url,local}=service.log.status.at(-1);
    assert.equal(local.video,video);
    const {token,post}=client(url),control=key();
    const answer=await post('session',{token,control,sdp:offer,mode:'native'});
    assert.equal(answer.status,201);
    assert.equal((await post('end',{control})).status,200);
    await wait(225);
    assert(!service.calls.busy);
  }
  assert.equal(service.log.provider,2);
  assert.equal(mobile,0);
  assert.equal(await bot.localCall('new'),true);
  assert.equal(mobile,1);
  assert.equal(new URL(service.log.status.at(-1).url).origin,'https://mobile.example.invalid');
  await bot.localCall('end');
  const from=await review.readContext();
  await review.onCommit([{user:'今晚看月亮',assistant:'那就一起去。'}],from);
  assert.equal(saved.turns.at(-1).user,'今晚看月亮');
  assert.equal(paired,0);
  assert.deepEqual(messages,[]);
  assert(!reports.some(r=>r.pin||r.type==='pair'||r.type==='online'));
  bot.disconnect();
});
test('QQ gateway loss or pausing QQ preserves an active call, its context and the existing private vault',async t=>{
  const saved=initial(Date.now()),messages=[];
  let service,hooks,opened=0;
  const bot=createDialogue({owner:'owner',report(){},send:async(...args)=>messages.push(args),
    openStorage:id=>{assert.equal(id,'owner');opened++;return {load:()=>saved,save:data=>Object.assign(saved,data)};},
    voiceFactory:api=>{hooks=api;service=setup(t,api);return service.calls;},
    recall:{prune(){},async sync(){},async search(){return [];},mode:'local'}});
  bot.localReady('connecting');
  assert.equal(await bot.localCall('desktop-video'),true);
  bot.ready();
  const from=await hooks.readContext();
  const {token,post}=client(service.log.status.at(-1).url),control=key();
  assert.equal((await post('session',{token,mode:'native',sdp:offer,control})).status,201);
  assert.equal((await post('ping',{control})).status,200);
  for(const reason of ['retry','badLogin','paused']){
    bot.localReady(reason);
    assert.equal(service.calls.phase,'active');
    assert.equal((await post('ping',{control})).status,200);
    await bot.inviteOwnerOnce();
    await bot.handle({content:'/挂断',kind:'c2c',messageId:reason,author:{id:'owner'},
      replyTarget:{scope:'c2c',targetId:'owner',msgId:reason}});
    assert.equal(service.calls.phase,'active');
    bot.ready();
  }
  assert.equal(opened,1);
  assert.deepEqual(messages,[]);
  assert.equal((await post('end',{control})).status,200);
  await hooks.onCommit([{user:'我还在',assistant:'听见了。'}],from);
  assert.equal(saved.turns.at(-1).user,'我还在');
  bot.disconnect();
  bot.localReady('paused');
  await hooks.onCommit([{user:'过期的通话',assistant:'再见。'}],from);
  assert.equal(saved.turns.length,1);
  bot.disconnect();
});
test('a pending QQ pairing cannot use local call privileges',async t=>{
  const reports=[];
  const bot=createDialogue({report:(type,event)=>reports.push({type,...event}),
    openStorage:()=>assert.fail('unverified user'),voiceFactory:api=>setup(t,api).calls});
  bot.ready();
  assert.equal(reports.at(-1).type,'pair');
  bot.localReady();
  assert.equal(reports.at(-1).type,'pair');
  assert.equal(await bot.localCall('desktop-video'),false);
  assert.equal(await bot.localCall('new'),false);
  assert.equal(bot.configure('callMinutes',20),'unavailable');
  bot.disconnect();
});
test('PC actions stay private and QQ cannot reuse a local invitation',async t=>{
  const saved=initial(Date.now()),messages=[],reports=[];
  let service;
  const bot=createDialogue({owner:'owner',report:(type,event)=>reports.push({type,event}),
    openStorage:()=>({load:()=>saved,save:data=>Object.assign(saved,data)}),
    voiceFactory:hooks=>{service=setup(t,hooks);return service.calls;},
    send:async(target,text)=>messages.push(text),recall:{prune(){},async sync(){},async search(){return [];},mode:'local'}});
  bot.ready();
  assert.equal(await bot.localCall('desktop-unknown'),false);
  assert.equal(await bot.localCall('desktop-pet'),true);
  assert.deepEqual(service.log.status.at(-1).local,{desktop:true,video:false,pet:true});
  assert.equal(await bot.localCall('desktop-voice'),false);
  await bot.localCall('end');
  assert.equal(await bot.localCall('desktop-wake'),true);
  assert.deepEqual(service.log.status.at(-1).local,{desktop:true,video:false,wake:true});
  assert.equal(await bot.localCall('desktop-wake'),false);
  assert.equal(messages.length,0);
  await bot.localCall('end');
  assert.equal(await bot.localCall('desktop-voice'),true);
  assert.equal(await bot.localCall('desktop-video'),false);
  assert.equal(service.log.status.at(-1).local.video,false);
  assert.equal(messages.length,0);
  const url=service.log.status.at(-1).url,token=client(url).token;
  await bot.handle({content:'/视频通话',kind:'c2c',messageId:'one',author:{id:'owner'},replyTarget:{scope:'c2c',targetId:'owner',msgId:'one'}});
  assert.equal(messages.length,1);
  assert.match(messages[0],/电脑/);
  assert.equal(service.log.status.at(-1).url,url);
  assert(!JSON.stringify({messages,saved,reports}).includes(token));
  assert(!JSON.stringify({messages,saved,reports}).includes('127.0.0.1'));
  await bot.localCall('end');
  assert.equal(await bot.localCall('desktop-video'),true);
  assert.equal(service.log.status.at(-1).local.video,true);
  assert.equal(service.log.provider+service.log.tunnel+service.log.verify,0);
  bot.disconnect();
  assert(!service.calls.busy);
});
