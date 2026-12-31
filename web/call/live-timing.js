'use strict';

// One report per call page. Retain only relative times, never a transcript,
// clip, companion ID, or wall-clock timestamp. No network or storage access.
window.AstraTiming=(()=>{
  const el=id=>document.getElementById(id);
  const now=()=>performance.now();
  const rows=[],packets=new Map();
  const sheet=el('timingSheet'),clock=el('clockBox'),badge=el('timingBadge');
  const seconds=ms=>(ms/1000).toFixed(2)+' 秒';
  const labels={pause:'静音断句',asr:'语音识别',view:'等候画面',model:'模型首段回复',
    prepare:'调度与准备',tts:'配音首包',whole:'首段配音',relay:'传输与排队',play:'缓冲到出声'};
  const liveLabels={input:'你的末段转写',reply:'她的首段转写',total:'她开始出声',gap:'转写到出声'};
  let enabled=false,local=false,ctx,watch,queued,callStart,latestValues;
  function summary(){
    const total=rows.reduce((n,r)=>n+r.total,0);
    let text=enabled?'等她回答第一句…':'没有可统计的回复';
    if(rows.length){
      text=rows.length+' 轮　平均开口 '+seconds(total/rows.length)+'　最快 '+seconds(Math.min(...rows.map(r=>r.total)));
      if(!local){
        const matched=rows.filter(r=>r.reply!=null);
        if(matched.length)text+='\n平均首段转写 '+seconds(matched.reduce((n,r)=>n+r.reply,0)/matched.length)+
          '（'+matched.length+' 轮）';
      }
    }
    el('timingSummary').textContent=text;
    el('timingSave').hidden=!rows.length;
  }
  function save(){
    const columns=local?Object.values(labels):['接通后说完时间','接通后用户末段转写到达','接通后回复首段转写到达',
      '说完到用户末段转写','说完到回复首段转写','回复首段转写到出声'];
    const header=['轮次','接通后开口时间 (ms)','回复延迟 (ms)',...columns.map(name=>name+' (ms)')];
    const data=rows.map((r,i)=>{
      const end=r.at-r.total;
      const values=local?Object.keys(labels).map(k=>r[k]):
        [end,end+r.input,r.reply==null?'':end+r.reply,r.input,r.reply,r.gap];
      return [i+1,r.at,r.total,...values].join(',');
    });
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob(['\ufeff'+[header.join(','),...data].join('\r\n')],{type:'text/csv;charset=utf-8'}));
    a.download='DragonBot-'+(local?'回复计时':'Live延迟估算')+'.csv';
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  function liveValues(row){
    const received='转写 '+(row.reply==null?'—':seconds(row.reply));
    const audible='开口 '+seconds(row.total);
    latestValues.head.textContent=received+' · '+audible;
    const prefix=document.createElement('span');
    prefix.textContent=received+' · ';
    badge.textContent=audible;badge.prepend(prefix);
    for(const key of Object.keys(liveLabels)){
      const n=row[key];
      latestValues[key].textContent=n==null?'—':n>=0?n+' ms':
        (key==='gap'?'出声早于转写 ':'说完前 ')+(-n)+' ms';
    }
  }
  function add(row){
    rows.push(row);
    const item=document.createElement('details'),title=document.createElement('summary');
    title.textContent='第 '+rows.length+' 轮';
    const time=document.createElement('b');
    if(local){
      badge.textContent='回复 '+seconds(row.total);
      time.textContent=seconds(row.total);
    }else latestValues={head:time};
    title.append(time);item.append(title);
    item.open=rows.length===1||!sheet.open;
    if(!sheet.open&&el('timingList').firstElementChild)el('timingList').firstElementChild.open=false;
    for(const [key,name] of Object.entries(local?labels:liveLabels)){
      if(local&&row[key]===undefined)continue;
      const line=document.createElement('div'),ms=document.createElement('span');
      if(local)ms.textContent=row[key]+' ms';
      else latestValues[key]=ms;
      line.textContent=name;line.append(ms);item.append(line);
    }
    if(!local)liveValues(row);
    el('timingList').prepend(item);
    summary();
  }
  function cancel(){
    if(!queued)return;
    const {timer,due,row}=queued;
    clearTimeout(timer);queued=null;
    if(now()>=due)add(row);
  }
  function record(due,from,parts={}){
    if(!(due>=from))return;
    const row={at:Math.round(due-callStart),total:Math.round(due-from),...parts};
    if(row.reply!=null)row.gap=row.total-row.reply;
    if(due<=now()){add(row);return row;}
    // If a clip is interrupted during its silent lead-in, it never answered.
    cancel();
    const submit=()=>{
      if(ctx?.state!=='running'){queued=null;return;}
      if(now()<due){queued.timer=setTimeout(submit,Math.max(1,due-now()));return;}
      queued=null;add(row);
    };
    queued={timer:setTimeout(submit,due-now()),row,due};
    return row;
  }
  // Use the playback device's timeline when available. Do not add output
  // latency twice. The fallback is an estimate from the scheduled start.
  function playback(start){
    const position=ctx.getOutputTimestamp?.();
    const at=now(),delta=(start-ctx.currentTime)*1000;
    if(position?.performanceTime>0&&position.contextTime>0){
      const stamp=position.performanceTime+(start-position.contextTime)*1000;
      if(stamp>=at-10&&stamp<at+delta+2000)return Math.max(at,stamp);
    }
    return at+Math.max(0,delta)+1000*((ctx.baseLatency||0)+(ctx.outputLatency||0));
  }
  // The first packet can contain padding or be wholly silent. Check the
  // already-decoded buffer in 5 ms windows, and count only the first hit.
  function onset(buffer){
    const wave=buffer.getChannelData(0),step=Math.max(1,Math.round(buffer.sampleRate*.005));
    for(let i=0;i<wave.length;i+=step){
      const end=Math.min(wave.length,i+step);
      let power=0;
      for(let j=i;j<end;j++)power+=wave[j]*wave[j];
      if(power>(end-i)*.00001)return i/buffer.sampleRate;
    }
    return null;
  }
  function boundary(seq,pause,end){
    if(!enabled||!local)return;
    packets.set(seq,{pause,end});
    // Noise, failed requests and superseded utterances never have a clip.
    if(packets.size>16)packets.delete(packets.keys().next().value);
  }
  function arrived(seq){
    const packet=packets.get(seq);
    if(packet)packet.received??=now();
  }
  function scheduled(m,start,buf){
    if(!enabled||m.topic||m.end<0)return;
    const stats=m.timing,p=packets.get(stats?.seq);
    if(local?!p||p.received==null:!watch?.waiting())return;
    const offset=onset(buf);
    if(offset==null)return;
    const due=playback(start+offset);
    if(!local)return watch.answer(due);
    packets.delete(stats.seq);
    // Subtract elapsed intervals only. Browser and host need not share clocks.
    const ms=n=>Math.max(0,Math.round(n));
    const parts={pause:p.pause,asr:ms(stats.asrMs),
      prepare:ms(stats.hostMs-stats.asrMs-(stats.viewMs??0)-(stats.modelMs??0)-stats.ttsMs),
      [m.type==='pcm'?'tts':'whole']:ms(stats.ttsMs),
      relay:ms(p.received-p.end-stats.hostMs),play:ms(due-p.received)};
    if(stats.viewMs!=null)parts.view=ms(stats.viewMs);
    if(stats.modelMs!=null)parts.model=ms(stats.modelMs);
    record(due,p.end-p.pause,parts);
  }

  // All Live milestones use this page's clock. The latest input delta
  // corroborates mic activity; only the first reply delta marks text arrival.
  function liveMeter(stream,speaker){
    const mic=window.AstraLevel(ctx,stream);
    let output,remote,micHits=0,lastMic=-Infinity,heard=-Infinity,lastTick=now(),loud=false;
    let firstReply,late;
    function clear(){lastMic=heard=-Infinity;micHits=0;firstReply=late=null;}
    function waiting(){
      return Number.isFinite(lastMic)&&Math.abs(heard-lastMic)<4000&&now()-lastMic<30000;
    }
    function reply(){
      const t=now();
      // WebRTC audio and data travel separately. Only backfill the last
      // answer before new speech, and never delay its display for text.
      if(late){
        const {row,from,due}=late;
        late=null;
        if(t-due>4000||(rows.at(-1)!==row&&queued?.row!==row))return;
        row.reply=Math.round(t-from);
        row.gap=row.total-row.reply;
        if(rows.at(-1)===row){liveValues(row);summary();}
      }else if(t-lastMic<30000)firstReply??=t;
    }
    function answer(at){
      // A short pause within the same native answer need not end the
      // backfill window. New mic activity or a new input already ends it.
      if(!waiting()||at<lastMic){if(!late)clear();return;}
      const from=lastMic;
      const parts={input:Math.round(heard-from)};
      if(firstReply!=null)parts.reply=Math.round(firstReply-from);
      const row=record(at,from,parts);
      clear();
      if(row&&row.reply==null)late={row,from,due:at};
    }
    const timer=setInterval(()=>{
      const t=now();
      if(t-lastTick>250)clear();
      lastTick=t;
      if(remote!==speaker.srcObject){
        output?.close();remote=speaker.srcObject;output=window.AstraLevel(ctx,remote);
        loud=false;
      }
      const talking=!speaker.paused&&!speaker.muted&&output?.audible();
      micHits=mic?.audible()?micHits+1:0;
      if(micHits===2){
        late=null;
        // If the caller interrupts while the first clip is still rendering,
        // neither that reply nor its preceding input belongs to the new turn.
        if(firstReply!=null&&heard<=firstReply)heard=-Infinity;
        firstReply=null;
      }
      if(micHits>=2)lastMic=t;
      if(talking&&!loud)answer(t);
      loud=!!talking;
    },32);
    return {answer,waiting,clear,reply,heard(){late=null;heard=now();},
      close(){clearInterval(timer);mic?.close();output?.close();}};
  }
  function begin(audio,isLocal,stream,speaker){
    enabled=true;local=isLocal;ctx=audio;callStart=now();
    if(!local)watch=liveMeter(stream,speaker);
    clock.disabled=false;clock.setAttribute('aria-haspopup','dialog');
    clock.title='查看性能计时';
    badge.hidden=false;badge.textContent='性能计时';
    el('timingNote').textContent=(local?
      '从最后一段语音结束算到首个有声片段预计播放。模型计到首段台词可配音，未分段时计到完整回复。流式配音计首包，整段配音计合成完成。调度与准备含记忆检索等，传输与排队为两端差值。':
      'GPT-Live 从你说完起算。转写按本页收到文字计时，出声按首个有声片段估算。原声可能早于转写，— 表示未匹配。抢话、噪声或后台限速会影响精度。')+
      ' 仅在本页保留计时数据，关闭后清空。';
    summary();
  }
  function finish(){
    if(!enabled)return;
    cancel();enabled=false;watch?.close();watch=ctx=null;packets.clear();
    el('timingReport').hidden=false;
    summary();
  }
  clock.onclick=el('timingReport').onclick=()=>sheet.showModal();
  el('timingClose').onclick=()=>sheet.close();
  el('timingSave').onclick=save;
  return {begin,finish,boundary,arrived,scheduled,cancel,get enabled(){return enabled;},
    transcript(){watch?.heard();},reply(){watch?.reply();},aside(){watch?.clear();},
    converted(start){if(watch?.waiting())watch.answer(playback(start));}};
})();
