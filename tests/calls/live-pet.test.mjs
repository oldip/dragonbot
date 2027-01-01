import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=name=>readFileSync(new URL('../../web/call/'+name,import.meta.url),'utf8');
const bridge=script('live-pet.js');
const origin='http://127.0.0.1:5200';

function fixture({host=true,flag=true,embedded=false,source=origin,portrait=false,opacity}={}){
  const sent=[],clicks=[],nodes={},timers=new Set();
  let resizeDock;
  const el=id=>nodes[id]??={
    dataset:{},firstElementChild:{},content:{},attrs:{},children:[],
    style:{setProperty(key,value){this[key]=value;}},
    getBoundingClientRect(){return {height:this.height??36};},matches(){return false;},
    append(...children){this.children.push(...children);},
    before(){},focus(){this.focused=true;},
    getAttribute(name){return this.attrs[name];},
    setAttribute(name,value){this.attrs[name]=value;},
    hasAttribute(name){return name in this.attrs;},
    toggleAttribute(name,on){if(on)this.attrs[name]='';else delete this.attrs[name];},
    addEventListener(event,fn){this[event]=fn;},
    click(){
      clicks.push(id);
      if(id==='shareScreen'||id==='camera')this.attrs['aria-pressed']=String(this.attrs['aria-pressed']!=='true');
      this.onclick?.({detail:1});
    },
    replaceChildren(){this.children=[];}
  };
  const body=el('body');
  const document={body,getElementById:el,querySelector:el,createElement:()=>el(Symbol())};
  const webview={postMessage:data=>sent.push(data),addEventListener(name,fn){this[name]=fn;}};
  const window={chrome:host?{webview}:{},__dragonPet:flag,__dragonPortrait:portrait,__dragonOpacity:opacity,
    innerHeight:420,screen:{availHeight:816},addEventListener(name,fn){this[name]=fn;}};
  window.top=embedded?{}:window;
  const ctx={window,document,location:{origin:source,pathname:'/'},
    ResizeObserver:class{constructor(fn){resizeDock=fn;} observe(){}},
    setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}};
  runInNewContext(bridge,ctx);
  const pet=window.AstraPet,app=el('petCall');
  function mode(phase){body.dataset.mode=phase;pet.state(phase,false,'',true);}
  return {ctx,pet,sent,el,mode,clicks,app,open:()=>app.hasAttribute('data-open'),
    dock(height){el('petDock').height=height;resizeDock();},
    command:action=>webview.message({data:{type:'pet-command',action}}),
    advance(){for(const fn of timers){timers.delete(fn);fn();}}};
}

test('pet presentation requires a host-injected flag, the desktop origin, and a top-level WebView',()=>{
  for(const opts of [{host:false},{flag:false},{embedded:true},{source:origin+'1'},{source:'https://example.org'}]){
    const f=fixture(opts);
    assert.equal(f.pet,undefined);
    assert.equal(f.sent.length,0);
    assert.equal(f.el('callView').hidden,undefined);
  }
  assert.equal(fixture({portrait:true}).pet.view,'portrait');
  assert.equal(fixture().pet.view,'full');
});

test('pet dock grows below the avatar, yielding space only on a short monitor',()=>{
  const {mode,ctx,app,dock,sent}=fixture();
  mode('active');
  dock(157.25);
  assert.equal(sent.at(-1).type,'pet-dock');
  assert.equal(sent.at(-1).height,166);
  assert.equal(app.style['--stage-height'],'376px');
  const n=sent.length;
  ctx.window.innerHeight=542;
  ctx.window.resize();
  assert.equal(sent.length,n,'host resize does not feed back');
  ctx.window.screen.availHeight=500;
  ctx.window.resize();
  assert.equal(app.style['--stage-height'],'334px');
  dock(36);
  assert.equal(sent.at(-1).height,44);
  assert.equal(app.style['--stage-height'],'376px');
});

test('native picker pauses dock resizing and drag until the host restores the window',()=>{
  const {mode,pet,el,app,sent,command,advance,dock,open}=fixture();
  mode('active');el('petPill').click();
  const n=sent.length;
  pet.picker(true);
  assert(el('body').hasAttribute('data-picking'));
  app.pointerleave();advance();
  assert(open());
  dock(184);
  el('petStage').onpointerdown({button:0,isPrimary:true});
  assert.equal(sent.length,n);
  pet.picker(false);
  assert.equal(sent.at(-1).type,'pet-picker-closed');
  command('picker-restored');
  assert(!el('body').hasAttribute('data-picking'));
  assert.equal(sent.at(-1).height,192);
  advance();assert(!open());
});

