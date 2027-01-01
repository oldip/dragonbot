import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {initial} from '../../src/memory/memory.mjs';
import {importMemory} from '../../src/memory/import.mjs';
import {createRecall} from '../../src/memory/recall.mjs';
import {openVault} from '../../src/memory/vault.mjs';
import {testWithBge} from '../support/bge.mjs';

const time=Date.now();
const sample=()=>({
  ...initial(time),notes:[{text:'爱听室内乐',pinned:false},{text:'喜欢星空',pinned:true}],
  turns:[{user:'今天去哪？',assistant:'去看流星。'},{user:'还有呢？',assistant:'野餐。'}],
  digest:{text:'上次去看了展览',turns:11,passes:2},
  callSummary:{text:'一起走过海边的天桥',turns:4,at:time},
  previous:'今天天气真好。',lastPush:time,waiting:true,privateSetting:'hidden-value'
});
function setup(seed=sample(),options={}){
  let disk=structuredClone(seed),fail=false,voice,nextId=0;
  const reports=[],sent=[],sources=[],state={phase:'idle',stop(){}};
  const store={load:()=>structuredClone(disk),save(d){if(fail)throw Error('disk full');disk=structuredClone(d);}};
  const bot=createDialogue({owner:'one',now:()=>time,openStorage:()=>store,
    voiceFactory:api=>{voice=api;return state;},
    ask:async()=>({out:'好的。'}),pause:async()=>{},send:async(_,text)=>sent.push(text),
    publishSources:x=>sources.push(x),report:(phase,stats)=>reports.push({phase,...stats}),
    recall:createRecall({loadEncoder:async()=>{throw Error('local fallback');}}),...options});
  bot.ready();
  function list(section,extra={}){return bot.editMemory({section,action:'list',...extra});}
  function change(view,action,id,fields={}){
    const {section,revision,page}=view;
    return bot.editMemory({section,revision,page,action,id,...fields});
  }
  function incoming(content){
    const messageId=String(++nextId);
    return bot.handle({kind:'c2c',author:{id:'one'},content,messageId,
      replyTarget:{scope:'c2c',targetId:'one',msgId:messageId}});
  }
  return {bot,list,change,incoming,voice,state,reports,sent,sources,saved:()=>disk,fail:value=>{fail=value;}};
}

test('the desktop receives one page of whitelisted content, newest first, with literal Unicode search',()=>{
  const d=sample();
  d.notes.push(...Array.from({length:12},(_,i)=>({text:'灯塔 '+i,pinned:false,metadata:'hidden-value'})));
  d.turns.push({user:'ＡＢＣ',assistant:'特殊符号 [.*] 🐉',other:'hidden-value'});
  const w=setup(d);
  const first=w.list('notes');
  assert.equal(first.result,'ok');
  assert.equal(first.items.length,6);assert.equal(first.total,14);assert.equal(first.pages,3);
  assert.deepEqual(first.items[0],{id:'14',text:'灯塔 11',pinned:false});
  assert.deepEqual(w.list('notes',{page:99}).items.map(r=>r.id),['2','1']);
  assert.equal(w.list('turns',{query:'abc'}).items[0].id,'3');
  assert.equal(w.list('turns',{query:'[.*]'}).filtered,1);
  assert.equal(w.list('notes',{query:'不存在'}).items.length,0);
  for(const section of ['notes','turns','summaries'])assert.doesNotMatch(JSON.stringify(w.list(section)),/hidden-value|vectorIndex|followUps/);
  for(const p of [{section:'__proto__'},{page:-1},{query:'测'.repeat(101)},{action:'clear'}]){
    assert.equal(w.list('notes',p).result,'invalid');
  }
  assert.deepEqual(w.sent,[]);
});

