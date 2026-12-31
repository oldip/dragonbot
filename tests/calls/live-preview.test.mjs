import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function fixture(surface,marked=true){
  const ui={},node=()=>Object.assign(new EventTarget(),{
    hidden:true,setAttribute(key,value){this[key]=value;},removeAttribute(key){delete this[key];},
    toggleAttribute(key,v){if(v)this[key]='';else delete this[key];}
  });
  const el=id=>ui[id]??=node();
  const window={},location={origin:'http://127.0.0.1:5200'};
  let config,drawn=0,handle=null;
  const navigator={mediaDevices:marked?{setCaptureHandleConfig(c){config=c;}}:{}};
  const document=Object.assign(node(),{getElementById:el,visibilityState:'visible'});
  const video=Object.assign(el('preview'),{readyState:2,videoWidth:1920,videoHeight:1080});
  const still=el('previewStill'),button=el('screenPreview'),box=el('viewfinder');
  still.getContext=()=>({drawImage(source){assert.equal(source,video);drawn++;}});
  const track=Object.assign(node(),{muted:false,readyState:'live',
    getSettings:()=>({displaySurface:surface}),getCaptureHandle:()=>handle});
  const script=readFileSync(new URL('../../web/call/live-preview.js',import.meta.url),'utf8');
  assert.doesNotMatch(script,/getDisplayMedia|getUserMedia|sendBeacon|localStorage|indexedDB|\.srcObject\s*=|\.pause\(|\.stop\(|fetch\(|toDataURL/);
  runInNewContext(script,{window,location,navigator,document});
  const preview=window.AstraSharePreview();
  preview.use(track);
  return {track,document,video,still,button,preview,config,get frames(){return drawn;},
    get folded(){return 'data-folded' in box;},self(){
      handle={handle:config.handle};track.dispatchEvent(new Event('capturehandlechange'));
    }};
}
test('a monitor, window or unverified tab cannot reflect the live preview back into the track',()=>{
  for(const type of ['monitor','window',undefined,'browser']){
    const f=fixture(type,type!=='browser');
    assert(f.folded&&f.still.hidden);
    assert.equal(f.frames,0);
    f.button.onclick();
    assert(!f.folded&&!f.still.hidden);
    assert.equal(f.video['aria-hidden'],'true');
    assert.equal(f.frames,1);
    assert.deepEqual([f.still.width,f.still.height],[1280,720]);
    f.preview.update();assert.equal(f.frames,1);
    f.button.onclick();assert(f.folded&&f.still.hidden);
    assert.equal(f.still.width,1);
    f.button.onclick();
    f.document.visibilityState='hidden';f.document.dispatchEvent(new Event('visibilitychange'));
    assert(f.folded&&f.still.hidden);assert.equal(f.still.height,1);
    f.document.visibilityState='visible';f.button.onclick();
    f.track.muted=true;f.preview.update();
    assert(f.folded&&f.still.hidden&&f.button.disabled);
    f.preview.clear();assert(f.button.hidden&&f.still.hidden);
    assert.equal(f.video['aria-hidden'],undefined);
  }
});
test('a separate tab can play live, switching to the call collapses it and switching to camera clears the still',()=>{
  const f=fixture('browser');
  assert.equal(f.config.exposeOrigin,false);
  assert.deepEqual([...f.config.permittedOrigins],['http://127.0.0.1:5200']);
  assert(!f.folded&&f.still.hidden);
  assert.equal(f.video['aria-hidden'],'false');
  f.button.onclick();assert(f.folded);
  f.button.onclick();assert(!f.folded);
  assert.equal(f.frames,0);
  f.self();assert(f.folded);
  f.button.onclick();assert.equal(f.frames,1);
  assert.equal(f.video['aria-hidden'],'true');
  f.preview.use(null);assert(f.button.hidden&&f.still.hidden);
  assert.equal(f.still.width,1);
  f.self();assert(f.button.hidden);
});

const client=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
const camera=client.slice(client.indexOf('async function cameraStream('),client.indexOf('async function openVideo('));
const picture=client.slice(client.indexOf('async function pictureBlob('),client.indexOf('async function sendFrame('));

test('sampled calls request an uncropped camera, retrying only unsupported modes with the same lens',async()=>{
  for(const mode of ['local','subscription','direct','fallback','legacy','denied','lens','stopped']){
    const calls=[];
    const mediaDevices={
      getSupportedConstraints:()=>({resizeMode:mode!=='legacy'}),
      async getUserMedia(request){
        calls.push(request);
        if(calls.length===1&&['fallback','denied','lens','stopped'].includes(mode))
          throw {name:mode==='denied'?'NotAllowedError':'OverconstrainedError',constraint:mode==='lens'?'facingMode':'resizeMode'};
        return 'stream';
      }
    };
    const open=runInNewContext(camera+'\ncameraStream',{navigator:{mediaDevices},document:{visibilityState:'visible'},
      subscription:mode==='subscription',localAsr:mode!=='direct'&&mode!=='subscription'});
    const stream=open('environment',true,()=>mode!=='stopped');
    if(['denied','lens','stopped'].includes(mode))await assert.rejects(stream);
    else assert.equal(await stream,'stream');
    assert.equal(calls.length,mode==='fallback'?2:1);
    for(const {video,audio} of calls){
      assert.equal(audio,false);
      assert.equal(video.facingMode.exact,'environment');
      assert.deepEqual([video.width.ideal,video.height.ideal],mode==='direct'?[960,720]:[1920,1080]);
    }
    assert.equal(calls[0].video.resizeMode?.exact,['direct','legacy'].includes(mode)?undefined:'none');
    if(mode==='fallback')assert.equal(calls[1].video.resizeMode,undefined);
  }
});

async function capture(width,height,{screen=false,localAsr=true,subscription=false,sightEdges,sizes=[500000],cancel=false}={}){
  const frames=[],qualities=[];
  const view={videoWidth:width,videoHeight:height,readyState:2};
  let live=true;
  const canvas={getContext:()=>({drawImage(source,...args){
    assert.equal(source,view);frames.push(args);
  }}),toBlob(done,mime,quality){
    assert.equal(mime,'image/jpeg');qualities.push(quality);if(cancel)live=false;
    done({size:sizes.shift()??Infinity});
  }};
  const shot=runInNewContext(picture+'\npictureBlob',{window:{},document:{visibilityState:'visible',createElement:()=>canvas},
    localAsr,subscription,sightEdges});
  const blob=await shot(view,{},screen,()=>live);
  assert.equal(canvas.width+canvas.height,0);
  return {blob,frames,qualities};
}
test('a stalled capture cannot block future samples and releases its bitmap even when late',async()=>{
  let timeout,closed=0;
  const late=Promise.withResolvers();
  const grab=runInNewContext(picture+'\ngrabStill',{window:{ImageCapture:true},
    ImageCapture:class{grabFrame(){return late.promise;}},
    setTimeout(fn){timeout=fn;},clearTimeout(){}});
  const waiting=grab({});timeout();assert.equal(await waiting,undefined);
  late.resolve({close(){closed++;}});await late.promise;
  assert.equal(closed,1);
});
test('camera and screen use their own long edge on local and subscription calls',async()=>{
  for(const route of [{localAsr:true},{localAsr:false,subscription:true}]){
    for(const screen of [false,true]){
      const basic=await capture(1920,1080,{...route,screen});
      assert.deepEqual(basic.frames,[[0,0,...(screen?[1728,972]:[720,405])]]);
      assert.deepEqual(basic.qualities,[.90]);
      const sightEdges={camera:1280,screen:960};
      const custom=await capture(1080,1920,{...route,screen,sightEdges});
      assert.deepEqual(custom.frames,[[0,0,...(screen?[540,960]:[720,1280])]]);
      const invalid=await capture(1920,1080,{...route,screen,sightEdges:{camera:0,screen:2000}});
      assert.deepEqual(invalid.frames,basic.frames);
    }
  }
  const small=await capture(1600,1200,{sightEdges:{camera:320},sizes:[2000000,2000000,5000]});
  assert.deepEqual(small.frames,[[0,0,320,240]]);
  assert.deepEqual(small.qualities,[.90,.80,.74]);
});
test('camera and screen stills retain the whole view within both pixel limits and never upscale',async()=>{
  for(const [width,height,w,h] of [[1920,1080,1728,972],[1080,1920,972,1728],[2048,2048,1300,1300],
    [1600,1200,1501,1125],[640,480,640,480]]){
    for(const screen of [false,true]){
      const {frames,qualities,blob}=await capture(width,height,{screen,localAsr:!screen,subscription:screen,sightEdges:{camera:1728,screen:1728}});
      assert.deepEqual(frames,[[0,0,w,h]]);
      assert.deepEqual(qualities,[.90]);
      assert.equal(blob.size,500000);
    }
  }
});
test('a complex still retries JPEG quality then dimensions and honors cancellation and the old deep limit',async()=>{
  const large=1024*1024+1;
  const capped=await capture(1920,1080,{screen:true,sizes:[large,large,large-1]});
  assert.deepEqual(capped.frames,[[0,0,1728,972],[0,0,1440,810]]);
  assert.deepEqual(capped.qualities,[.90,.80,.74]);
  assert.equal(capped.blob.size,1024*1024);
  assert.equal((await capture(1920,1080,{sizes:[]})).blob,null);
  const cancelled=await capture(1920,1080,{cancel:true});
  assert.equal(cancelled.blob,null);
  assert.equal(cancelled.qualities.length,1);
  const legacy=await capture(1280,720,{localAsr:false});
  assert.deepEqual(legacy.frames,[[0,0,720,405]]);
  assert.equal(legacy.blob,null);
});
