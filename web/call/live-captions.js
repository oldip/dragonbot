'use strict';

// History belongs to this page and this call only. The recorder gets a short
// live caption of its own, independent of where the listener is reading.
window.AstraCaptions=function(){
  const companion=()=>document.body?.dataset?.companion||'Astra';
  const el=id=>document.getElementById(id);
  const shell=el('captions'),scroll=el('captionScroll'),list=el('captionText');
  const latest=el('captionLatest'),expand=el('captionExpand');
  const seen=new Set(),segments=new Map();
  // The desktop window can grow to eight lines. Keep references so later
  // ASR corrections and translations replace their row instead of repeating it.
  const petRows=[];
  let following=true,tail=null,previous=null,reading=null,local=null;
  let convert;
  function setChinese(options){
    if(window.OpenCC)convert=window.OpenCC.Converter(options);
  }
  const bottom=()=>scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<=3;
  function follow(on){
    following=on;
    latest.hidden=on;
    if(on){reading=null;delete latest.dataset.new;}
  }
  function pin(){
    if(!shell.hidden&&following)scroll.scrollTop=scroll.scrollHeight;
  }
  // A wide sidebar and the compact strip wrap the same rows very differently.
  // Bookmark the first visible row, including the fraction already read.
  function bookmark(){
    if(!scroll.scrollTop||!list.childElementCount)return null;
    const rows=list.children,top=scroll.getBoundingClientRect().top;
    let lo=0,hi=rows.length-1;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(rows[mid].getBoundingClientRect().bottom<=top+1)lo=mid+1;
      else hi=mid;
    }
    const row=rows[lo],rect=row.getBoundingClientRect();
    return {row,fraction:Math.max(0,top-rect.top)/Math.max(1,rect.height),
      width:scroll.clientWidth,height:scroll.clientHeight};
  }
  function sync(){
    if(shell.hidden)return;
    // A scroll event can precede ResizeObserver when the old offset was
    // clamped. Restore here before deciding whether to resume following.
    if(reading?.row.parentNode===list&&
        (reading.width!==scroll.clientWidth||reading.height!==scroll.clientHeight)){
      const rect=reading.row.getBoundingClientRect();
      scroll.scrollTop+=rect.top-scroll.getBoundingClientRect().top+reading.fraction*rect.height;
    }
    scroll.toggleAttribute('data-scrolled',scroll.scrollTop>4);
    follow(bottom());
    if(!following)reading=bookmark();
  }
  function enlarge(on){
    shell.toggleAttribute('data-expanded',on);
    expand.setAttribute('aria-expanded',String(on));
    expand.title=on?'收起字幕':'展开字幕';
    expand.setAttribute('aria-label',expand.title);
    pin();sync();
  }
  scroll.addEventListener('scroll',sync,{passive:true});
  latest.onclick=()=>{
    follow(true);pin();
    scroll.focus({preventScroll:true});
  };
  expand.onclick=()=>enlarge(!shell.hasAttribute('data-expanded'));
  shell.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&shell.hasAttribute('data-expanded'))enlarge(false);
  });
  // Resizing the camera, switching orientation and changing the viewport can
  // all rewrap text without receiving another transcript event.
  if(window.ResizeObserver)new window.ResizeObserver(()=>{pin();sync();}).observe(scroll);

  function startRow(who,kind){
    const p=document.createElement('p'),label=document.createElement('b');
    const words=document.createElement('span'),time=document.createElement('time');
    label.textContent=who;label.title=who;time.textContent=el('clockText').textContent;
    p.dataset.speaker=who==='你'?'user':'astra';
    p.append(label,words,time);
    previous=tail;
    tail={who,kind,p,words,text:'',at:0,end:-1};
    if(window.AstraPet){
      if(previous&&Date.now()-previous.at>=4800)petRows.length=0;
      petRows.push(tail);
      if(petRows.length>8)petRows.shift();
    }
    return tail;
  }
  function write(row,text,end){
    // A wheel/touch update may be visible before the scroll event fires.
    if(following&&scroll.clientHeight&&!bottom())follow(false);
    row.text=text.trimStart();
    // Keep the original row for matching overlapping transcript fragments.
    row.words.textContent=convert&&!/[ぁ-んァ-ヿ]/u.test(row.text)?convert(row.text):row.text;
    if(!row.p.parentNode){
      list.append(row.p);
      // More than one row per second for a maximum-duration call.
      if(list.childElementCount>4096)list.firstElementChild.remove();
    }
    if(Number.isFinite(end))row.end=Math.max(row.end,end);
    if(row===tail)row.at=Date.now();
    if(window.AstraPet){
      const text=petRows.map(r=>r.who+'　'+r.words.textContent.trim()).join('\n');
      // Stay within the host's message limit without splitting a surrogate.
      window.AstraPet.caption(text.slice(-1024).replace(/^[\uDC00-\uDFFF]/,''));
    }
    if(following)pin();
    else if(bottom())follow(true);
    else latest.dataset.new='';
  }
  function clean(text){
    return typeof text==='string'&&text.length<=2048?text.replace(/[\r\n\t]+/g,' '):'';
  }
  // Native audio and the caller's side of the local voices arrive as deltas.
  function fragment(e){
    if(shell.hidden)return;
    const input=e.type==='session.input_transcript.delta';
    if(!input&&e.type!=='session.output_transcript.delta')return;
    const text=clean(e.delta);
    if(!text)return;
    const who=input?'你':companion();
    if(typeof e.event_id==='string'&&e.event_id&&e.event_id.length<=160){
      const id=who+e.event_id;
      if(seen.has(id))return;
      seen.add(id);
      if(seen.size>2048)seen.delete(seen.values().next().value);
    }
    const same=tail?.kind==='live'&&tail.who===who&&tail.text.length<220&&
      (Number.isFinite(e.start_ms)&&tail.end>=0?e.start_ms-tail.end<=1700:Date.now()-tail.at<=2300);
    if(!same){
      if(!text.trim())return;
      if(/^[\s。，！？、…,.!?;；]+$/u.test(text)){
        // A delayed full stop can cross the beginning of the other voice.
        if(previous?.who===who&&previous.kind==='live'&&Math.abs(e.start_ms-previous.end)<1000)
          write(previous,previous.text+text,e.end_ms);
        return;
      }
    }
    const row=same?tail:startRow(who,'live');
    write(row,row.text+text,e.end_ms);
  }
  // The speech gate can acknowledge a partial utterance that was already
  // painted over WebRTC. Its 'heard' field may only contain the last 110 chars.
  function confirm(text,end,interrupted,utterance){
    if(shell.hidden)return;
    text=clean(text).trim();
    if(!text)return;
    // Local ASR sends a revised question, even when the new clause took
    // seconds to say. Only the same turn can replace an earlier caption.
    if(Number.isSafeInteger(utterance)&&utterance>0){
      if(local&&utterance<local.id)return;
      if(local?.id!==utterance)local={id:utterance,row:startRow('你','local')};
      if(end<local.row.end||end===local.row.end&&text===local.row.text)return;
      return write(local.row,text,end);
    }
    if(!interrupted&&tail?.who==='你'&&tail.kind==='live'&&end-tail.end<=1700){
      const before=tail.text.trimEnd();
      if(before.endsWith(text)){tail.end=Math.max(tail.end,end);return;}
      // Merge a short overlapping confirmation without losing a long prefix.
      for(let n=Math.min(110,before.length,text.length);n>0;n--){
        if(before.endsWith(text.slice(0,n)))return write(tail,before+text.slice(n),end);
      }
      if(end===tail.end&&before.length<=110)return write(tail,text,end);
    }
    write(startRow('你','live'),text,end);
  }
  // A spoken clip and its later translation are one line. A converted reply
  // can also be revised while the next phrase is already being streamed.
  function phrase(id,text,revision=false){
    if(shell.hidden)return;
    text=clean(text);
    if(!text.trim())return;
    let row=segments.get(id);
    if(!row){
      if(revision)return;
      // Chinese speech can be rendered one clause at a time. Keep the
      // sentence together without losing the identity of either clip.
      const continuing=tail?.kind==='phrase'&&Date.now()-tail.at<6000&&
        tail.text.length<160&&/[，、：,;；:]\s*$/u.test(tail.text);
      row=continuing?tail:startRow(companion(),'phrase');
      row.parts??=new Map();
      segments.set(id,row);
      if(segments.size>8)segments.delete(segments.keys().next().value);
    }
    row.parts.set(id,text);
    write(row,[...row.parts.values()].join(''));
  }
  function liveText(){
    if(shell.hidden||!tail)return '';
    const line=row=>row.who+'　'+row.words.textContent.trim().slice(-140);
    if(previous&&tail.who!==previous.who&&tail.at-previous.at<4800)
      return line(previous)+'\n'+line(tail);
    return line(tail);
  }
  function resetStream(){
    tail=previous=local=null;seen.clear();segments.clear();petRows.length=0;
    window.AstraPet?.caption('');
  }
  function visible(on){
    if(shell.hidden===!on)return;
    shell.hidden=!on;
    if(!on){resetStream();enlarge(false);}
    follow(true);pin();
  }
  function clear(){
    visible(false);resetStream();list.replaceChildren();
    follow(true);
  }
  return {setChinese,fragment,confirm,phrase,liveText,resetStream,visible,clear};
};
