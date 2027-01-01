import {test} from 'node:test';
import {testWithBge} from '../support/bge.mjs';
import {createRecall} from '../../src/memory/recall.mjs';
import {strict as assert} from 'node:assert';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {openVault} from '../../src/memory/vault.mjs';
import {history,savedTurns,initial,learn} from '../../src/memory/memory.mjs';
import {answer} from '../../src/chat/model.mjs';
import {historySize} from '../../src/memory/context.mjs';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const at=(hr,min=0,date=1)=>new Date(2026,9,date,hr,min).getTime();
function setup(options={}){
  let time=at(6),store,i=0,bot;
  const sent=[],states=[],queries=[];
  const openStorage=()=>({save:s=>{store=structuredClone(s);},load:()=>structuredClone(store)});
  function boot(){
    bot=createDialogue({owner:'owner',openStorage,
      report:(name,data)=>states.push({name,...data}),now:()=>time,
      send:async(target,text)=>sent.push({target,text}),
      ask:async(history,input,ctx)=>{
        queries.push({history,input,...ctx});
        return {out:ctx.mode==='chat'?'ok':'今天聊聊 '+queries.length,tokens:5};
      },...options});
    bot.ready();
  }
  boot();
  return {boot,sent,states,queries,clock:ms=>time=ms,disconnect:()=>bot.disconnect(),
    state:()=>store,tick:opts=>bot.tick(opts),msg:(content,id='owner')=>{
      const messageId=String(++i);
      return bot.handle({kind:'c2c',author:{id},messageId,content,replyTarget:{scope:'c2c',targetId:id,msgId:messageId}});
    }};
}
test('Encrypted, identity-bound storage works across restarts, rejects tampering',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'astra-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const key=randomBytes(32);
  const x=setup({openStorage:owner=>openVault(dir,key,'bot',owner)});
  await x.msg('/记住 我喜欢沙盒游戏');
  x.boot();await x.msg('接着聊');
  assert.equal(x.queries.at(-1).notes[0].text,'我喜欢沙盒游戏');
  assert.equal(x.queries.at(-1).history.length,0);
  assert.equal(openVault(dir,key,'bot','other').load(),null);
  assert.equal(openVault(dir,key,'other','owner').load(),null);
  assert.equal(readdirSync(dir).length,1);
  const file=join(dir,readdirSync(dir)[0]),raw=readFileSync(file);
  assert(!raw.includes('沙盒游戏'));assert(!JSON.stringify(x.states).includes('沙盒游戏'));
  raw[48]^=1;writeFileSync(file,raw);x.boot();await x.msg('hello');await x.tick({test:true});
  assert.equal(x.states.at(-1).name,'memoryError');
  assert.deepEqual(readFileSync(file),raw);assert.equal(x.queries.length,1);
});
testWithBge('Automatic notes need evidence, accept corrections, preserve pinned notes and clear follow-up',async()=>{
  const x=setup({ask:async(h,s)=>({out:'ok',tokens:1,notes:[
    {text:s,quote:s,replace:s.includes('蓝')?2:s.includes('橙')?1:0},
    {text:'无中生有',quote:'并没说过'}],followUps:[{topic:'画得怎样了',hours:12,quote:s}]})});
  await x.msg('/记住 我的爱好是画画');
  await x.msg('我喜欢黄色');await x.msg('现在喜欢蓝色');await x.msg('我喜欢橙色');
  await x.msg('别记这件事');await x.msg('联系方式 12345678901');
  x.boot();
  assert.deepEqual(x.state().notes.map(n=>n.text),['我的爱好是画画','现在喜欢蓝色']);
  assert.equal(x.state().followUps.length,1);
  await x.msg('/记忆');assert.match(x.sent.at(-1).text,/蓝色/);
  await x.msg('/忘记 2');assert.deepEqual(x.state().followUps,[]);
  await x.msg('/清空');await x.msg('/清空记忆');assert.equal(x.state().notes.length,1);
  await x.msg('/清空记忆 确认');x.boot();assert.equal(x.state().notes.length,0);
});
test('Normal chat invites one-off disclosures, keeps time qualifiers, and uses one structured request',async t=>{
  const requests=[];
  const input='我最近在学陶艺。以后喊我小禾吧';
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests.push(JSON.parse(options.body));
    const value={out:'小禾，你的第一只杯子做好了吗？',more:[],late:false,notes:[
      {text:'最近在学陶艺',quote:'我最近在学陶艺',replace:0},
      {text:'希望叫我小禾',quote:'以后喊我小禾吧',replace:0}
    ],followUps:[]};
    return Response.json({status:'completed',output:[{type:'message',content:[{text:JSON.stringify(value)}]}]});
  });
  const x=setup({ask:(...args)=>answer('offline',...args)});
  await x.msg(input);
  assert.equal(requests.length,1);
  const rules=requests[0].input[0].content[0].text;
  assert.match(rules,/说一次就够/);
  assert.match(rules,/时间限定/);
  assert.doesNotMatch(rules,/notes 通常为空/);
  assert.equal(requests[0].text.format.schema.properties.notes.maxItems,2);
  assert.deepEqual(x.state().notes.map(n=>n.text),['最近在学陶艺','希望叫我小禾']);
  assert.ok(x.state().notes.every(n=>!n.pinned&&!n.quote));
});
test('Without BGE, short hobby notes survive restarts and can be found and deleted locally',async()=>{
  let requests=0;
  const recall=createRecall({loadEncoder:async()=>{throw new Error('offline');}});
  const x=setup({recall,ask:async()=>{requests++;return {out:'好呀',notes:[]};}});
  await x.msg('我最近在玩星露谷物语。');
  await x.msg('/记住 喜欢天文学');
  x.boot();
  await x.msg('/回忆 星露谷');
  assert.match(x.sent.at(-1).text,/最近在玩星露谷物语/);
  assert.equal(recall.mode,'关键词');
  assert.deepEqual(x.state().vectorIndex.rows,{});
  await x.msg('/忘记 1');
  x.boot();
  await x.msg('/回忆 星露谷');
  assert.doesNotMatch(x.sent.at(-1).text,/星露谷/);
  assert.deepEqual(x.state().notes,[{text:'喜欢天文学',pinned:true}]);
  assert.equal(requests,1);
});
testWithBge('Short hobby disclosures get a local fallback, searchable after restart, without extra requests',async()=>{
  let requests=0;
  const x=setup({ask:async()=>{requests++;return {out:'好呀',notes:[]};}});
  await x.msg('我最近在玩星露谷物语。');
  assert.deepEqual(x.state().notes,[{text:'最近在玩星露谷物语',pinned:false}]);
  assert.equal(Object.keys(x.state().vectorIndex.rows).length,1);
  x.boot();
  await x.msg('/回忆 星露谷');
  assert.match(x.sent.at(-1).text,/最近在玩星露谷物语/);
  assert.equal(requests,1);
  await x.msg('我最近在玩星露谷物语！');
  await x.msg('我喜欢喝冰美式。');
  await x.msg('我最喜欢的游戏是《空洞骑士》');
  assert.deepEqual(x.state().notes.map(n=>n.text),['最近在玩星露谷物语','喜欢喝冰美式','最喜欢的游戏是《空洞骑士》']);
  assert.equal(requests,4);
  await x.msg('/忘记 1');
  assert.equal(Object.keys(x.state().vectorIndex.rows).length,2);
});
test('No guessing from questions, roleplay, third parties, transient wishes or rejected candidates',()=>{
  const d=initial(at(6));
  for(const s of ['我今晚想玩星露谷','听说我朋友喜欢喝拿铁','假如我喜欢喝拿铁','“我喜欢喝拿铁”是台词',
    '我喜欢喝什么','我喜欢喝这个','我最近在玩什么来着？','我最近在玩的是哪个游戏','我喜欢喝牛奶才怪',
    '我喜欢喝茶，顺便帮我查个事','我喜欢喝咖啡\n但这条别记','我最近在玩星露谷，不要把这个记下来']){
    assert.equal(learn(d,s,{notes:[]},at(6)),0,s);
  }
  const s='我最近在玩星露谷';
  assert.equal(learn(d,s+'才怪！',{notes:[{text:s,quote:s,replace:0}]},at(6)),0);
  for(const result of [{},{notes:[{text:'最近在玩别的游戏',quote:'别的游戏'}]},
    {notes:[{text:'最近在玩星露谷',quote:s,replace:99}]}]){
    assert.equal(learn(d,s,result,at(6)),0);
  }
  assert.deepEqual(d.notes,[]);
});
test('QQ reminders retain the original exchange, grounded note and follow-up after restart',async()=>{
  for(const text of ['别忘记我喜欢喝拿铁','特别记得我喜欢喝拿铁','要特别记住我喜欢喝拿铁',
    '不要忘记记录我喜欢的饮料','別忘記我喜歡喝拿鐵','特別記得我喜歡喝拿鐵',
    '別忘了這件事，記住要帶相機','别忘掉明天的安排']){
    const x=setup({recall:{prune(){},async sync(){},async search(){return [];}},
      ask:async()=>({out:'ok',tokens:1,notes:[{text,quote:text,replace:0}],
        followUps:[{topic:'咖啡',hours:3,quote:text}]})});
    await x.msg(text);
    x.boot();
    assert.deepEqual(x.state().turns,[{user:text,assistant:'ok'}],text);
    assert.deepEqual(x.state().notes,[{text,pinned:false}],text);
    assert.equal(x.state().followUps.length,1,text);
  }
});
test('a reminder never overrides a separate opt-out or supplies missing evidence',()=>{
  for(const text of ['别忘记带相机，但这条别记','特別記得帶相機，但這件事別記',
    '别忘记保密','不要特别记录这件事','不要保存，特别记得带相机','请忘记刚才的话','忘掉这件事',
    '別忘記明天，請忘記剛才的對話','别忘记带相机，但不要把这件事记下来']){
    const d=initial(at(6));
    assert.deepEqual(savedTurns([{user:text,assistant:'ok'}]),[],text);
    assert.equal(learn(d,text,{notes:[{text,quote:text}],followUps:[{topic:'相机',hours:3,quote:text}]},at(6)),0,text);
    assert.deepEqual(d.followUps,[],text);
  }
  const d=initial(at(6));
  assert.equal(learn(d,'别忘记带相机',{notes:[{text:'带相机',quote:'喜欢摄影'}]},at(6)),0);
  assert.equal(savedTurns([{user:'我忘記關燈了',assistant:'ok'}]).length,1);
});
test('Opt-outs, sensitive text, explicit pins and two-note limit survive a more permissive prompt',()=>{
  const d=initial(at(6));
  const note={text:'喜欢喝拿铁',quote:'喜欢喝拿铁',replace:0};
  for(const s of ['喜欢喝拿铁，别记','喜欢喝拿铁，别把这件事记下来','喜欢喝拿铁，不准记录',
    '喜欢喝拿铁，我的邮箱是 me@example.com','喜欢喝拿铁，验证码是 123456']){
    assert.equal(learn(d,s,{notes:[note],followUps:[{topic:'拿铁',hours:3,quote:s}]},at(6)),0);
    assert.deepEqual(d.followUps,[]);
  }
  d.notes.push({text:'我喜欢喝拿铁。',pinned:true});
  assert.equal(learn(d,'我喜欢喝拿铁',{notes:[]},at(6)),0);
  assert.equal(learn(d,'我喜欢喝拿铁',{notes:[note]},at(6)),0);
  const facts=['正在做游戏','喜欢短句','以前学过绘画'];
  assert.equal(learn(d,facts.join('，'),{notes:facts.map(text=>({text,quote:text,replace:0}))},at(6)),2);
  assert.deepEqual(d.notes.map(n=>n.text),['我喜欢喝拿铁。',...facts.slice(0,2)]);
  assert.ok(d.notes[0].pinned);
});
test('09–23 local, 90 minutes apart, six voluntary messages max with confirmed owner replies',async()=>{
  const x=setup();
  x.clock(at(8,59));await x.tick();assert.equal(x.queries.length,0);
  const times=[[9,0],[10,30],[12,0],[13,30],[15,0],[16,30]];
  for(const [i,[hr,min]] of times.entries()){
    x.clock(at(hr,min));await x.tick();x.boot();
    assert.equal(x.state().pushed,i+1);
    assert.equal(x.sent.filter(m=>!m.target.msgId).length,i+1);
    assert.deepEqual(x.sent.at(-1).target,{scope:'c2c',targetId:'owner'});
    const said=x.sent.at(-1).text;
    await x.msg('原文呢','other');
    await x.msg('/状态');assert.equal(x.state().waiting,true);
    assert.match(x.sent.at(-1).text,new RegExp('今日已主动发 '+(i+1)+'/6 次'));
    await x.msg('hey');assert.equal(x.queries.at(-1).previous,said);
    assert.equal(x.state().waiting,false);
  }
  x.clock(at(21));await x.tick();
  assert.equal(x.sent.filter(m=>!m.target.msgId).length,6);
  x.clock(at(23,0,2));await x.tick();assert.equal(x.sent.filter(m=>!m.target.msgId).length,6);
  x.clock(at(10,0,3));await x.tick();assert.equal(x.state().pushed,1);
  x.clock(at(11,0,4));x.boot();await x.tick();assert.equal(x.state().pushed,0);
  assert.equal(x.state().waiting,true);
});
test('One explicit test may run after hours, does not consume a normal slot or repeat',async()=>{
  const x=setup();x.clock(at(23,45));await x.tick({test:true});x.boot();
  await x.tick({test:true});x.clock(at(12,0,2));await x.tick();
  assert.equal(x.sent.length,1);assert.equal(x.state().pushed,0);
  assert.equal(x.state().lastResult,'testSent');
});
test('Declining to speak costs at most twelve checks a day, pausing survives restart',async()=>{
  const original=initial(at(6));
  original.checks=11;
  let saved=structuredClone(original);
  const y=setup({openStorage:()=>({load:()=>structuredClone(saved),save:v=>{saved=structuredClone(v);}}),
    ask:async()=>({out:'',tokens:4})});
  for(const h of [9,12,15,18,21]){y.clock(at(h));await y.tick();y.boot();}
  assert.equal(saved.checks,12);assert.equal(y.sent.length,0);
  await y.msg('/主动 关');y.boot();y.clock(at(15,0,2));await y.tick();
  assert.equal(saved.enabled,false);assert.equal(y.sent.length,1);
});
test('Tentative openings stay silent on inbound, disconnect, quiet hours or suspend',async()=>{
  for(const event of ['inbound','disconnect','quiet','suspend']){
    let resolve;
    const x=setup({ask:()=>new Promise(r=>resolve=r)});
    x.clock(at(22,59));
    const first=x.tick();
    await x.tick();
    if(event==='inbound')await x.msg('/清空');
    if(event==='disconnect')x.disconnect();
    if(event==='quiet')x.clock(at(23));
    if(event==='suspend')x.clock(at(11,0,2));
    resolve({out:'测试主动发起',tokens:12});await first;
    assert.equal(x.sent.filter(m=>!m.target.msgId).length,0);
  }
});
test('Unconfirmed sends pause proactive outreach without automatic retries',async()=>{
  let attempts=0;
  const x=setup({send:async()=>{attempts++;throw new Error('network');}});
  x.clock(at(12));await x.tick();x.boot();x.clock(at(19));await x.tick();
  assert.equal(attempts,1);assert.equal(x.state().enabled,false);assert.equal(x.state().lastResult,'failed');
});
test('A reply shortly after first contact does not bypass the cooldown',async()=>{
  const x=setup();x.clock(at(9));await x.tick();await x.msg('你好');
  x.clock(at(10,29));await x.tick();assert.equal(x.state().pushed,1);
  x.clock(at(10,30));await x.tick();assert.equal(x.state().pushed,2);
});
test('Encrypted conversation reloads all 102 complete exchanges. Clear keeps pinned notes and survives restart.',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'astra-recent-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const key=randomBytes(32);
  const openStorage=owner=>openVault(dir,key,'demo',owner);
  const x=setup({openStorage});
  await x.msg('/记住 我喜欢天文学');
  for(let i=1;i<=102;i++){
    x.clock(at(6,Math.floor((i-1)/10)*2));
    await x.msg('观星计划'+i);
  }
  assert.equal(openStorage('other').load(),null);
  const store=openStorage('owner').load();
  assert.equal(store.turns.length,102);
  assert.equal(store.turns[0].user,'观星计划1');
  assert.equal(store.turns.at(-1).assistant,'ok');
  assert.equal(store.notes.length,1);
  assert(!readFileSync(join(dir,readdirSync(dir)[0])).includes('观星计划'));
  assert(!JSON.stringify(x.states).includes('观星计划'));
  x.boot();await x.msg('/状态');assert.match(x.sent.at(-1).text,/本机原话 102 轮/);
  assert.equal(x.states.at(-1).contextTurns,102);
  assert.equal(x.states.at(-1).contextTrigger,861000);
  await x.msg('/上下文');
  assert.match(x.sent.at(-1).text,/约 861000 tokens 时整理/);
  await x.msg('最后的计划呢？');
  const history=x.queries.at(-1).history;
  assert.equal(history.length,204);
  assert.equal(history[0].content,'观星计划1');
  assert.deepEqual(history.slice(-2),[{role:'user',content:'观星计划102'},{role:'assistant',content:'ok'}]);
  await x.msg('/清空');x.boot();
  assert.deepEqual(openStorage('owner').load().turns,[]);
  await x.msg('再见');
  assert.deepEqual(x.queries.at(-1).history,[]);
  assert.deepEqual(x.queries.at(-1).notes,[]);
  assert.equal(openStorage('owner').load().notes[0].text,'我喜欢天文学');
  await x.msg('我的天文学爱好呢？');
  assert.equal(x.queries.at(-1).notes[0].text,'我喜欢天文学');
});
test('Older v2 records load without changes to the previous active chat policy',async()=>{
  let saved={version:2,notes:[{text:'柠檬茶',pinned:true}],waiting:true,enabled:true,previous:'喝茶吗？'};
  const x=setup({openStorage:()=>({load:()=>structuredClone(saved),save:v=>{saved=structuredClone(v);}})});
  assert.deepEqual(saved.turns,[]);assert.equal(saved.waiting,true);
  await x.msg('还记得吗');assert.equal(x.queries[0].previous,'喝茶吗？');
  await x.msg('/忘记 1');x.boot();assert.deepEqual(saved.turns,[]);assert.equal(saved.previous,'');
  await x.msg('继续');await x.msg('/清空记忆 确认');x.boot();assert.deepEqual(saved.turns,[]);
});
test('Opt-out and failed sends stay off disk, control messages never enter history',async()=>{
  const x=setup();await x.msg('我的项目叫白桦');await x.msg('别保存这条');await x.msg('/帮助');
  x.boot();await x.msg('继续之前的话题');
  assert.deepEqual(x.queries.at(-1).history.map(m=>m.content),['我的项目叫白桦','ok']);
  const y=setup({send:async()=>{throw new Error('unconfirmed');}});
  await y.msg('消息');y.boot();assert.deepEqual(y.state().turns,[]);
});
test('Long exchanges are kept on disk. Active and ordinary requests select the same recent complete turns.',async()=>{
  const x=setup();
  for(let i=0;i<15;i++){
    x.clock(at(6,Math.floor(i/10)*2));
    await x.msg('长'.repeat(5200)+i);
  }
  x.boot();assert.equal(x.state().turns.length,15);
  await x.msg('/上下文');
  assert.match(x.sent.at(-1).text,/本机原话 15 轮/);
  assert.equal(x.states.at(-1).contextTurns,15);
  assert.equal(x.states.at(-1).contextChars,78050);
  x.clock(at(14));await x.tick();
  const q=x.queries.at(-1);
  assert.equal(q.mode,'active');assert.equal(q.history.length,30);
  assert.ok(q.history[0].content.endsWith('0'));
  assert.ok(q.history.at(-2).content.endsWith('14'));
  await x.msg('继续');
  assert.deepEqual(x.queries.at(-1).history,q.history);
});

