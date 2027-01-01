'use strict';

// The desktop host sets the flag before navigation. A URL parameter, a
// copied invitation or a normal browser must never activate this bridge.
(()=>{
  const host=window.chrome?.webview;
  if(!host||window.__dragonPet!==true||window.top!==window||
      location.origin!=='http://127.0.0.1:5200'||location.pathname!=='/')return;

  const el=id=>document.getElementById(id);
  const send=message=>host.postMessage(message);
  const mode=()=>document.body.dataset.mode;
  document.body.dataset.pet='on';
  document.body.append(el('petLayout').content);

  // Keep a single set of controls, media tracks and call lifecycle handlers.
  // In particular the actual screen picker runs directly in its click handler.
  el('petStage').append(document.querySelector('.dragonStage'),document.querySelector('.portrait'));
  function setOpacity(level){
    if(Number.isInteger(level)&&level>=20&&level<=100)el('petStage').style.opacity=String(level/100);
  }
  setOpacity(window.__dragonOpacity);
  el('petLock').before(el('clockBox'));
  const app=el('petCall'),pill=el('petPill'),dock=el('petDock');
  let stageHeight=window.innerHeight-44;
  let hoverTimer,leaveTimer,stayClosed=false,picking=false,dockHeight=0;
  // Keep the same stage while the controls grow downwards. The host moves
  // the pet up only when the dock would otherwise be below the taskbar.
  function layout(){
    if(mode()!=='active'||picking)return;
    const height=Math.max(44,Math.ceil(dock.getBoundingClientRect().height)+8);
    const available=window.screen.availHeight-height;
    app.style.setProperty('--stage-height',Math.max(0,Math.min(stageHeight,available))+'px');
    if(dockHeight===height)return;
    dockHeight=height;
    send({type:'pet-dock',height});
  }
  new ResizeObserver(layout).observe(dock,{box:'border-box'});
  window.addEventListener('resize',layout);
  function picker(open){
    if(open){
      clearTimeout(hoverTimer);clearTimeout(leaveTimer);hoverTimer=null;
      picking=true;
      document.body.toggleAttribute('data-picking',true);
    }else{
      // Even cancel/denial must restore the original window. The host
      // acknowledges the resize before we show the avatar again.
      send({type:'pet-picker-closed'});
    }
  }
  pill.before(el('status'),el('play'),el('before'),el('during'),el('after'));
  el('callView').hidden=true;
  el('liveSwitches').before(el('viewfinder'));
  el('rememberHint').firstElementChild.textContent='保存问答，整理长期记忆和待办';
  el('shareScreen').setAttribute('aria-description','只分享你选的画面，不分享系统声音。');
  el('mute').title='开关麦克风';
  el('ccButton').title='显示或隐藏桌面字幕';
  el('hangup').title='结束通话';
  el('petStage').addEventListener('contextmenu',e=>{
    e.preventDefault();
    if(mode()!=='active'||picking)return;
    clearTimeout(hoverTimer);hoverTimer=null;
    send({type:'pet-menu'});
  });
  el('petStage').addEventListener('wheel',e=>{
    // Shift can remap a vertical wheel to a horizontal delta in WebView2.
    const delta=e.deltaY||(e.shiftKey&&e.deltaX);
    if(mode()!=='active'||picking||e.buttons||e.ctrlKey||!delta)return;
    e.preventDefault();
    clearTimeout(hoverTimer);hoverTimer=null;
    // WebView2 reports one notch in pixels, lines or pages depending on
    // the device. Preserve smaller trackpad deltas for the host to combine.
    const unit=e.deltaMode===1?3:e.deltaMode===2?1:100;
    send({type:e.shiftKey?'pet-opacity':'pet-zoom',steps:Math.max(-4,Math.min(4,-delta/unit))});
  },{passive:false});
  el('petDrag').onpointerdown=el('petStage').onpointerdown=e=>{
    if(!picking&&e.button===0&&e.isPrimary){
      e.preventDefault();
      clearTimeout(hoverTimer);hoverTimer=null;
      send({type:'pet-drag'});
    }
  };
  // Hover requires actual motion after pickup. The start button disappears
  // from under the pointer, which can generate a synthetic pointerenter.
  function expand(open,keyboard=false){
    clearTimeout(hoverTimer);clearTimeout(leaveTimer);hoverTimer=null;
    app.toggleAttribute('data-open',open);
    pill.setAttribute('aria-expanded',String(open));
    if(keyboard)(open?el('petCollapse'):pill).focus({preventScroll:true});
  }
  pill.onclick=e=>expand(true,e.detail===0);
  el('petCollapse').onclick=e=>{stayClosed=true;expand(false,e.detail===0);};
  document.body.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&mode()==='active'&&app.hasAttribute('data-open')&&!e.target?.closest('dialog')){
      stayClosed=true;expand(false,true);
    }
  });
  el('petStage').addEventListener('pointermove',e=>{
    if(picking||mode()!=='active'||stayClosed||hoverTimer||app.hasAttribute('data-open')||
        e.pointerType!=='mouse'||e.buttons||(!e.movementX&&!e.movementY))return;
    hoverTimer=setTimeout(()=>expand(true),200);
  });
  el('petStage').addEventListener('pointerleave',()=>{clearTimeout(hoverTimer);hoverTimer=null;});
  app.addEventListener('pointerenter',()=>clearTimeout(leaveTimer));
  app.addEventListener('pointerleave',()=>{
    if(picking)return;
    stayClosed=false;
    leaveTimer=setTimeout(()=>expand(false),320);
  });
  el('petLock').onclick=()=>{
    if(mode()!=='active')return;
    stayClosed=true;
    expand(false);
    send({type:'pet-lock'});
  };
  function close(){
    if(mode()==='ended'||mode()==='checking')send({type:'pet-close'});
    else el(mode()==='ready'?'cancelDesktop':'hangup').click();
  }
  el('petExit').onclick=close;
  host.addEventListener('message',({data})=>{
    if(data?.type!=='pet-command')return;
    if(data.action==='picker-restored'){
      picking=false;
      document.body.toggleAttribute('data-picking',false);
      layout();
      if(!app.matches(':hover'))leaveTimer=setTimeout(()=>expand(false),320);
      return;
    }
    if(data.action==='hangup')close();
    if(data.action==='stage-opacity'){setOpacity(data.opacity);return;}
    if(mode()!=='active')return;
    if(data.action==='stage-size'){
      if(!Number.isFinite(data.width)||!Number.isFinite(data.height)||data.width<=0||data.height<=0)return;
      stageHeight=data.height;
      app.style.setProperty('--stage-width',data.width+'px');
      const view=data.portrait?'portrait':'full';
      window.AstraPet.view=view;
      if(el('dragon').dataset.shot&&el('dragon').dataset.shot!==view)el('changeShot').click();
      layout();
      return;
    }
    if(data.action==='mute')el('mute').click();
    if(data.action==='captions')el('ccButton').click();
    if(data.action==='stop-camera'&&el('camera').getAttribute('aria-pressed')==='true')el('camera').click();
    if(data.action==='stop-share'&&el('shareScreen').getAttribute('aria-pressed')==='true')el('shareScreen').click();
  });

  let lastState='',lastCaption='';
  function caption(text){
    if(lastCaption===text)return;
    lastCaption=text;
    send({type:'pet-caption',text});
  }
  function state(phase,muted=false,source='',captions=false){
    const active=phase==='active';
    const message={type:'pet-state',mode:phase==='dialing'?'connecting':phase,
      muted:active&&muted,sharing:active&&source==='screen',camera:active&&source==='camera',captions:active&&captions};
    const key=JSON.stringify(message);
    if(lastState===key)return;
    lastState=key;
    if(!active){dockHeight=0;expand(false);}
    el('petMic').setAttribute('href',message.muted?'#off':'#mic');
    el('petMicLabel').textContent=message.muted?'已静音':'通话中';
    pill.toggleAttribute('data-muted',message.muted);
    el('petShare').hidden=!message.sharing&&!message.camera;
    el('petSourceIcon').setAttribute('href',message.camera?'#cam':'#displayGlyph');
    el('petSourceLabel').textContent=message.camera?'镜头开':'共享中';
    if(!message.captions)caption('');
    send(message);
    if(active)layout();
    if(phase==='ended')send({type:'pet-close'});
  }
  window.AstraPet={state,caption,picker,view:window.__dragonPortrait===true?'portrait':'full'};
  state('checking');
})();