test('a note edit replaces stale vectors; pin, add, and targeted delete leave history and follow-ups alone',async()=>{
  const seed=sample(),calls=[];
  const recall=createRecall({loadEncoder:async()=>async texts=>{
    calls.push(...texts);return texts.map(()=>Float32Array.of(1,...Array(511).fill(0)));
  }});
  await recall.sync(seed);
  const w=setup(seed,{recall});
  const baseline=w.saved();
  assert.equal(Object.keys(baseline.vectorIndex.rows).length,2);
  let view=w.change(w.list('notes'),'save','1',{text:' 最喜欢  古典音乐 ',pinned:true});
  assert.equal(view.selected,'1');
  assert.deepEqual(w.saved().notes[0],{text:'最喜欢 古典音乐',pinned:true});
  assert.equal(Object.keys(w.saved().vectorIndex.rows).length,1);
  calls.length=0;
  await w.voice.readContext();
  assert.ok(calls.includes('最喜欢 古典音乐'));assert.ok(!calls.includes('爱听室内乐'));
  view=w.change(view,'add','',{text:'喜欢小猫',pinned:false});
  assert.equal(view.items[0].id,'3');
  assert.equal(w.change(view,'add','',{text:'我喜欢小猫。',pinned:true}).result,'duplicate');
  view=w.change(view,'delete','2');
  assert.equal(view.total,2);
  assert.deepEqual(w.saved().notes.map(r=>r.text),['最喜欢 古典音乐','喜欢小猫']);
  for(const key of ['turns','digest','callSummary','previous','waiting','followUps','privateSetting']){
    assert.deepEqual(w.saved()[key],baseline[key]);
  }
  assert.deepEqual(w.sent,[]);assert.deepEqual(w.sources,[]);
  assert.doesNotMatch(JSON.stringify(w.reports),/古典音乐|喜欢小猫|星空|流星|hidden-value/);
});

test('both halves of a turn and the saved summaries feed the next call and survive encrypted restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'astra-memory-editor-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const key=randomBytes(32),vault=openVault(dir,key,'demo','one');
  vault.save(sample());
  const options={openStorage:()=>vault};
  const w=setup(null,options);
  const turn={user:'晚饭后去散步 🌠\r\n带伞吧',assistant:'傘を持っていくね！'};
  let view=w.change(w.list('turns'),'save','2',turn);
  assert.equal(view.result,'ok');
  view=w.change(view,'delete','1');
  assert.equal(view.total,1);
  assert.equal(w.reports.at(-1).turns,1);
  view=w.change(w.list('summaries'),'save','digest',{text:'早期去过小剧场。',turns:9,passes:1});
  view=w.change(view,'save','callSummary',{text:'约好下周看星星。',at:100});
  view=w.change(view,'save','previous',{text:'记得带围巾。'});
  assert.equal(view.result,'ok');
  const fresh=setup(null,options);
  for(const host of [w,fresh]){
    const ctx=await host.voice.readContext();
    assert.deepEqual(ctx.turns,[{user:turn.user.replace('\r\n','\n'),assistant:turn.assistant}]);
    assert.equal(ctx.digest,'早期去过小剧场。');
    assert.match(ctx.callSummary,/约好下周看星星/);
    assert.equal(ctx.previous,'记得带围巾。');
    assert.deepEqual(host.sent,[]);
  }
  const loaded=vault.load();
  assert.deepEqual(loaded.digest,{...sample().digest,text:'早期去过小剧场。'});
  assert.deepEqual(loaded.callSummary,{...sample().callSummary,text:'约好下周看星星。'});
  const files=readdirSync(dir);
  assert.equal(files.length,1);assert.match(files[0],/\.enc$/);
  assert.ok(!readFileSync(join(dir,files[0])).includes('晚饭后去散步'));
  assert.equal(openVault(dir,key,'demo','two').load(),null);
  view=fresh.list('summaries');
  for(const id of ['digest','callSummary','previous'])view=fresh.change(view,'delete',id);
  assert.equal(view.total,0);
  assert.equal(vault.load().waiting,true);
  assert.equal(vault.load().turns.length,1);
  assert.equal(vault.load().notes.length,2);
});