test('Crossing the old character and round limits keeps every intact turn including supplementary Unicode',()=>{
  const turns=Array.from({length:101},(_,i)=>({user:'龙'.repeat(639),assistant:i===0?'✦':'🐉'}));
  assert.equal(historySize(turns).chars,64640);
  assert.equal(history(turns).length,202);
  turns[100].assistant+='！';
  assert.equal(historySize(turns).chars,64641);
  assert.equal(history(turns)[1].content,'✦');
  assert.equal(history(turns).at(-1).content,'🐉！');
  assert.equal(savedTurns(turns).length,101);
  assert.deepEqual(history([]),[]);
  assert.equal(savedTurns(turns)[0].assistant,'✦');
});

test('An eight-turn vault grows in place. Local usage reports contain counts only and /清空 resets them.',async()=>{
  const legacy=Array.from({length:8},(_,i)=>({user:'旧话题'+i,assistant:'好'}));
  let store={version:2,turns:legacy,notes:[],multiReply:false,webMode:'manual',enabled:false,waiting:false,previous:''};
  const x=setup({openStorage:()=>({load:()=>structuredClone(store),save:data=>{store=structuredClone(data);}})});
  await x.msg('/上下文');
  assert.equal(x.queries.length,0);
  assert.match(x.sent.at(-1).text,/本机原话 8 轮/);
  assert.match(x.sent.at(-1).text,/正文 40 字符/);
  assert.doesNotMatch(x.sent.at(-1).text,/旧话题/);
  await x.msg('第九轮试试');
  assert.equal(x.queries[0].history.length,16);
  x.boot();
  assert.equal(store.turns.length,9);
  assert.deepEqual(store.turns.slice(0,8),legacy);
  assert.equal(store.multiReply,false);
  assert.equal(store.webMode,'manual');
  assert.equal(store.enabled,false);
  assert.equal(x.states.at(-1).contextTurns,9);
  assert.doesNotMatch(JSON.stringify(x.states),/第九轮|旧话题/);
  await x.msg('/清空');
  x.boot();
  await x.msg('/状态');
  assert.equal(x.queries.length,1);
  assert.equal(x.states.at(-1).contextChars,0);
  assert.equal(x.states.at(-1).contextTurns,0);
  assert.equal(store.turns.length,0);
  assert.match(x.sent.at(-1).text,/本机原话 0 轮/);
});
