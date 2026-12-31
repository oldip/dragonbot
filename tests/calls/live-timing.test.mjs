import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../../web/call/live-timing.js',import.meta.url),'utf8');
const client=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
const eventCode=client.slice(client.indexOf('function onEvent('),client.indexOf('async function ice('));
function setup(local){
  let t=0,timer,tick,csv;
  const controls=new Map(),node=()=>({children:[],append(child){this.children.push(child);},
    prepend(child){this.children.unshift(child);},setAttribute(){},click(){}});
  function get(id){
    if(!controls.has(id))controls.set(id,node());
    return controls.get(id);
  }
  const mic={},speaker={srcObject:{}};
  const env={window:{AstraLevel:(_,s)=>s&&({audible:()=>s.on,close(){}})},
    document:{getElementById:get,createElement:node},Blob,
    URL:{createObjectURL(blob){csv=blob;return 'blob:local';}},performance:{now:()=>t},
    setTimeout(fn,ms){timer={fn,at:t+ms};return 1;},clearTimeout(){timer=null;},
    setInterval(fn){tick=fn;return 2;},clearInterval(){tick=null;}};
  runInNewContext(source,env);
  const timing=env.window.AstraTiming;
  assert(!timing.enabled);
  const audio={currentTime:1,state:'running'};
  timing.begin(audio,local,mic,speaker);
  const page={window:env.window,captions:false,subscription:false,muted:false,hybrid:false,liveLocal:false,
    started:0,transcriptSeq:0,sightJob:null,actor:null,converted:false,remoteLevel:null,mode:()=>'active',
    topics:{hear(){},speaking(){},caller(){},tick(){}},caller(){}};
  runInNewContext(eventCode,page);
  return {timing,rows:get('timingList').children,mic,speaker,audio,get,page,
    event(type,delta){
      page.onEvent({data:JSON.stringify({type,delta,start_ms:80000,end_ms:81000})});
    },
    csv(){get('timingSave').onclick();return csv.text();},
    at(time){t=time;tick?.();if(timer?.at<=time){const fn=timer.fn;timer=null;fn();}}};
}
const buffer=(quiet=0)=>({sampleRate:24000,getChannelData(){
  return new Float32Array(2400).fill(.16,quiet*24);
}});
const clip={type:'pcm',end:800,zh:'不该导出',timing:{seq:2,asrMs:115,modelMs:240,viewMs:390,ttsMs:230,hostMs:1020}};

test('only the matched first audible buffer counts, with no repeated chunks or cross-clock timestamps',async()=>{
  const {timing,at,rows,csv,get}=setup(true);
  timing.boundary(1,600,900);timing.boundary(2,600,1400);
  at(2510);timing.arrived(2);
  at(2660);timing.arrived(2);
  for(const m of [{end:-1},{...clip,topic:'aside'},{type:'pcm',id:'stale'}])timing.scheduled(m,1,buffer());
  timing.scheduled(clip,1,buffer(100));assert.equal(rows.length,0);
  timing.scheduled(clip,1.1,buffer(20));timing.scheduled(clip,1.2,buffer());
  at(2779);assert.equal(rows.length,0);
  at(2781);assert.equal(rows.length,1);
  timing.finish();assert(!timing.enabled);assert.equal(get('timingReport').hidden,false);
  const text=await csv();
  assert.match(text,/1,2780,1980,600,115,390,240,45,230,,90,270/);
  assert.doesNotMatch(text,/不该导出|topic|seq|stale/);
});
test('a skipped clip with a silent lead-in is omitted, including on hangup',()=>{
  const {timing,at,rows}=setup(true);
  for(let seq=1;seq<=2;seq++){
    timing.boundary(seq,600,1300*seq);
    at(1300*seq+1200);timing.arrived(seq);
    timing.scheduled({...clip,timing:{...clip.timing,seq}},1,buffer(65));
    if(seq===1)timing.cancel();else timing.finish();
  }
  at(5000);assert.equal(rows.length,0);
});
test('Live estimates a reply once, suppresses greeting and topic, and releases meters at hangup',async()=>{
  const {timing,at,rows,mic,speaker,csv}=setup(false);
  const output=speaker.srcObject;
  output.on=true;at(50);output.on=false;at(100);
  const input=start=>{
    mic.on=true;at(start);at(start+32);timing.transcript();mic.on=false;at(start+64);
  };
  input(200);timing.aside();output.on=true;at(300);
  assert.equal(rows.length,0);output.on=false;at(350);
  input(400);at(600);at(800);output.on=true;at(932);at(964);output.on=false;at(1000);
  assert.equal(rows.length,1);timing.finish();assert.match(await csv(),/1,932,500/);
  input(1200);output.on=true;at(1400);assert.equal(rows.length,1);
});