test('validation applies the original privacy and length limits and never accepts raw settings or invented exchanges',()=>{
  const w=setup(),before=w.saved();
  const notes=w.list('notes'),turns=w.list('turns'),summaries=w.list('summaries');
  const reject=response=>assert.deepEqual(response,{result:'invalid'});
  for(const text of ['我','x'.repeat(81),'口令是 secret-example','https://example.com','不可\u0000见','孤立代理\ud800']){
    reject(w.change(notes,'save','1',{text,pinned:true}));
  }
  reject(w.change(notes,'save','1',{text:'爱吃苹果',pinned:'true'}));
  reject(w.change(notes,'delete','-1'));
  reject(w.change(notes,'delete','01'));
  reject(w.change(notes,'add','1',{text:'爱吃苹果',pinned:true}));
  for(const [user,assistant] of [['不要保存','好。'],[' \n','好。'],['问题',''],['问题','a'.repeat(9201)],
    ['a'.repeat(6401),'回答'],['图片','https://multimedia.nt.qq.com/example'],['问题','https://call.example.org/#'+'a'.repeat(48)]]){
    reject(w.change(turns,'save','1',{user,assistant}));
  }
  reject(w.change(turns,'add','',{user:'模拟',assistant:'回复'}));
  reject(w.change(summaries,'save','callSummary',{text:'云'.repeat(721)}));
  reject(w.change(summaries,'save','digest',{text:'早'.repeat(3501)}));
  reject(w.change(summaries,'save','previous',{text:'密码是 imaginary'}));
  reject(w.change(summaries,'delete','privateSetting'));
  reject(w.change(summaries,'add','',{text:'假摘要'}));
  assert.equal(w.saved(),before);
  const max=w.change(turns,'save','1',{user:'甲'.repeat(6400),assistant:'丙'.repeat(9200),inviteMinutes:111});
  assert.equal(max.result,'ok');
  assert.equal(w.saved().inviteMinutes,before.inviteMinutes);
});

test('stale pages cannot overwrite later QQ messages, renumbered notes, other accounts or reconnects',async()=>{
  const w=setup(),old=w.list('turns'),notes=w.list('notes');
  const pending=w.incoming('明天还会下雨吗');
  assert.equal(w.change(old,'delete','1').result,'busy');
  await pending;
  assert.equal(w.saved().turns.at(-1).user,'明天还会下雨吗');
  assert.equal(w.change(old,'delete','1').result,'conflict');
  assert.equal(w.saved().turns.length,3);
  assert.equal(w.change(notes,'delete','1').result,'ok');
  assert.equal(w.change(notes,'save','1',{text:'覆盖另一条',pinned:false}).result,'conflict');
  const current=w.list('notes');
  const other=setup(w.saved());
  assert.equal(other.change(current,'delete','1').result,'conflict');
  w.bot.disconnect();
  assert.deepEqual(w.list('notes'),{result:'offline'});
  w.bot.ready();
  assert.equal(w.change(current,'delete','1').result,'conflict');
  assert.equal(w.saved().notes[0].text,'喜欢星空');
});

test('the call may be waiting for a day, but a connected call or an unfinished review blocks changes',async()=>{
  const w=setup();
  const view=w.list('turns');
  for(const phase of ['connecting','active']){
    w.state.phase=phase;
    assert.equal(w.list('turns').result,'ok');
    assert.equal(w.change(view,'delete','2').result,'calling');
  }
  w.state.phase='ready';
  assert.equal(w.change(view,'delete','2').result,'ok');
  assert.equal((await w.voice.readContext()).turns.length,1);
  const r=setup({...sample(),pendingCalls:[{turns:2,at:time}]});
  assert.equal(r.change(r.list('notes'),'delete','1').result,'review');
  assert.equal(r.change(r.list('turns'),'delete','1').result,'review');
  assert.equal(r.saved().turns.length,2);
});

test('failed encrypted saves leave both the active data and the old vector rows usable for a retry',async()=>{
  const seed=sample();
  const recall=createRecall({loadEncoder:async()=>async texts=>texts.map(()=>new Float32Array(512).fill(1))});
  await recall.sync(seed);
  const w=setup(seed,{recall}),before=w.saved(),notes=w.list('notes'),turns=w.list('turns');
  w.fail(true);
  assert.deepEqual(w.change(notes,'delete','1'),{result:'storage'});
  assert.deepEqual(w.change(turns,'delete','1'),{result:'storage'});
  assert.equal(w.saved(),before);
  assert.deepEqual(w.list('notes'),notes);assert.deepEqual(w.list('turns'),turns);
  assert.deepEqual((await w.voice.readContext()).turns,seed.turns);
  w.fail(false);
  assert.equal(w.change(turns,'delete','1').result,'ok');
  assert.deepEqual(w.saved().vectorIndex,seed.vectorIndex);
  assert.equal(w.change(notes,'delete','1').result,'ok');
  assert.equal(Object.keys(w.saved().vectorIndex.rows).length,1);
});