test('the pet dock starts folded, responds to hover or keyboard, and retracts on leave and pass-through',()=>{
  const {el,mode,open,advance,sent,app}=fixture();
  const stage=el('petStage');
  mode('ready');mode('dialing');assert.equal(sent.at(-1).mode,'connecting');
  mode('active');
  const move={pointerType:'mouse',movementX:8};
  stage.pointermove({...move,movementX:0});advance();assert(!open());
  stage.pointermove(move);advance();assert(open());
  app.pointerleave();advance();assert(!open());
  el('petPill').onclick({detail:0});assert(open());assert(el('petCollapse').focused);
  el('body').keydown({key:'Escape'});assert(!open());assert(el('petPill').focused);
  stage.pointermove(move);advance();assert(!open(),'explicit collapse wins until pointer exits');
  stage.onpointerdown({button:0,isPrimary:true,preventDefault(){}});
  assert.equal(sent.at(-1).type,'pet-drag');
  el('petPill').click();el('petLock').click();
  assert(!open());assert.equal(sent.at(-1).type,'pet-lock');
});

test('tray commands can stop an existing share, never initiate one or open the microphone',()=>{
  const {pet,el,mode,clicks,command,sent}=fixture();
  mode('ready');command('mute');command('start');command('captions');command('stop-share');
  assert.deepEqual(clicks,[]);
  mode('active');command('mute');command('captions');command('share');command('stop-share');
  assert.deepEqual(clicks,['mute','ccButton']);
  el('shareScreen').setAttribute('aria-pressed','true');
  pet.state('active',true,'screen',true);
  assert(!el('petShare').hidden);assert.equal(el('petMicLabel').textContent,'已静音');
  command('stop-share');command('stop-share');command('hangup');
  assert.deepEqual(clicks,['mute','ccButton','shareScreen','hangup']);
  mode('ended');assert.equal(sent.at(-1).type,'pet-close');
});

test('the folded pet distinguishes a live lens from a shared window, and stop commands never start either',()=>{
  const {el,pet,mode,sent,command,clicks}=fixture();
  const state=()=>sent.findLast(x=>x.type==='pet-state');
  mode('active');
  assert.equal(state().camera,false);
  assert(el('petShare').hidden);
  command('camera');command('stop-camera');
  assert.deepEqual(clicks,[]);
  el('camera').setAttribute('aria-pressed','true');
  pet.state('active',true,'camera',true);
  assert(state().camera&&!state().sharing&&state().muted);
  assert(!el('petShare').hidden);
  assert.equal(el('petSourceLabel').textContent,'镜头开');
  assert.equal(el('petSourceIcon').getAttribute('href'),'#cam');
  command('stop-share');command('stop-camera');command('stop-camera');
  assert.deepEqual(clicks,['camera']);
  pet.state('active',false,'screen',true);
  assert(!state().camera&&state().sharing);
  assert.equal(el('petSourceLabel').textContent,'共享中');
  assert.equal(el('petSourceIcon').getAttribute('href'),'#displayGlyph');
  mode('ended');
  assert(!state().camera&&!state().sharing&&el('petShare').hidden);
});

test('only a manual pet camera click starts capture, a denied or late grant leaves voice alone',async()=>{
  const code=script('live-client.js');
  const handler=code.slice(code.indexOf('async function openVideo('),code.indexOf('// Sampled camera and screen calls'));
  for(const route of ['direct','local','subscription']){
    const {el,ctx,mode}=fixture();
    const ready=Promise.withResolvers(),track={readyState:'live'};
    let requests=0,stops=0;
    Object.assign(ctx,{mode:()=>el('body').dataset.mode,$:el,desktop:true,localAsr:route==='local',
      subscription:route==='subscription',relayKey:true,cameraSlot:{currentDirection:'sendonly'},
      lens:'user',camRequest:0,camBusy:'',videoSource:'',sharing:false,note(){},
      stopCamera(){stops++;},retire(t){if(t)t.readyState='ended';},
      cameraStream(){
        requests++;
        if(requests===1)throw Object.assign(Error(),{name:'NotAllowedError'});
        return ready.promise;
      }});
    ctx.document.visibilityState='visible';
    const open=runInNewContext(handler+'\nopenVideo',ctx);
    mode('dialing');el('camera').onclick({isTrusted:true});
    mode('active');await open('camera');
    el('camera').onclick({isTrusted:false});el('flip').onclick();
    assert.equal(requests,0);
    el('camera').onclick({isTrusted:true});
    assert.equal(requests,1);
    assert.match(ctx.camProblem,/未获摄像头权限/);
    assert.equal(ctx.camBusy,'');
    const pending=open('camera',{manual:true});
    assert.equal(requests,2);
    mode('ended');
    ready.resolve({getVideoTracks:()=>[track],getTracks:()=>[track]});
    await pending;
    assert.equal(track.readyState,'ended');
    assert.equal(stops,0);
  }
});

