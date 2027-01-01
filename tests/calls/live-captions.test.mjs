import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {chineseFor} from '../../src/chinese.mjs';

function page(chinese,pet){
  const element=()=>({
    children:[],dataset:{},attrs:{},textContent:'',
    append(...kids){for(const k of kids){k.parentNode=this;this.children.push(k);}},
    replaceChildren(){this.children=[];},
    remove(){this.parentNode.children.shift();this.parentNode=null;},
    get childElementCount(){return this.children.length;},
    get firstElementChild(){return this.children[0];},
    toggleAttribute(key,v){if(v)this.attrs[key]='';else delete this.attrs[key];},
    hasAttribute(key){return key in this.attrs;},setAttribute(key,v){this.attrs[key]=v;},
    addEventListener(key,fn){this['on'+key]=fn;},focus(){}
  });
  const ui={},el=id=>ui[id]??=element();
  const shell=el('captions'),scroll=el('captionScroll'),list=el('captionText');
  const latest=el('captionLatest'),expand=el('captionExpand');
  shell.hidden=true;
  el('clockText').textContent='01:22';
  let top=0,line=20,resize;
  scroll.getBoundingClientRect=()=>({top:0});
  Object.defineProperties(scroll,{
    clientWidth:{get:()=>line===20?600:340},
    clientHeight:{get:()=>shell.hasAttribute('data-expanded')?100:40},
    scrollHeight:{get:()=>Math.max(scroll.clientHeight,list.children.length*line)},
    scrollTop:{get:()=>top,set:y=>{top=Math.max(0,Math.min(y,scroll.scrollHeight-scroll.clientHeight));}}
  });
  const window={ResizeObserver:class{
    constructor(fn){resize=fn;}
    observe(target){assert.equal(target,scroll);}
  }};
  const document={getElementById:el,createElement(tag){
    const node=element();
    if(tag==='p')node.getBoundingClientRect=()=>{
      const y=list.children.indexOf(node)*line-top;
      return {top:y,bottom:y+line,height:line};
    };
    return node;
  }};
  if(pet)window.AstraPet=pet;
  if(chinese)runInNewContext(chinese.browser.toString(),window);
  runInNewContext(readFileSync(new URL('../../web/call/live-captions.js',import.meta.url),'utf8'),{window,document});
  const cc=window.AstraCaptions();
  if(chinese)cc.setChinese(chinese.options);
  const send=(input,text,n,id=String(n))=>cc.fragment({type:'session.'+(input?'input':'output')+'_transcript.delta',
    delta:text,event_id:id,start_ms:n,end_ms:n+100});
  const rows=()=>list.children.map(p=>p.children.map(k=>k.textContent));
  cc.visible(true);
  return {cc,send,scroll,latest,expand,shell,rows,reflow(height){line=height;resize();}};
}

test('script follows the companion on both sides without breaking raw partial matches or Japanese speech',()=>{
  const {cc,send,rows}=page(chineseFor({id:'astra'}));
  send(true,'头',0);send(true,'发变长了，hello',120);
  cc.confirm('发变长了，hello',220);
  cc.phrase('a','髪が綺麗ですね。');
  assert.equal(rows()[1][1],'髪が綺麗ですね。');
  cc.phrase('a','头发真漂亮。',true);
  assert.deepEqual(rows().map(r=>r[1]),['頭髮變長了，hello','頭髮真漂亮。']);
  assert.equal(cc.liveText(),'你　頭髮變長了，hello\nAstra　頭髮真漂亮。');
  const fish=page(chineseFor({promptPreset:'whale'}));
  fish.cc.confirm('我講廣東話，OK？',110,false,1);
  fish.cc.phrase('b','聽到了。');
  assert.deepEqual(fish.rows().map(r=>r[1]),['我讲广东话，OK？','听到了。']);
});
test('floating pet captions follow the companion script after recognition and translation corrections',()=>{
  for(const [profile,raw,expected] of [[{id:'astra'},'头发','頭髮'],[{promptPreset:'whale'},'頭髮','头发']]){
    let text;
    const {cc}=page(chineseFor(profile),{caption:value=>{text=value;}});
    cc.confirm('hi',100,false,1);
    cc.confirm(raw,200,false,1);
    cc.phrase('reply','髪ですね。');
    assert.equal(text,'你　'+expected+'\nAstra　髪ですね。');
    cc.phrase('reply',raw,true);
    assert.equal(text,'你　'+expected+'\nAstra　'+expected);
  }
});