testWithBge('an edited note is retrievable by meaning from a new call without the old vector',async()=>{
  const seed=sample(),recall=createRecall();
  seed.turns=[{user:'我养的宠物叫什么名字？',assistant:'之前提过呢。'}];
  await recall.sync(seed);
  const w=setup(seed,{recall});
  const result=w.change(w.list('notes'),'save','1',{text:'家里有只猫叫麻薯',pinned:false});
  assert.equal(result.result,'ok');
  const {notes}=await w.voice.readContext();
  assert.equal(notes[0]?.text,'家里有只猫叫麻薯');
  assert.ok(!notes.some(note=>note.text==='爱听室内乐'));
  assert.equal(recall.mode,'本地向量 + 关键词');
});

function fixture(t,body,ext='.json'){
  const root=mkdtempSync(join(tmpdir(),'qq-import-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'导入'+ext);
  writeFileSync(file,typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body));
  return {type:'import',kind:'memory',file,action:'preview'};
}

test('memory preview locates long notes without returning their text or writing any data',t=>{
  const data={notes:[],turns:[]};
  let writes=0;
  const preview=req=>importMemory(data,req,undefined,'test-preview',0,()=>{writes++;});
  for(const ext of ['.txt','.md','.json']){
    for(const size of [80,81,2000,2001]){
      const notes=['喜欢去湖边看星星','云'.repeat(size),'书桌上有一盆薄荷'];
      const body=ext==='.json'?{version:2,notes:notes.map(text=>({text}))}:
        notes.map(s=>ext==='.md'?'- '+s:s).join('\r\n');
      const result=preview(fixture(t,body,ext));
      if(size===2001){
        assert.deepEqual(result,{result:'noteTooLong',noteNumber:2});
      }else{
        assert.equal(result.result,'preview');
        assert.equal(result.counts.notes,size===80?3:2);
        assert.equal(result.counts.skipped,size===80?0:1);
        if(size===80)assert.equal(result.longNotes,undefined);
        else{
          assert.deepEqual(result.longNotes,[{noteNumber:2}]);
          assert.equal(result.sample,notes[0]+'\n'+notes[2]);
          assert.ok(!JSON.stringify(result).includes('云'));
        }
      }
    }
  }
  assert.equal(writes,0);
  assert.deepEqual(data,{notes:[],turns:[]});
});

test('memory preview distinguishes source lines, UTF-16 limits, skipped notes and other errors',t=>{
  const data=sample(),before=structuredClone(data);
  let writes=0;
  const preview=(body,ext)=>importMemory(data,fixture(t,body,ext),undefined,'test-preview',0,()=>{writes++;});
  const json=(text,extra={})=>({version:2,notes:[{text}],...extra});
  const long='月'.repeat(81),huge='云'.repeat(2001);
  assert.deepEqual(preview('\r\n* 喜欢星空\r\n\r\n- '+huge,'.md'),{result:'noteTooLong',noteNumber:2,lineNumber:4});
  assert.deepEqual(preview({version:2,notes:[{text:huge,lineNumber:99,noteNumber:777}]}),{result:'noteTooLong',noteNumber:1});
  const skipped=preview(['',long,'','🐉'.repeat(81),'https://example.org','🐉'.repeat(1000),long].join('\n'),'.txt');
  assert.equal(skipped.result,'unchanged');
  assert.equal(skipped.counts.skipped,5);
  assert.equal(skipped.longNoteCount,4);
  assert.deepEqual(skipped.longNotes,[{noteNumber:1,lineNumber:2},{noteNumber:2,lineNumber:4},{noteNumber:4,lineNumber:6}]);
  assert.equal(preview(json('🐉'.repeat(80))).result,'preview');
  assert.equal(preview(json('🐉'.repeat(1000)+'月')).result,'noteTooLong');
  assert.deepEqual(preview(json('密码是abcdef'+long)),{result:'secret'});
  for(const body of [json(42),json(huge+'\0'),json('合格记忆',{turns:[{user:'山'.repeat(6401),assistant:'好的'}]}),
      json('合格记忆',{digest:{text:'水'.repeat(16001)}}),'{bad',Buffer.of(0xff),{version:2,notes:Array(4097).fill({text:long})}]){
    assert.deepEqual(preview(body),{result:'format'});
  }
  assert.deepEqual(preview(Buffer.alloc(4194305),'.txt'),{result:'tooLarge'});
  assert.equal(preview('喜欢看星星\n'.repeat(4096),'.md').counts.duplicates,4095);
  assert.deepEqual(preview('喜欢看星星\n'.repeat(4097),'.txt'),{result:'format'});
  assert.equal(writes,0);
  assert.deepEqual(data,before);
});

test('v2 import stages only eligible memory, folds duplicate notes, appends no tasks and keeps local turns last',async t=>{
  const a=setup(),b=setup(),before=structuredClone(a.saved());
  const source={version:2,notes:[{text:'喜欢星空。'},{text:'喜欢苹果茶',pinned:true},{text:'喜欢苹果茶'},
    {text:'主页 https://example.org'},{text:'很'.repeat(81)}],
    turns:[{user:'上周去哪了？',assistant:'去山谷里看雪。',meta:'private'},
      {user:'还有呢？',assistant:'野餐。'},{user:'看这个网页',assistant:'https://example.org'}],
    digest:{text:'这份摘要不能覆盖本机的摘要'},callSummary:{text:'这份通话摘要也不能覆盖旧的'},
    previous:'这不应进入上下文',enabled:false,followUps:[{topic:'危险安排'}],vectorIndex:{rows:{unsafe:'ignored'}}};
  const req=fixture(t,source);
  const preview=a.bot.editMemory(req);
  assert.equal(preview.result,'preview');
  assert.deepEqual(preview.counts,{notes:1,pinned:1,turns:1,summaries:0,skipped:3,duplicates:3,kept:2});
  assert.deepEqual(a.saved(),before);
  const apply={...req,action:'apply',revision:preview.revision};
  assert.equal(b.bot.editMemory(apply).result,'conflict');
  assert.equal(a.bot.editMemory(apply).result,'ok');
  assert.equal(a.bot.editMemory(apply).result,'conflict');
  assert.equal(a.bot.editMemory(req).result,'unchanged');
  const m=a.saved();
  assert.deepEqual(m.notes.at(-1),{text:'喜欢苹果茶',pinned:true});
  assert.deepEqual(m.turns[0],{user:'上周去哪了？',assistant:'去山谷里看雪。'});
  assert.deepEqual(m.turns.slice(1),before.turns);
  for(const k of ['digest','callSummary','previous','enabled','followUps'])assert.deepEqual(m[k],before[k]);
  assert(!JSON.stringify(m).includes('unsafe'));
  assert.deepEqual(a.sent,[]);
  assert.equal(b.saved().notes.length,2);
  await a.incoming('再告诉我一点吧');
  assert.equal(a.saved().turns[0].user,'上周去哪了？','the live session must also include merged history');
});

test('a changed import, intervening QQ reply, active call or write failure leaves prior memory intact',async t=>{
  const a=setup();
  const req=fixture(t,'- 喜欢桂花糕\n- 喜欢喝乌龙茶\n','.md');
  const apply=()=>({...req,action:'apply',revision:a.bot.editMemory(req).revision});
  const first=apply();
  writeFileSync(req.file,'改成了另一份内容');
  assert.equal(a.bot.editMemory(first).result,'conflict');
  const second=apply();
  await a.incoming('新消息');
  assert.equal(a.bot.editMemory(second).result,'conflict');
  const third=apply();
  a.state.phase='active';
  assert.equal(a.bot.editMemory(third).result,'calling');
  a.state.phase='idle';
  a.fail(true);
  assert.equal(a.bot.editMemory(third).result,'storage');
  assert.equal(a.list('notes').total,2);
  a.fail(false);
  assert.equal(a.bot.editMemory(third).result,'ok');
  assert.equal(a.list('notes').total,3);
});

test('UTF-8 template accepts minimal AstraLink summaries, ignores preferences and blocks secrets and malformed input',t=>{
  const a=setup({...initial(time),turns:[]});
  const req=fixture(t,'\uFEFF'+JSON.stringify({version:2,notes:[],digest:{text:'我们去看了星星。',turns:3},
    callSummary:{text:'一起计划了一次旅行。'},voiceChoice:'harema'}));
  const {revision,counts}=a.bot.editMemory(req);
  assert.equal(counts.summaries,2);
  assert.equal(a.bot.editMemory({...req,action:'apply',revision}).result,'ok');
  assert.equal(a.saved().digest.passes,1);
  assert.equal(a.saved().callSummary.text,'一起计划了一次旅行。');
  assert(!a.saved().voiceChoice);
  for(const [raw,error] of [[{version:1,notes:[]},'format'],['{}','format'],['[]','format'],
      [{version:2,notes:[{text:'密码是abcdef'}]},'secret'],[{version:2,notes:[{text:'茶壶',pinned:'false'}]},'format'],
      [Buffer.of(0xff,0xff),'format'],[Buffer.alloc(4194305),'tooLarge']]){
    assert.equal(a.bot.editMemory(fixture(t,raw)).result,error);
  }
  const txt=fixture(t,'秋天喜欢桂花\n秋天喜欢桂花\n喜欢风筝\n','.txt');
  assert.equal(a.bot.editMemory(txt).counts.notes,2);
  assert.equal(a.bot.editMemory({...txt,file:'relative.txt'}).result,'file');
  assert.equal(a.saved().notes.length,0);
});

const transfer={type:'export',kind:'memory'};
const previewRequest={...transfer,action:'preview'};
const all=['notes','turns','digest','callSummary'];
function saveRequest(revision,sections=all){
  return {...transfer,action:'apply',sections,revision};
}
test('memory export is local, read-only, defaults to counts and round-trips the selected v2 fields only',t=>{
  const seed=sample(),folder=mkdtempSync(join(tmpdir(),'astra-export-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  seed.notes.push({text:'组队打游戏 🎮',pinned:false,extra:'private'});
  seed.turns.push({user:'看星星？',assistant:'うん！🌠',raw:'private'});
  const s=setup(seed),before=s.saved();
  const snap=s.bot.editMemory(previewRequest);
  assert.deepEqual(Object.keys(snap).sort(),['counts','result','revision']);
  assert.deepEqual(snap.counts,{notes:3,turns:3,digest:1,callSummary:1,skipped:0});
  s.fail(true); // the operation must not even try to save a vault
  const exportData=sections=>{
    const out=s.bot.editMemory(saveRequest(snap.revision,sections));
    assert.equal(out.result,'ok');
    const raw=Buffer.from(out.payload,'base64').toString('utf8');
    assert.doesNotMatch(raw,/private|hidden-value|lastPush|previous|followUp|vectorIndex|passes/);
    return JSON.parse(raw);
  };
  const notes=seed.notes.map(({text,pinned})=>({text,pinned}));
  const turns=seed.turns.map(({user,assistant})=>({user,assistant}));
  assert.deepEqual(exportData(['notes']),{version:2,notes,turns:[],digest:null,callSummary:null});
  assert.deepEqual(exportData(['turns','callSummary']),{version:2,notes:[],turns,digest:null,callSummary:seed.callSummary});
  const doc=exportData(all);
  assert.deepEqual(doc,{version:2,notes,turns,digest:{text:seed.digest.text,turns:seed.digest.turns},callSummary:seed.callSummary});
  assert.deepEqual(s.saved(),before);assert.equal(s.sent.length,0);
  const file=join(folder,'test.json');
  writeFileSync(file,JSON.stringify(doc));
  const target=setup(initial(time)),read={type:'import',kind:'memory',file,action:'preview'};
  const staged=target.bot.editMemory(read);
  assert.equal(staged.result,'preview');
  assert.equal(target.bot.editMemory({...read,action:'apply',revision:staged.revision}).result,'ok');
  assert.deepEqual(target.saved().notes,notes);
  assert.deepEqual(target.saved().turns,turns);
  assert.deepEqual(target.saved().digest,{...doc.digest,passes:1});
  assert.deepEqual(target.saved().callSummary,seed.callSummary);
});
test('call origin survives editing, exporting and importing without exempting QQ or sensitive data',t=>{
  const seed=initial(time);
  seed.turns=[{user:'我忘记关摄像头了。',assistant:'我刚看见了。',source:'call'},
    {user:'路上冷吗？',assistant:'有点。'}];
  const s=setup(seed);
  const pair={user:'这条别记，我会带相机。',assistant:'我还要带三脚架。'};
  const edit=s.change(s.list('turns'),'save','1',pair);
  assert.equal(edit.result,'ok');
  assert.equal(s.change(edit,'save','2',{...pair,source:'call'}).result,'invalid');
  assert.equal(s.change(edit,'save','1',{...pair,user:'我的手机号是 138 0000 0000'}).result,'invalid');
  const snap=s.bot.editMemory(previewRequest);
  const exported=s.bot.editMemory(saveRequest(snap.revision,['turns']));
  const doc=JSON.parse(Buffer.from(exported.payload,'base64'));
  const rows=[{...pair,source:'call'},seed.turns[1]];
  assert.deepEqual(doc.turns,rows);
  doc.turns.push({user:'保密，这次别记。',assistant:'好的。'},
    {user:'我的手机号是 138 0000 0000',assistant:'收到。',source:'call'});
  const request=fixture(t,doc),target=setup(initial(time));
  const staged=target.bot.editMemory(request);
  assert.equal(staged.result,'preview');
  assert.equal(target.bot.editMemory({...request,action:'apply',revision:staged.revision}).result,'ok');
  assert.deepEqual(target.saved().turns,rows);
});
test('export rejects unconfirmed, stale, cross-profile and unsupported selections; no payload on failure',()=>{
  const a=setup(),b=setup();
  const snap=a.bot.editMemory(previewRequest);
  const req=saveRequest(snap.revision);
  assert.deepEqual(b.bot.editMemory(req),{result:'conflict'});
  assert.deepEqual(a.bot.editMemory({...req,revision:''}),{result:'conflict'});
  for(const sections of [[],['notes','notes'],['previous'],['turns','followUps'],'notes',null]){
    assert.deepEqual(a.bot.editMemory({...req,sections}),{result:'invalid'});
  }
  assert.equal(a.change(a.list('notes'),'delete','1').result,'ok');
  assert.deepEqual(a.bot.editMemory(req),{result:'conflict'});
  a.bot.disconnect();
  assert.deepEqual(a.bot.editMemory(req),{result:'offline'});
  const empty=setup(initial(time));
  assert.deepEqual(empty.bot.editMemory(saveRequest(empty.bot.editMemory(previewRequest).revision)),{result:'empty'});
});
test('export skips sensitive rows and non-portable summaries without leaking contents in diagnostics',async()=>{
  const {createMemoryEditor}=await import('../../src/memory/editor.mjs');
  const edit=createMemoryEditor(),data=sample();
  data.notes.push({text:'地址是 http://example.com'},{text:'密码是 secret-value'});
  data.turns.push({user:'手机号是多少',assistant:'138 0000 0000'},{user:'这次别保存',assistant:'这是保密信息。'},
    {user:'\u0001',assistant:'非法字符'});
  data.callSummary.text='example@example.com';
  data.digest.text='这是一个网址 https://example.com';
  const snap=edit(data,previewRequest,1);
  assert.deepEqual(snap.counts,{notes:2,turns:2,digest:0,callSummary:0,skipped:7});
  const value=edit(data,saveRequest(snap.revision),1);
  const doc=JSON.parse(Buffer.from(value.payload,'base64'));
  assert.deepEqual(doc.turns,sample().turns);
  assert.deepEqual(doc.notes,sample().notes);
  assert.equal(doc.digest,null);assert.equal(doc.callSummary,null);
  assert.deepEqual(edit(data,saveRequest(snap.revision,['digest']),1),{result:'empty'});
});
test('prevents partial exports beyond v2 row or UTF-8 size limits, while other sections remain available',async()=>{
  const {createMemoryEditor}=await import('../../src/memory/editor.mjs');
  const edit=createMemoryEditor(),data=sample();
  data.notes=Array(4097).fill({text:'星星'});
  data.turns=Array(140).fill({user:'星'.repeat(5800),assistant:'夜'.repeat(9000)});
  const snap=edit(data,previewRequest,1);
  for(const key of ['turns','notes'])assert.deepEqual(edit(data,saveRequest(snap.revision,[key]),1),{result:'tooLarge'});
  assert.equal(edit(data,saveRequest(snap.revision,['digest']),1).result,'ok');
});