test('desktop captions follow confirmed speech and revised fragments and clear on mute of subtitles or hangup',()=>{
  const {ctx,el,mode,sent}=fixture();
  runInNewContext(script('live-captions.js'),ctx);
  mode('active');
  el('captions').hidden=true;
  const cc=ctx.window.AstraCaptions();
  cc.visible(true);
  cc.confirm('你还记得',100,false,1);
  cc.confirm('你还记得刚才那一招吗？',200,false,1);
  cc.phrase('reply','当然。');
  cc.phrase('reply','当然记得！',true);
  assert.equal(sent.at(-1).text,'你　你还记得刚才那一招吗？\nAstra　当然记得！');
  cc.visible(false);assert.equal(sent.at(-1).text,'');
  const count=sent.length;
  cc.phrase('late','关闭时不发送');assert.equal(sent.length,count);
  cc.visible(true);cc.phrase('again','再试一次吧。');
  mode('ended');assert.equal(sent.at(-3).text,'');
});

test('pet opacity applies to the stage only, and shifted wheels never resize the pet',()=>{
  const {el,ctx,mode,sent,app,pet}=fixture({opacity:60});
  const stage=el('petStage');
  const change=opacity=>ctx.window.chrome.webview.message({data:{type:'pet-command',action:'stage-opacity',opacity}});
  assert.equal(stage.style.opacity,'0.6');
  change(20);
  for(const bad of [0,110,NaN,'100',56.5])change(bad);
  assert.equal(stage.style.opacity,'0.2');
  mode('active');
  const wheel={shiftKey:true,deltaY:100,deltaMode:0,preventDefault(){}};
  stage.wheel(wheel);
  assert.equal(sent.at(-1).type,'pet-opacity');
  assert.equal(sent.at(-1).steps,-1);
  stage.wheel({...wheel,deltaY:0,deltaX:-50});
  assert.equal(sent.at(-1).type,'pet-opacity');
  assert.equal(sent.at(-1).steps,0.5);
  change(100);
  assert.equal(stage.style.opacity,'1');
  for(const node of [app,el('petDock'),el('viewfinder'),el('status')])assert.equal(node.style.opacity,undefined);
  pet.picker(true);
  const count=sent.length;
  stage.wheel(wheel);
  assert.equal(sent.length,count);
});

test('wheel and right-click are scoped to the active avatar and disabled during selection',()=>{
  const {el,mode,pet,sent,ctx,app,clicks,dock}=fixture();
  const stage=el('petStage');
  const wheel={deltaY:-100,deltaMode:0,preventDefault(){}};
  mode('ready');stage.wheel(wheel);stage.contextmenu(wheel);
  assert(!sent.some(x=>x.type==='pet-zoom'||x.type==='pet-menu'));
  mode('active');
  stage.wheel(wheel);
  assert.equal(sent.at(-1).type,'pet-zoom');
  assert.equal(sent.at(-1).steps,1);
  stage.wheel({...wheel,deltaMode:1,deltaY:3});
  assert.equal(sent.at(-1).steps,-1);
  stage.contextmenu(wheel);
  assert.equal(sent.at(-1).type,'pet-menu');
  el('dragon').dataset.shot='full';
  ctx.window.chrome.webview.message({data:{type:'pet-command',action:'stage-size',width:160,height:170,portrait:true}});
  dock(160);
  assert.equal(app.style['--stage-width'],'160px');
  assert.equal(app.style['--stage-height'],'170px');
  assert.equal(pet.view,'portrait');
  assert.deepEqual(clicks,['changeShot']);
  const n=sent.length;
  stage.wheel({...wheel,buttons:1});stage.wheel({...wheel,ctrlKey:true});
  pet.picker(true);stage.wheel(wheel);stage.contextmenu(wheel);
  assert.equal(sent.length,n);
});

test('desktop captions keep eight revised rows without extending the recorder or reviving hidden text',()=>{
  const {ctx,el,mode,sent}=fixture();
  let now=500;
  ctx.Date={now:()=>now};
  runInNewContext(script('live-captions.js'),ctx);
  mode('active');el('captions').hidden=true;
  const cc=ctx.window.AstraCaptions();
  cc.visible(true);
  for(let i=1;i<=10;i++){cc.phrase(i,'第'+i+'句。');now+=200;}
  cc.phrase(9,'第九句修订。',true);
  const rows=sent.at(-1).text.split('\n');
  assert.equal(rows.length,8);
  assert.equal(rows[0],'Astra　第3句。');
  assert.equal(rows[6],'Astra　第九句修订。');
  assert.equal(cc.liveText(),'Astra　第10句。');
  now+=5000;cc.phrase(11,'回来了。');
  assert.equal(sent.at(-1).text,'Astra　回来了。');
  cc.visible(false);cc.visible(true);
  cc.phrase(12,'再来。');
  assert.equal(sent.at(-1).text,'Astra　再来。');
  cc.phrase(13,'🐉'.repeat(610)+'结尾。');
  assert(sent.at(-1).text.length<=1024&&sent.at(-1).text.endsWith('结尾。'));
  assert(!/^[\uDC00-\uDFFF]/.test(sent.at(-1).text));
});