test('moving captions between the bottom and sidebar preserves the sentence being read or follows live',()=>{
  const {scroll,send,latest,reflow}=page();
  for(let i=0;i<40;i++)send(i%2===0,'句'+i,i*300);
  reflow(80);assert.equal(scroll.scrollTop,3160);
  scroll.scrollTop=1700;scroll.onscroll(); // a quarter of the way through row 22
  assert(!latest.hidden);
  reflow(20);assert.equal(scroll.scrollTop,425);
  send(true,'新的一句',13000);
  reflow(80);assert.equal(scroll.scrollTop,1700);
  assert(!latest.hidden);
  latest.onclick();reflow(20);
  assert(latest.hidden);assert.equal(scroll.scrollTop,780);
});
test('a paused local utterance revises its row even after a long gap, but a new turn may repeat it',()=>{
  const {cc,rows}=page();
  const first='呃，那个什么。',whole=first+'我想测试一下延迟。';
  cc.confirm(first,19000,false,1);
  cc.confirm(whole,21300,false,1);
  cc.confirm(whole,21300,false,1);
  cc.confirm(first,19000,false,1);
  assert.deepEqual(rows().map(r=>r[1]),[whole]);
  assert.equal(cc.liveText(),'你　'+whole);
  cc.confirm(whole,21800,true,2);
  cc.confirm(whole,21300,false,1);
  assert.deepEqual(rows().map(r=>r[1]),[whole,whole]);
  cc.clear();cc.visible(true);
  cc.confirm(first,1000,false,1);
  cc.confirm(first+'后续内容'.repeat(60),5500,false,1);
  assert.deepEqual(rows().map(r=>r[1]),[first+'后续内容'.repeat(60)]);
});
test('live fragments keep the beginning of a long turn, deduplicate events and correct delayed punctuation',()=>{
  const {cc,send,rows}=page();
  const initial='之前说到'.repeat(38);
  send(true,initial,0);send(true,initial,0);
  send(true,'这里',200);
  cc.confirm((initial+'这里').slice(-110),300);
  cc.confirm('这里结束',430);
  send(false,'明白',520);
  send(true,'。',560);
  send(false,'了。',590);
  send(false,'下一句',3600);
  assert.deepEqual(rows(),[
    ['你',initial+'这里结束。','01:22'],['Astra','明白了。','01:22'],['Astra','下一句','01:22']
  ]);
  assert.equal(cc.liveText(),'Astra　下一句');
});
test('scrollback stays put through new speech, expansion and late translations. Recording uses live words',()=>{
  const {cc,scroll,send,latest,expand,shell,rows}=page();
  for(let i=0;i<12;i++)send(i%2===0,'句'+i,i*300);
  assert.equal(scroll.scrollTop,200);
  scroll.scrollTop=20; // Incoming audio can beat the queued scroll event.
  cc.phrase('clip','見つかった。');
  assert.equal(scroll.scrollTop,20);
  assert(!latest.hidden);
  expand.onclick();assert(shell.hasAttribute('data-expanded'));
  cc.phrase('next','我还没说完。');
  cc.phrase('clip','被发现了。',true);
  assert.deepEqual(rows().slice(-2).map(r=>r[1]),['被发现了。','我还没说完。']);
  assert.equal(scroll.scrollTop,20);
  assert.equal(cc.liveText(),'Astra　我还没说完。');
  assert('new' in latest.dataset);
  latest.onclick();assert.equal(scroll.scrollTop,180);
  assert(latest.hidden);
  shell.onkeydown({key:'Escape'});assert.equal(scroll.scrollTop,240);
  scroll.scrollTop=0;scroll.onscroll();assert(!latest.hidden);
  scroll.scrollTop=scroll.scrollHeight;scroll.onscroll();
  send(true,'最后',6000);assert(latest.hidden);assert.equal(scroll.scrollTop,260);
  assert.equal(cc.liveText(),'Astra　我还没说完。\n你　最后');
});
test('TTS clauses and VC updates are revised in place, new caller turns split even during playback',()=>{
  const {cc,send,rows}=page();
  send(true,'第一个',100);
  cc.phrase('a','这个嘛，');cc.phrase('b','我知道。');
  cc.confirm('等等。',730,true);
  cc.phrase(1,'雪');cc.phrase(1,'雪だ。');
  cc.phrase(2,'きれい。');cc.phrase(1,'下雪了。',true);
  cc.phrase('never-played','不应显示',true);
  assert.deepEqual(rows().map(r=>r[1]),['第一个','这个嘛，我知道。','等等。','下雪了。','きれい。']);
  assert.equal(cc.liveText(),'Astra　きれい。');
});
test('hide suspends history, source changes keep it, and ending clears the entire view',()=>{
  const {cc,send,rows,shell}=page();
  send(false,'<b>按文字展示</b>',0);cc.resetStream();
  cc.phrase(1,'一。');cc.visible(false);
  send(true,'隐藏',500);cc.phrase(2,'隐藏');cc.confirm('隐藏',600,true);
  assert.equal(cc.liveText(),'');
  cc.visible(true);cc.phrase(1,'迟到的翻译',true);
  assert.equal(cc.liveText(),'');
  assert.deepEqual(rows().map(r=>r[1]),['<b>按文字展示</b>','一。']);
  for(let n=0;n<4100;n++)send(n%2===0,'第'+n,n*200);
  assert.equal(rows().length,4096);
  assert.equal(rows().at(-1)[1],'第4099');
  cc.clear();assert(shell.hidden);assert.deepEqual(rows(),[]);
  assert.equal(cc.liveText(),'');
});