const input='session.input_transcript.delta',output='session.output_transcript.delta';
function speak(f,start=100){
  f.mic.on=true;f.at(start);f.at(start+32);
  f.mic.on=false;f.at(start+64);
  f.event(input,'还记得那天');
}
function field(row,label){
  return row.children.find(c=>c.textContent===label)?.children[0].textContent;
}
test('Live measures the last input and first reply on the page clock with captions off, including a silent TTS prefix',async()=>{
  const f=setup(false);
  const {page,event,at,timing,rows,csv,get}=f;
  page.liveLocal=page.hybrid=true;
  speak(f);
  at(211);event(input,'的月亮吗？');
  at(246);event(output,'…');event(output,'  ');
  at(332);event(output,'记得呀，');
  at(412);event(output,'这次可别翻面了。');
  timing.scheduled({type:'pcm',end:81000},1,buffer(100));
  at(512);timing.scheduled({type:'pcm',end:81000},1.1,buffer(20));
  at(631);assert.equal(rows.length,0);
  at(633);assert.equal(rows.length,1);
  timing.scheduled({type:'pcm',end:81000},1,buffer());
  assert.equal(rows.length,1);
  assert.equal(field(rows[0],'你的末段转写'),'79 ms');
  assert.equal(field(rows[0],'她的首段转写'),'200 ms');
  assert.equal(field(rows[0],'她开始出声'),'500 ms');
  assert.equal(rows[0].children[0].children[0].textContent,'转写 0.20 秒 · 开口 0.50 秒');
  assert.equal(field(rows[0],'转写到出声'),'300 ms');
  assert.match(get('timingSummary').textContent,/平均首段转写 0\.20 秒/);
  timing.finish();
  const text=await csv();
  assert.match(text,/接通后回复首段转写到达 \(ms\)/);
  assert.match(text,/1,632,500,132,211,332,79,200,300$/);
  assert.doesNotMatch(text,/月亮|翻面|81000|80000/);
});
test('native audio may precede the first subscription text, which updates the same row only once',async()=>{
  const f=setup(false);
  const {at,page,event,rows,speaker,csv,get}=f;
  page.subscription=true;
  f.mic.on=true;at(100);at(132);
  event('input_transcript.added','我拍清楚了');
  at(164);f.mic.on=false;at(196);
  speaker.srcObject.on=true;at(320);
  assert.equal(field(rows[0],'你的末段转写'),'说完前 32 ms');
  assert.equal(field(rows[0],'她的首段转写'),'—');
  assert.doesNotMatch(get('timingSummary').textContent,/平均首段转写/);
  speaker.srcObject.on=false;at(352);speaker.srcObject.on=true;at(425);
  at(460);page.onEvent({data:JSON.stringify({type:'output_transcript.added',item:{text:'让我看看。'}})});
  at(530);event('output_transcript.added','拍得挺好。');
  assert.equal(rows.length,1);
  assert.equal(field(rows[0],'她的首段转写'),'296 ms');
  assert.equal(rows[0].children[0].children[0].textContent,'转写 0.30 秒 · 开口 0.16 秒');
  assert.equal(field(rows[0],'转写到出声'),'出声早于转写 140 ms');
  assert.match(await csv(),/1,320,156,164,132,460,-32,296,-140$/);
});
test('Live excludes missing transcripts from averages and never fills a prior row after a new turn or hangup',async()=>{
  const f=setup(false);
  const {at,event,rows,speaker,csv,timing,get}=f;
  speak(f);speaker.srcObject.on=true;at(300);
  speaker.srcObject.on=false;at(355);
  speak(f,400);at(532);event(output,'是月亮。');
  at(632);timing.converted(1);at(700);
  speak(f,800);at(912);timing.converted(1);
  timing.finish();at(960);event(output,'太晚了');
  assert.equal(rows.length,3);
  assert.match(get('timingSummary').textContent,/平均首段转写 0\.10 秒（1 轮）/);
  const lines=(await csv()).split('\r\n');
  assert.equal(lines[1],'1,300,168,132,164,,32,,');
  assert.equal(lines[2],'2,632,200,432,464,532,32,100,100');
  assert.equal(lines[3],'3,912,80,832,864,,32,,');
});
test('Live matches text received during a scheduled clip’s silent prefix without announcing playback early',async()=>{
  const f=setup(false);
  const {at,event,rows,timing,page,csv,audio}=f;
  page.liveLocal=page.hybrid=true;
  audio.outputLatency=.025;
  speak(f);
  at(260);timing.scheduled({type:'speak',end:81000},1.1,buffer(40));
  at(316);event(output,'我看到啦。');
  at(420);assert.equal(rows.length,0);
  at(426);assert.equal(rows.length,1);
  assert.equal(field(rows[0],'转写到出声'),'109 ms');
  assert.match(await csv(),/1,425,293,132,164,316,32,184,109$/);
});
test('unrelated text several seconds later cannot change a native reply with no transcript',async()=>{
  const f=setup(false);
  speak(f);f.speaker.srcObject.on=true;f.at(300);f.speaker.srcObject.on=false;
  for(let t=400;t<=4400;t+=100)f.at(t);
  f.event(output,'对了…');
  assert.equal(field(f.rows[0],'她的首段转写'),'—');
  assert.match(await f.csv(),/1,300,168,132,164,,32,,$/);
});
test('Live does not borrow an interrupted, unsolicited or muted transcript for the next answer',async()=>{
  const f=setup(false);
  const {at,event,rows,timing,page,csv}=f;
  event(output,'你好呀。');speak(f);
  at(218);event(output,'原来是…');
  at(300);timing.scheduled({type:'speak',end:81000},1.2,buffer(80));
  at(380);timing.cancel();timing.aside();
  event(output,'主动搭话。');
  page.muted=true;speak(f,430);at(540);timing.converted(1);
  assert.equal(rows.length,0);
  page.muted=false;speak(f,600);at(760);event(output,'等一下');
  speak(f,800);at(960);event(output,'还是说上次的月亮吧。');
  at(1010);timing.converted(1);
  assert.equal(rows.length,1);
  assert.match(await csv(),/1,1010,178,832,864,960,32,128,50$/);
});
