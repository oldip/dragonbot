'use strict';
(()=>{
  const $=id=>document.getElementById(id);
  const clamp=(x,min=0,max=1)=>Math.min(max,Math.max(min,x));
  const ease=(x,y,dt,rate)=>x+(y-x)*(1-Math.exp(-dt*rate));
  const sim={enabled:true,breathEnabled:true,breathSpeed:.86,breathAmp:.78,autoBlink:true,
    blinkInterval:4.35,hairStiffness:1,hairDamping:1,eyeJellyIntensity:.58,clothIntensity:.7,
    earBounce:.7,bustIntensity:0,bustSoftness:1,ledPulse:false};
  // The ear, cheek, eye, head and lip layers are part of the installed rig.
  // Values are deltas from her resting face; a new expression blends in.
  const faces={
    neutral:{},
    happy:{smile:.82,eyes:-.17,brow:.36,cheek:.36,joy:.65,lift:2},
    tender:{smile:.58,eyes:-.19,brow:.06,cheek:.24,joy:.52,tilt:4},
    shy:{smile:.32,eyes:-.25,angle:-.38,cheek:1,turn:8,lift:-6,tilt:-5,away:.44},
    smug:{smile:.84,eyes:-.29,brow:.14,angle:.45,arch:.48,turn:-6,lift:8,tilt:5,slant:.38},
    annoyed:{smile:-.9,eyes:-.2,brow:-.4,angle:.88,turn:6,puff:.75,tilt:-4},
    amused:{smile:.94,eyes:-.42,brow:.23,joy:.98,cheek:.44,tilt:-6,slant:.22},
    concerned:{smile:-.78,angle:-.92,brow:.14,eyes:-.11,lift:-5,tilt:5,lean:.22},
    surprised:{smile:-.15,eyes:.27,brow:.96,cheek:.21,lift:4,lean:-.16}
  };
  // Read from the final playback branch only. Energy sets jaw excursion, the
  // spectral balance shapes wide vs rounded vowels. Never read the microphone.
  function articulation(){
    let wave,bands,peak=.115;
    return (node,dt)=>{
      if(typeof node==='number')return {jaw:clamp(node),round:0,wide:0};
      if(!node)return {jaw:0,round:0,wide:0};
      if(wave?.length!==node.fftSize){
        wave=new Float32Array(node.fftSize);bands=new Uint8Array(node.frequencyBinCount);
      }
      node.getFloatTimeDomainData(wave);
      let sum=0;
      for(const x of wave)sum+=x*x;
      const rms=Math.sqrt(sum/wave.length);
      peak=clamp(Math.max(rms,peak*Math.exp(-.58*dt)),.061,.26);
      if(rms<.004)return {jaw:0,round:0,wide:0};
      node.getByteFrequencyData(bands);
      let bass=0,treble=0;
      const hz=node.context.sampleRate/node.fftSize;
      for(let i=1;i<bands.length&&i*hz<3800;i++){
        if(i*hz<1100)bass+=bands[i]**2;
        else treble+=bands[i]**2;
      }
      const high=treble/(1+treble+bass),level=clamp((rms-.004)/peak);
      const jaw=.94*Math.pow(level,.66);
      return {jaw,round:clamp((.46-high)*2.6)*jaw,wide:clamp((high-.39)*2.9)*jaw};
    };
  }
  function animate(p,reduced){
    const mouth=articulation();
    let t=0,next=2,gazeX=.08,gazeY=0,last='',since=0;
    return (dt,state,node,screen,intensity=1)=>{
      const motion=reduced?0:Math.min(1,intensity);
      t+=dt;
      const {expression,power,gesture,progress,strength,listen,think,talking}=state;
      if(last!==expression){last=expression;since=t;}
      if(t>next){
        next=t+1.6+Math.random()*2.8;
        gazeX=(Math.random()-.5)*.32;gazeY=(Math.random()-.5)*.17;
      }
      const v=key=>(faces[expression]?.[key]||0)*power;
      const beat=Math.sin(Math.PI*progress)**2*strength;
      const act=name=>gesture===name?beat:0;
      const away=v('away')+act('look_away')*.57+(think ? .55 : 0);
      const nod=act('nod')*Math.sin(progress*2*Math.PI-.9);
      // Only a desktop companion supplies these two normalized offsets.
      const lookX=state.lookX??0,lookY=state.lookY??0;
      const x=v('turn')+lookX*14+away*10+act('shake')*Math.sin(progress*4*Math.PI)*14+
        2.85*Math.sin(t*.83)+1.55*Math.sin(t*.49+.8)+(screen?-6:0);
      const y=v('lift')+(talking?1.6*Math.sin(t*4.4):0)+1.55*Math.sin(t*1.34)+
        (think?5:listen?-3:0)+lookY*10-11*nod-(screen?3:0);
      const z=v('tilt')+Math.sin(t*.91+.7)*2.2+act('tilt')*10+(listen?-2:0);
      const drive=(key,value,rate=8)=>{p[key]=ease(p[key],value,dt,rate);};
      drive('ParamAngleX',motion*x);drive('ParamAngleY',motion*y,10);drive('ParamAngleZ',motion*z,7);
      drive('ParamEyeBallX',motion*clamp(away+lookX*.74+gazeX*(listen ? .35 : 1)-(screen ? .38 : 0)-x*.008,-.9,.9),18);
      drive('ParamEyeBallY',motion*clamp(gazeY+lookY*.59+(think ? .4 : 0)-away*.3-(screen ? .21 : 0),-.8,.8),17);
      drive('ParamBodyAngleX',motion*x*.23,4);drive('ParamBodyAngleZ',motion*z*.28,5);
      drive('ParamBodyAngleY',motion*y*.15,5);
      drive('ParamBodyPosZ',motion*(act('lean')*.48+v('lean')+(listen ? .13 : 0)),5);
      const laugh=expression==='amused'&&power>.55&&t-since<.36;
      const eyes=clamp(.99+v('eyes')+(listen ? .075 : 0),.4,1.24);
      for(const side of ['L','R']){
        const sideWeight=side==='R'?1:-1;
        drive('ParamEye'+side+'Open',laugh ? .02 : eyes,15);
        drive('ParamEye'+side+'Smile',v('joy'),10);
        drive('ParamBrow'+side+'Y',clamp(v('brow')+sideWeight*v('arch')+(listen ? .16 : 0),-.98,.98));
        drive('ParamBrow'+side+'Angle',v('angle'));
      }
      drive('ParamCheek',clamp(.105+v('cheek')),5);drive('ParamCheekPuff',v('puff'),8);
      const {jaw,round,wide}=mouth(node,dt);
      drive('ParamMouthOpenY',jaw,jaw>p.ParamMouthOpenY?44:29);
      if(!jaw&&p.ParamMouthOpenY<.027)p.ParamMouthOpenY=0;
      drive('ParamMouthFunnel',round*.87,26);
      drive('ParamMouthPucker',round*.65,22);
      drive('ParamMouthX',v('slant'));
      drive('ParamMouthForm',clamp(.12+v('smile')+wide*.5-round*.62,-1,1),13);
      return jaw>.045;
    };
  }

  async function bind(bytes,lib,renderer,signal,header){
    const n=new DataView(bytes).getUint32(0,true);
    const {rig,render,sizes}=header;
    const model=lib.parse(rig,'astra'),urls=new Map();
    // The studio's full-body editing mesh has over 52k cells. At call size
    // the same continuous warps can use fewer samples. The renderer retains
    // its own denser jaw, eyelash and collar grids. Textures stay full size.
    for(const part of model.parts){
      const limit=part.id.startsWith('face')?20:part.id.includes('hair')?18:14;
      part.meshRows=Math.min(limit,part.meshRows);
      part.meshCols=Math.min(limit,part.meshCols);
    }
    let offset=4+n;
    try{
      for(const [name,size] of Object.entries(sizes)){
        const pixels=new Uint8Array(bytes,offset,size);offset+=size;
        urls.set(name,URL.createObjectURL(new Blob([pixels],{type:'image/png'})));
      }
      if(offset!==bytes.byteLength)throw Error('model length');
      for(const part of model.parts){
        if(!urls.has(part.src))throw Error('texture');
        part.src=urls.get(part.src);
      }
      await renderer.loadRig(model,render,signal);
      signal.throwIfAborted();
      renderer.updatePartState(Object.fromEntries(model.parts.map(p=>[p.id,{visible:p.visible,opacity:p.opacity}])));
      return model;
    }finally{for(const url of urls.values())URL.revokeObjectURL(url);}
  }
  function bounds(model){
    const boxes=model.parts.filter(p=>p.visible&&p.opacity>0).map(p=>p.bounds);
    const left=Math.min(...boxes.map(b=>b.x)),top=Math.min(...boxes.map(b=>b.y));
    const right=Math.max(...boxes.map(b=>b.x+b.w)),bottom=Math.max(...boxes.map(b=>b.y+b.h));
    if(!(right>left&&bottom>top))throw Error('模型没有可见图层');
    const face=model.parts.find(p=>p.id==='face_base')?.bounds;
    return {width:right-left,height:bottom-top,x:(left+right)/2,y:(top+bottom)/2,top,face};
  }
  function frame(canvas,model,box,settings,placement){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    const full=settings.view==='full',shot=settings[settings.view],unit=shot.zoom/100;
    const factor=box.face?.h>0?box.face.h/265:model.canvasHeight/2304;
    const scale=unit*(full ? .93*Math.min(w/box.width,h/box.height):Math.min(h/672,w/500)/factor);
    const cx=full?box.x:model.headPivot[0];
    const cy=full?box.y:(box.face?box.face.y-188*factor:box.top-44*factor)+h*factor/(2*Math.min(h/672,w/500));
    const [dx,dy]=placement(shot,settings.view,w,h,box.width*scale,box.height*scale);
    return {showMeshWireframe:false,showPivots:false,showBounds:false,head9AxisEnabled:true,
      backgroundStyle:'transparent',zoom:scale/Math.min(w/model.canvasWidth,h/model.canvasHeight),
      panX:((model.canvasWidth-2*cx)*scale+2*dx)/w,panY:((2*cy-model.canvasHeight)*scale-2*dy)/h};
  }

  // Both the editor and calls use this mount. Loading a new model never imports
  // a script from the model folder. Only the two locally verified engines run.
  window.AstraStage=async function(canvas,kind,bytes,signal,reduced=false){
    const n=new DataView(bytes).getUint32(0,true);
    if(!n||n>4*1024*1024||n+4>=bytes.byteLength)throw Error('模型头部数据无效');
    const header=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,4,n)));
    const options=await import('/avatar-options.js');
    signal.throwIfAborted();
    if(kind==='cubism'){
      const {createCubism}=await import('/cubism.js');
      const stage=await createCubism(canvas,header,bytes,4+n,signal,reduced);
      const step=animate(stage.params,reduced);
      return {details:stage.details,dispose:stage.dispose,clear:stage.clear,
        paint(dt,state,source,screen,settings){
          const {state:base}=options.mapping(state,settings);
          const voiced=step(dt,base,source,screen,settings.intensity/100);
          stage.draw(dt,state,settings);
          return voiced;
        }};
    }
    const lib=await import('/dragon-runtime.js');
    signal.throwIfAborted();
    const renderer=new lib.Renderer(canvas);
    try{
      const model=await bind(bytes,lib,renderer,signal,header),box=bounds(model);
      const physics=new lib.Physics();physics.reset();
      const params=lib.defaults(),step=animate(params,reduced);
      const parameters=Object.keys(params).filter(id=>Number.isFinite(params[id])).map(options.langParameter);
      const ranges=new Map(parameters.map(p=>[p.id,p]));
      const expressions=header.expressions??[];
      const blinks=reduced?{...sim,enabled:false,breathEnabled:false}:sim;
      return {details:{parameters,expressions,motions:[],layers:model.parts.length},
        dispose:()=>renderer.dispose(),clear:()=>physics.reset(),
        paint(dt,state,source,screen,settings){
          const view=frame(canvas,model,box,settings,options.placement);
          if(!view)return false;
          const {state:base}=options.mapping(state,settings);
          const voiced=step(dt,base,source,screen,settings.intensity/100);
          const p={...params};
          for(const [key,id] of Object.entries(settings.links)){
            if(id!==key&&Object.hasOwn(p,id))p[id]=params[key];
          }
          const result=physics.update(dt,p,blinks,true);
          // Tail, hair and clothing values are outputs of the simulator.
          // An explicitly bound cue must blend after physics to be visible.
          options.overrides(reduced?{...state,gesture:'none'}:state,settings,expressions,(key,value,power)=>{
            const range=ranges.get(key);
            if(range&&Object.hasOwn(result,key))result[key]=options.blend(result[key],clamp(value,range.min,range.max),power);
          });
          if(voiced)result[settings.links.ParamMouthOpenY||'ParamMouthOpenY']=params.ParamMouthOpenY;
          renderer.render(result,view);
          return voiced;
        }};
    }catch(e){renderer.dispose();throw e;}
  };

  window.AstraAvatar=function({load,decisions,read,changed,reduced=false,appearance={},initialView}){
    const canvas=$('dragon'),button=$('appearance'),dialog=$('appearanceSheet');
    if(typeof dialog?.showModal!=='function')return null;
    const dynamic=$('dynamicFace'),react=$('reactFace'),stop=new AbortController();
    const replyCues=!decisions&&appearance.replyCues===true;
    const reactions=decisions||replyCues;
    if(replyCues)$('reactHint').textContent='通话辅助模型会根据通话转写和触发条件选表情和动作，消耗 API 或订阅额度。关闭后只用本地动作。';
    const cues=window.AstraReactions({specials:appearance.specials,bindings:appearance.settings});
    let stage,settings,raf,last=0,ready=false,disposed=false,active=false;
    let previousVoice=false;
    const shot=$('changeShot');
    if(appearance.id==='whale'){
      $('dynamicTitle').textContent='蓝鲸女仆';
      dynamic.setAttribute('aria-label','蓝鲸女仆');
      $('avatarCredit').hidden=true;
      $('whaleCredit').hidden=false;
    }else if(appearance.custom){
      $('dynamicTitle').textContent='动态形象';
      dynamic.setAttribute('aria-label','动态形象');
      $('avatarCredit').hidden=true;
    }
    function updateShot(){
      const full=settings?.view==='full';
      shot.hidden=!visible();
      shot.setAttribute('aria-pressed',String(full));
      shot.setAttribute('aria-label',full?'切换为近景':'展示全身');
      shot.title=full?'切换为近景':'展示全身';
      $('shotLabel').textContent=full?'近景':'全身';
      canvas.dataset.shot=full?'full':'portrait';
      if(full&&visible())document.body.dataset.fullBody='on';
      else delete document.body.dataset.fullBody;
    }
    const visible=()=>ready&&!disposed&&dynamic.checked;
    const {signal}=stop;
    function shutdown(broken=false){
      if(disposed)return;
      disposed=true;stop.abort();cancelAnimationFrame(raf);
      cues.clear();delete document.body.dataset.avatar;
      updateShot();
      try{stage?.dispose();}catch{}
      stage=null;
      canvas.width=canvas.height=1;
      if(broken){
        dynamic.checked=false;dynamic.disabled=react.disabled=true;
        $('faceHint').textContent='这次先用静态头像，通话可以照常继续。';
      }else{button.hidden=true;if(dialog.open)dialog.close();}
      changed();
    }
    function paint(now,force=false){
      if(!visible())return;
      const s=read();
      if(!force&&now-last<(reduced?62:s.active?30:40))return canvas;
      if(!canvas.clientWidth||!canvas.clientHeight)return;
      const dt=clamp((now-last)/1000,.001,.06);last=now;
      const state=cues.sample(previousVoice);
      previousVoice=stage.paint(dt,state,s.analyser,s.screen,settings);
      return canvas;
    }
    function run(){
      if(!visible())return;
      try{paint(performance.now());raf=requestAnimationFrame(run);}catch{shutdown(true);}
    }
    function refresh(){
      cancelAnimationFrame(raf);
      react.disabled=!dynamic.checked||!reactions;
      updateShot();
      if(visible()){
        document.body.dataset.avatar='on';
        try{paint(performance.now(),true);raf=requestAnimationFrame(run);}catch{shutdown(true);}
      }else delete document.body.dataset.avatar;
      changed();
    }
    dynamic.checked=true;react.checked=reactions;
    button.hidden=false;$('reactOption').hidden=!reactions;
    button.onclick=()=>dialog.showModal();
    $('appearanceDone').onclick=()=>dialog.close();
    dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
    dynamic.onchange=refresh;
    shot.onclick=()=>{
      if(!visible())return;
      settings.view=settings.view==='full'?'portrait':'full';
      refresh();
    };
    canvas.addEventListener('webglcontextlost',()=>shutdown(true),{once:true,signal});
    async function mount(){
      try{
        const [options,bytes]=await Promise.all([import('/avatar-options.js'),load(signal)]);
        if(disposed)return;
        settings=options.profile(appearance.settings);
        if(initialView==='full'||initialView==='portrait')settings.view=initialView;
        const loaded=await window.AstraStage(canvas,appearance.kind,bytes,signal,reduced);
        if(disposed){loaded.dispose();return;}
        stage=loaded;ready=true;
        refresh();
      }catch{shutdown(true);}
    }
    const mounted=mount();
    return {
      ready:mounted,
      get visible(){return visible();},
      get metered(){return visible()&&decisions&&react.checked;},
      get replyCues(){return visible()&&replyCues&&react.checked;},
      connect(enabled,ids,replyIds){
        active=true;
        cues.enable(decisions&&enabled===true,ids,replyCues&&react.checked?replyIds:undefined);
      },
      event(e,route){if(active&&visible())cues.event(e,route);},
      auxiliary(m){if(active&&visible()&&replyCues&&react.checked)cues.auxiliary(m);},
      speak(m){if(active&&visible())cues.start(m);},
      phase(name){if(active&&visible())cues.phase(name);},
      film(){
        if(!visible())return null;
        // In the foreground rAF already advances physics. In a hidden tab
        // only an explicitly continuing recorder asks for another frame.
        if(document.visibilityState==='visible')return canvas;
        try{return paint(performance.now())??null;}catch{shutdown(true);return null;}
      },
      close(){shutdown();if(dialog.open)dialog.close();button.hidden=true;}
    };
  };
})();
