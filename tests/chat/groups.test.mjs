import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {dispatchEvent} from '@tencent-connect/qqbot-nodejs/protocol';
import {createGroups} from '../../src/chat/groups.mjs';

const minute=60000;
const alternating=[0,1,0,1,0,1,0,1,0,1];
function pair({answer,deliver,delaySync=false,scope,getName}={}){
  let time=+new Date(2026,5,1,10),n=0;
  const sent=[],asked=[],states=[],workers=[],relays=[];
  for(const [i,role] of ['astra','whale'].entries()){
    workers.push(createGroups({role,scope,getName,now:()=>time,pause:async()=>{},
      relay:item=>{
        relays.push(item);
        const route=()=>workers[1-i].control({type:'groupRelay',...item});
        if(delaySync&&item.action==='sync')queueMicrotask(route);
        else route();
      },
      status:(state,room,extra)=>states.push({i,state,room,...extra}),
      ask:job=>{asked.push(job);return answer?answer(job):role+'答'+asked.length;},
      send:(target,text,seq)=>{sent.push({i,target,text,seq});return deliver?.(target,text,seq);}
    }));
  }
  function setup(room='a',proactive=false,settings){
    workers.forEach(w=>w.control({type:'groupSetup',room:room.repeat(32),code:room.repeat(8),proactive,...settings}));
  }
  function msg(i,content,group='a',id=++n){
    const groupOpenid=group+i,messageId='msg'+i+'-'+id;
    return {kind:'group',rawEventType:'GROUP_MESSAGE_CREATE',timestamp:new Date(time).toISOString(),
      groupOpenid,content,author:{id:'friend'+i},messageId,replyTarget:{scope:'group',targetId:groupOpenid,msgId:messageId}};
  }
  function both(content,group,member='first'){
    time+=1000;
    workers.forEach((w,i)=>w.message({...msg(i,content,group),author:{id:member+i}}));
  }
  function join(room='a',proactive=false,settings){setup(room,proactive,settings);both('同聊 '+room.repeat(8),room);}
  function toggle(proactive,room='a',settings){
    workers.forEach(w=>w.control({type:'groupProactive',room:room.repeat(32),proactive,...settings}));
  }
  function tick(minutes){time+=minutes*minute;workers.forEach(w=>w.tick());}
  return {workers,sent,asked,states,msg,both,setup,join,toggle,tick,relays};
}

test('either solo mode pairs and replies locally, ignores peer relays and respects a panel leave',async()=>{
  for(const [i,mode] of ['astra','whale'].entries()){
    const {workers,setup,msg,both,sent,states,asked,relays,tick}=pair();
    const worker=workers[i],room='a'.repeat(32);
    setup('a',true,{mode,quietMinutes:1});
    worker.message({...msg(i,'aaaaaaaa'),rawEventType:'GROUP_AT_MESSAGE_CREATE'});
    assert.deepEqual(states.map(s=>s.state),['mention']);
    worker.message(msg(i,'同聊 aaaaaaaa'));
    assert.deepEqual(states.filter(s=>s.state==='ready').map(s=>s.target),['a'+i]);
    both('下午好');
    worker.control({type:'groupRelay',room,action:'sync',turn:'stale',at:Number.MAX_SAFE_INTEGER});
    await flush();
    worker.message({...msg(i,'想吃什么'),rawEventType:'GROUP_AT_MESSAGE_CREATE'});
    await flush();
    assert.deepEqual(sent.map(s=>[s.i,s.seq]),[[i,1],[i,1]]);
    assert.ok(asked.every(job=>job.mode===mode));
    worker.control({type:'groupRelay',room,action:'block'});
    tick(1);await flush();
    assert.deepEqual(sent.slice(2).map(s=>s.target),[{scope:'group',targetId:'a'+i}]);
    assert.equal(asked.at(-1).opening,true);
    worker.control({type:'groupRelay',room,action:'leave'});
    both('还有人吗');tick(6);await flush();
    assert.equal(sent.length,3);
    assert.deepEqual(relays,[]);
  }
});

test('solo restore keeps the next duo opener and only the selected worker owns the schedule',async()=>{
  const {workers,tick,both,asked,states,relays}=pair();
  for(const [i,w] of workers.entries()){
    for(const mode of ['invalid',null,'whale'])w.control({type:'groupRestore',room:'a'.repeat(32),
      mode,target:'a'+i,whaleNext:true,proactive:true,quietMinutes:1,dailyLimit:2});
  }
  tick(1);await flush();tick(1);await flush();
  both('午饭想吃什么');await flush();tick(1);await flush();
  assert.deepEqual(asked.map(j=>[j.mode,j.opening]),[['whale',true],['whale',false],['whale',true]]);
  assert.deepEqual(states.filter(s=>s.state==='schedule').map(s=>[s.i,s.attempts,s.waiting,s.whaleNext]),
    [[1,1,true,true],[1,1,false,true],[1,2,true,true]]);
  assert.deepEqual(states.filter(s=>s.state==='restored').map(s=>s.i),[1]);
  assert.deepEqual(relays,[]);
});

test('scoped stop silently cancels just its active or pending room',async()=>{
  const {join,setup,both,workers,sent,states,asked}=pair();
  const stop=room=>workers.forEach(w=>w.control({type:'groupStop',room}));
  join('a',false,{mode:'astra'});join('b',false,{mode:'astra'});
  setup('c',false,{mode:'astra'});
  both('先等一等');both('继续','b');stop('a'.repeat(32));stop(null);
  both('cccccccc','c');both('接上了','c');await flush();
  assert.deepEqual(sent.map(s=>s.target.targetId),['b0','c0']);
  setup('d',false,{mode:'whale'});stop('d'.repeat(32));both('dddddddd','d');
  setup('e',false,{mode:'invalid'});both('eeeeeeee','e');
  assert.equal(asked.length,2);
  assert.deepEqual(states.filter(s=>s.state==='ready').map(s=>s.target),['a0','b0','c0']);
  assert.ok(!states.some(s=>['left','reset','expired'].includes(s.state)));
});

test('verification reports matching targets without activating, relaying or interrupting an existing chat',async()=>{
  const slow=Promise.withResolvers();
  const {join,workers,states,asked,both,msg,relays,sent,tick}=pair({answer:()=>slow.promise,scope:async()=>'all'});
  join('a',false,{mode:'astra'});join('b',false,{mode:'whale'});
  both('正在聊');await flush();
  const room='c'.repeat(32),code='cccccccc';
  const setup={type:'groupSetup',room,code,verifyOnly:true};
  workers[0].control({...setup,expectedTarget:'a0'});
  workers[1].control(setup);
  workers[0].message(msg(0,code,'x'));
  workers[1].message(msg(1,code,'b'));
  workers.forEach((w,i)=>w.message({...msg(i,code),rawEventType:'GROUP_AT_MESSAGE_CREATE'}));
  await flush();
  assert.equal(states.filter(s=>s.state==='scopeAll').length,2);
  assert.equal(states.some(s=>s.state==='verified'),false);
  const messages=workers.map((w,i)=>msg(i,'同聊　ＣＣＣＣＣＣＣＣ'));
  workers.forEach((w,i)=>w.message(messages[i]));
  assert.deepEqual(states.filter(s=>s.room===room&&s.state==='verified'),
    messages.map((m,i)=>({i,state:'verified',room,target:m.groupOpenid,at:Date.parse(m.timestamp)})));
  workers.forEach(w=>w.control({type:'groupStop',room}));
  both('同聊 dddddddd');both('eeeeeeee');
  assert.equal(asked[0].signal.aborted,false);
  slow.resolve('还在');await flush();tick(6);await flush();
  assert.deepEqual(sent.map(s=>s.target.targetId),['a0']);
  assert.equal(states.some(s=>s.room===room&&['ready','expired','left'].includes(s.state)),false);
  assert.deepEqual(relays,[]);
});

test('a verification can time out without disturbing the previously active room',async()=>{
  const {workers,states,join,tick,both,relays,sent}=pair();
  join('a',false,{mode:'whale'});
  workers[1].control({type:'groupSetup',room:'b'.repeat(32),code:'bbbbbbbb',verifyOnly:true,expectedTarget:'a1'});
  tick(5);both('bbbbbbbb');both('你好');await flush();
  assert.equal(states.at(-2).state,'expired');
  assert.deepEqual(sent.map(s=>s.target.targetId),['a1']);
  assert.deepEqual(relays,[]);
});

test('pairing requires two fresh, matching, unmentioned human messages and sends nothing',async()=>{
  const {workers:[a,b],setup,msg,both,asked,states,tick}=pair();
  both('你好');
  setup();
  const code='同聊 aaaaaaaa';
  a.message({...msg(0,code),rawEventType:'GROUP_AT_MESSAGE_CREATE'});
  b.message(msg(1,code));
  a.message({...msg(0,code),senderIsBot:true});
  a.message({...msg(0,code),replyTarget:{scope:'c2c'}});
  both('没接通');
  tick(6);both(code);both('已经过期');
  await flush();
  assert.deepEqual(asked,[]);
  assert.deepEqual(states.map(x=>x.state),['mention','heard','expired','expired']);
});

test('names are read only for paired groups and never enter the conversation',async()=>{
  const calls=[];
  const {workers,setup,both,join,states,asked,sent}=pair({getName:async id=>{
    calls.push(id);
    if(id.endsWith('1'))throw Error('unavailable');
    return '  夜讀\n會  ';
  }});
  setup();both('随机消息');await flush();
  assert.deepEqual(calls,[]);
  join();await flush();
  assert.deepEqual(calls.sort(),['a0','a1']);
  assert.deepEqual(states.filter(s=>s.state==='name'),[{i:0,state:'name',room:'a'.repeat(32),groupName:'夜讀 會'}]);
  both('怎么了');await flush();
  assert.equal(sent.length,10);
  assert.doesNotMatch(JSON.stringify(asked),/夜讀/);
  workers.forEach((w,i)=>{w.reset();w.control({type:'groupRestore',room:'a'.repeat(32),target:'a'+i});});
  await flush();
  assert.equal(states.filter(s=>s.state==='name').length,2);
  assert.equal(calls.length,4);
});

test('slow, blank or invalid group names do not block replies or revive old labels',async()=>{
  const lookup=Promise.withResolvers();
  const {workers,join,both,sent,states}=pair({getName:id=>id==='a0'?lookup.promise:id==='a1'?'  ':{}});
  join();join('b');both('你好');await flush();
  assert.equal(sent.length,10);
  workers.forEach(w=>w.reset());
  lookup.resolve('旧名字');await flush();
  assert.equal(states.some(s=>s.state==='name'),false);
});

test('five replies each use independent QQ anchors, skip bots, and isolate public history',async()=>{
  const {workers,join,msg,both,asked,sent,states,tick}=pair();
  join();join('b');
  assert.equal(states.filter(x=>x.state==='ready').length,4);
  both('未授权群','c');
  both('布丁');
  await flush();
  assert.deepEqual(sent.map(x=>[x.i,x.target.targetId,x.target.msgId,x.seq]),
    alternating.map((i,k)=>[i,'a'+i,i?'msg1-8':'msg0-7',1+Math.floor(k/2)]));
  assert.deepEqual(asked[1].history,[{speaker:'群友1',text:'布丁'},{speaker:'astra',text:'astra答1'}]);
  workers.forEach((w,i)=>{
    w.message(msg(i,'布丁','a',7+i));
    w.message({...msg(i,'机器人'),author:{id:'bot',isBot:true}});
    w.message(msg(i,sent[0].text));
  });
  await flush();
  assert.equal(asked.length,10);
  both('大肥鱼想散步吗','b');await flush();
  assert.deepEqual(sent.slice(10).map(x=>x.i),alternating.map(i=>1-i));
  assert.deepEqual(asked[10].history,[{speaker:'群友1',text:'大肥鱼想散步吗'}]);
  tick(1);both('我也想吃','a','other');await flush();
  assert.equal(asked[20].history.at(-1).speaker,'群友2');
  assert.doesNotMatch(JSON.stringify(asked),/friend|msg0|msg1|aaaaaaaa/);
});

test('paired group commands choose just one speaker, keep help local and anchor the topic',async()=>{
  for(const [mode,i] of [['both',0],['astra',0],['whale',1]]){
    const {join,both,asked,sent}=pair();
    join('a',false,{mode});
    both('/群聊说明');await flush();
    assert.equal(asked.length,0);
    assert.equal(sent.length,1);
    assert.match(sent[0].text,i?/无需 @.*@.*\/来个话题.*私聊/:/唔使 @.*@.*\/來個話題.*私聊/);
    both('/來個話題');await flush();
    assert.deepEqual(sent.map(s=>[s.i,s.target.msgId,s.seq]),[[i,'msg'+i+'-'+(3+i),1],[i,'msg'+i+'-'+(5+i),1]]);
    assert.equal(asked.length,1);
    assert.equal(asked[0].opening,false);
    assert.deepEqual(asked[0].history,[{speaker:'群友1',text:'给大家出个轻松有趣的新话题吧。'}]);
  }
});

test('only the tagged bot answers a group command, with no replay or private commands',async()=>{
  const {join,workers,msg,both,asked,sent}=pair();
  join();
  for(const command of ['/群聊說明','/来个话题']){
    const m=msg(1,'<@!789> '+command);
    workers[0].message({...msg(0,m.content),mentions:[{is_you:false}]});
    workers[1].message({...m,rawEventType:'GROUP_AT_MESSAGE_CREATE'});
    await flush();
    workers[1].message({...m,mentions:[{is_you:true}]});
    await flush();
  }
  for(const text of ['/帮助','/通话','/来个话题 多余']){
    both(text);await flush();
  }
  both('/群聊说明','b');await flush();
  workers[0].message({...msg(0,'/群聊說明'),rawEventType:'GROUP_AT_MESSAGE_CREATE',attachments:[{}]});
  workers[1].message({...msg(1,'/来个话题'),rawEventType:'GROUP_AT_MESSAGE_CREATE',senderIsBot:true});
  await flush();
  assert.deepEqual(sent.map(s=>s.i),[1,1]);
  assert.match(sent[0].text,/\/来个话题/);
  assert.deepEqual(asked.map(j=>j.role),['whale']);
});

test('group help shares the per-minute budget with model replies',async()=>{
  const {join,both,asked,sent,tick}=pair();
  join();
  for(let i=0;i<10;i++){both('/群聊說明');await flush();}
  both('/来个话题');await flush();
  assert.equal(sent.length,10);
  assert.equal(asked.length,0);
  tick(1);both('/来个话题');await flush();
  assert.equal(asked.length,1);
  assert.equal(sent.length,11);
});

test('group stop commands cannot remove the pair or interrupt an in-flight reply',async()=>{
  const slow=Promise.withResolvers();
  const {workers,asked,join,both,msg,sent,states,tick}=pair({answer:()=>asked.length===1?slow.promise:'回复'+asked.length});
  join();both('第一题');await flush();
  for(const text of ['停止群聊','停止群聊。','/STOP','<@!bot> /stop']){
    both(text,'a','other');
    workers.forEach((w,i)=>w.message({...msg(i,text),rawEventType:'GROUP_AT_MESSAGE_CREATE'}));
  }
  assert.equal(states.filter(x=>x.state==='left').length,0);
  assert.equal(asked[0].signal.aborted,false);
  slow.resolve('继续');await flush();
  assert.equal(sent.length,10);
  tick(1);both('再聊一轮','a','other');await flush();
  assert.equal(sent.length,20);
  assert.doesNotMatch(JSON.stringify(asked),/停止群聊|\/stop/i);
});

test('an interjection cancels stale generation and the panel can remove one group',async()=>{
  const slow=Promise.withResolvers();
  const {workers,asked,join,both,sent,tick}=pair({answer:job=>job.history.at(-1).text==='第一题'?slow.promise:'新答'+asked.length});
  join();join('b');both('第一题');await flush();
  both('换题','a','other');await flush();
  assert.ok(asked[0].signal.aborted);
  slow.resolve('过期答复');await flush();
  assert.equal(sent.length,10);
  assert.ok(sent.every(x=>x.text.startsWith('新答')));
  tick(1);both('正在思考');
  workers.forEach(w=>w.control({type:'groupRelay',room:'a'.repeat(32),action:'leave'}));
  both('不再回复');both('继续','b');await flush();
  assert.equal(sent.length,20);
  assert.ok(sent.slice(-10).every(x=>x.target.targetId.startsWith('b')));
});

test('proactive is per-group, daytime, after quiet, one exchange until a human speaks',async()=>{
  const {join,tick,sent,asked,both}=pair();
  join();join('b',true);
  tick(44);await flush();assert.deepEqual(sent,[]);
  tick(2);await flush();
  assert.deepEqual(sent.map(x=>[x.target,x.seq]),alternating.map(i=>[{scope:'group',targetId:'b'+i},undefined]));
  assert.equal(asked[0].opening,true);
  assert.equal(asked[1].history.at(-1).speaker,'astra');
  tick(60*24);await flush();assert.equal(sent.length,10);
  both('我来了','b');await flush();
  tick(12*60);await flush();assert.equal(sent.length,20);
  tick(12*60);await flush();assert.equal(sent.length,30);
});

test('repeat alternates openers across restore and midnight, respecting the last confirmed send and daily limit',async()=>{
  const slow=Promise.withResolvers();
  const {workers,join,tick,asked,sent,states}=pair({deliver:()=>sent.length===10?slow.promise:undefined});
  const settings={quietMinutes:3,dailyLimit:2,repeat:true};
  join('a',true,settings);tick(3);await flush();
  tick(2);slow.resolve();await flush();
  tick(1);await flush();assert.equal(sent.length,10);
  const saved=states.find(x=>x.state==='schedule');
  assert.equal(saved.whaleNext,true);
  workers.forEach((w,i)=>{
    w.reset();
    w.control({...saved,type:'groupRestore',target:'a'+i,proactive:true,...settings});
  });
  tick(3);await flush();
  assert.deepEqual(sent.slice(10).map(x=>x.i),alternating.map(i=>1-i));
  tick(3);await flush();assert.equal(sent.length,20);
  tick(24*60);await flush();
  assert.deepEqual(asked.filter(x=>x.opening).map(x=>x.role),['astra','whale','astra']);
  assert.deepEqual(states.filter(x=>x.state==='schedule').map(x=>[x.attempts,x.waiting,x.whaleNext]),
    [[1,true,true],[2,true,false],[1,true,true]]);
});

test('repeat honors quiet time even with empty generations, and switching it off restores waiting',async()=>{
  const {join,tick,toggle,asked,sent}=pair({answer:()=>''});
  join('a',true,{quietMinutes:3,dailyLimit:3});
  tick(3);await flush();tick(3);await flush();assert.equal(asked.length,1);
  toggle(true,'a',{repeat:true});tick(3);await flush();
  tick(2);await flush();assert.equal(asked.length,2);
  toggle(true,'a',{repeat:false});tick(3);await flush();
  assert.equal(asked.length,2);
  assert.deepEqual(sent,[]);
});

test('90 minutes of silence allows five alternating rounds of at most five posts each per day',async()=>{
  const {join,tick,asked,sent,states}=pair();
  join('a',true,{quietMinutes:90,dailyLimit:5,repeat:true});
  for(let round=0;round<5;round++){
    tick(89);await flush();assert.equal(sent.length,round*10);
    tick(1);await flush();
    assert.deepEqual(sent.slice(round*10).map(x=>x.i),alternating.map(i=>(round+i)%2));
  }
  tick(90);await flush();
  assert.equal(sent.length,50);
  assert.deepEqual(asked.filter(x=>x.opening).map(x=>x.role),['astra','whale','astra','whale','astra']);
  assert.deepEqual(states.filter(x=>x.state==='schedule').map(x=>x.attempts),[1,2,3,4,5]);
  tick(15*60);await flush();
  assert.equal(asked.at(-10).role,'whale');
  assert.equal(states.filter(x=>x.state==='schedule').at(-1).attempts,1);
});

test('a human interrupts an ongoing opening, starts five fresh replies each and keeps the attempt spent',async()=>{
  const slow=Promise.withResolvers();
  const {join,tick,both,asked,sent}=pair({answer:()=>asked.length===3?slow.promise:'回话'+asked.length});
  join('a',true,{quietMinutes:1,dailyLimit:1,repeat:true});tick(1);await flush();
  both('大肥魚去邊玩');await flush();
  assert.ok(asked[2].signal.aborted);
  slow.resolve('已失效');await flush();tick(2);await flush();
  assert.deepEqual(sent.slice(2).map(x=>[x.i,x.seq]),alternating.map((i,k)=>[1-i,1+Math.floor(k/2)]));
  assert.ok(sent.slice(2).every(x=>x.target.msgId&&x.text!=='已失效'));
});

test('only a boolean switch on a paired room can start a fresh 45-minute quiet period',async()=>{
  const {join,setup,toggle,both,tick,sent}=pair();
  join();setup('b');
  toggle(true,'b');both('bbbbbbbb','b');
  toggle(true,'c');toggle('true');toggle(1);
  tick(55);await flush();assert.deepEqual(sent,[]);
  toggle(true);
  tick(44);await flush();assert.deepEqual(sent,[]);
  toggle(true);
  tick(1);await flush();
  assert.deepEqual(sent.map(x=>x.target.targetId),alternating.map(i=>'a'+i));
});

test('disabling a room cancels only its unsent proactive turn, not ordinary replies',async()=>{
  const slow=Promise.withResolvers();
  const {join,toggle,both,tick,asked,sent}=pair({answer:job=>job.opening?slow.promise:'回答'+asked.length});
  join('a',true);join('b',true);
  tick(45);await flush();
  toggle(false);
  assert.deepEqual(asked.map(x=>x.signal.aborted),[true,false]);
  slow.resolve('开场');await flush();
  assert.deepEqual(sent.map(x=>x.target.targetId),alternating.map(i=>'b'+i));
  tick(1);toggle(true);both('好呀');toggle(false);await flush();
  assert.deepEqual(sent.slice(10).map(x=>x.target.targetId),alternating.map(i=>'a'+i));
});

test('switching preserves the daily limit and waiting, including human replies while disabled',async()=>{
  const {join,toggle,tick,sent,both,states,workers}=pair();
  join('a',true);tick(45);await flush();
  const opening=states.find(x=>x.state==='schedule');
  toggle(false);toggle(true);tick(24*60);await flush();
  assert.equal(sent.length,10);
  toggle(false);both('午安');await flush();
  const saved=states.filter(x=>x.state==='schedule').at(-1);
  assert.deepEqual(saved,{...opening,waiting:false});
  workers.forEach((w,i)=>{
    w.reset();
    w.control({type:'groupRestore',room:saved.room,target:'a'+i,day:saved.day,waiting:saved.waiting,proactive:false});
  });
  toggle(true);tick(45);await flush();assert.equal(sent.length,30);
  toggle(false);both('再见');await flush();
  toggle(true);tick(45);await flush();assert.equal(sent.length,40);
});

test('each room reserves one attempt per opening before generation and waits for a human',async()=>{
  const {join,tick,states,sent,both,asked}=pair();
  join('a',true,{quietMinutes:1,dailyLimit:2});join('b',true,{quietMinutes:5,dailyLimit:1});
  const openings=()=>states.filter(x=>x.state==='schedule'&&x.waiting).map(x=>[x.room[0],x.attempts]);
  tick(1);
  assert.deepEqual(openings(),[['a',1]]);
  assert.equal(asked.length,0);
  await flush();assert.deepEqual(sent.map(x=>x.target.targetId),alternating.map(i=>'a'+i));
  tick(4);await flush();
  assert.deepEqual(openings(),[['a',1],['b',1]]);
  both('午饭吃什么');await flush();tick(1);await flush();
  assert.deepEqual(openings().at(-1),['a',2]);
  both('吃面吧');await flush();tick(1);await flush();
  assert.equal(openings().length,3);
  tick(24*60);await flush();
  assert.deepEqual(openings(),[['a',1],['b',1],['a',2],['a',1]]);
});

test('only interval changes restart quiet time, and edits or toggles cannot erase attempts',async()=>{
  const {join,toggle,tick,both,sent,states}=pair();
  join('a',true,{quietMinutes:10,dailyLimit:1});
  tick(9);toggle(true,'a',{quietMinutes:4,dailyLimit:1});
  tick(3);await flush();assert.equal(sent.length,0);
  tick(1);await flush();assert.equal(sent.length,10);
  both('好呀');await flush();
  tick(3);toggle(true,'a',{quietMinutes:4,dailyLimit:2});
  tick(1);await flush();assert.equal(sent.length,30);
  both('继续');await flush();
  toggle(false);toggle(true);toggle(true,'a',{quietMinutes:1,dailyLimit:2});
  tick(1);await flush();assert.equal(sent.length,40);
  assert.deepEqual(states.filter(x=>x.state==='schedule').map(x=>x.attempts),[1,1,2,2]);
});

test('restore respects saved and legacy attempts including unsuccessful openings',async()=>{
  const {workers,tick,states,asked,both,toggle}=pair({answer:()=>''});
  const day=new Date(2026,5,1).toDateString();
  for(const [i,w] of workers.entries()){
    for(const room of ['a','b'])w.control({type:'groupRestore',room:room.repeat(32),
      target:room+i,proactive:true,quietMinutes:1,dailyLimit:2,day,attempts:room==='a'?2:undefined});
  }
  tick(1);await flush();
  const saved=states.filter(x=>x.state==='schedule');
  assert.deepEqual(saved,[{i:0,state:'schedule',room:'b'.repeat(32),day,waiting:true,attempts:2,whaleNext:true}]);
  both('开饭了','b');await flush();tick(1);await flush();
  assert.equal(asked.filter(x=>x.opening).length,1);
  toggle(true,'a',{dailyLimit:3});tick(0);await flush();
  assert.equal(states.at(-1).attempts,3);
});

test('out-of-range or fractional schedule settings cannot enable proactive sends',async()=>{
  const {join,toggle,tick,sent}=pair();
  join();
  for(const quietMinutes of [0,1441,1.5,'1'])toggle(true,'a',{quietMinutes});
  for(const dailyLimit of [0,661,1.5,'1'])toggle(true,'a',{dailyLimit});
  tick(24*60);await flush();assert.equal(sent.length,0);
  toggle(true,'a',{quietMinutes:1440,dailyLimit:660});
  tick(60);await flush();assert.equal(sent.length,0);
  tick(23*60);await flush();assert.equal(sent.length,10);
});

test('no fallback push on failed replies, revoked groups or reset',async()=>{
  const {join,tick,sent,workers,both,states}=pair({deliver:()=>{throw Error('not confirmed');}});
  join('a',true);both('早');await flush();
  assert.equal(sent.length,1);
  assert.ok(sent[0].target.msgId);
  assert.equal(states.at(-1).state,'failed');
  workers[1].raw({eventType:'GROUP_MSG_REJECT',data:{group_openid:'a1'}});
  tick(55);await flush();assert.equal(sent.length,1);
  workers[0].raw({eventType:'GROUP_DEL_ROBOT',data:{group_openid:'a0'}});
  both('已退群');await flush();assert.equal(sent.length,1);
  join('b',true);workers.forEach(w=>w.control({type:'groupStop'}));
  both('已经停用','b');tick(55);await flush();assert.equal(sent.length,1);
});

test('a mention marker or a forwarded code cannot grant the pair access',async()=>{
  const {workers:[a,b],msg,setup,sent,both,tick,states}=pair();
  setup('a',true);
  a.message(msg(0,'<@!123> 同聊 aaaaaaaa'));
  b.message(msg(1,'同聊 aaaaaaaa'));
  tick(1);
  a.message(msg(0,'同聊 aaaaaaaa','x'));
  both('测试');tick(60);await flush();
  assert.deepEqual(sent,[]);
  assert.equal(states.some(x=>x.state==='ready'),false);
});

test('an explicit mention selects just that bot, and connection loss cancels pending replies',async()=>{
  const {workers:[a,b],join,msg,both,sent,states}=pair();
  join();
  b.message({...msg(1,'<@!789> 想吃什么'),mentions:[{is_you:true}]});
  await flush();
  assert.equal(sent.length,1);
  assert.equal(sent[0].i,1);
  both('下午茶');a.reset();b.reset();await flush();
  assert.equal(sent.length,1);
  assert.equal(states.at(-1).state,'reset');
});

test('a rejected proactive send disables pushes but not future anchored replies',async()=>{
  const {join,tick,both,sent,states}=pair({deliver:target=>{if(!target.msgId)throw Error('denied');}});
  join('a',true);tick(46);await flush();
  assert.equal(states.at(-1).state,'blocked');
  assert.equal(sent.length,1);
  both('晚餐');await flush();tick(24*60);await flush();
  assert.equal(sent.length,11);
  assert.ok(sent.slice(1).every(x=>x.target.msgId));
});

test('two participants within one QQ timestamp leave the latest turn in control',async()=>{
  const {join,workers,msg,asked,sent}=pair({delaySync:true});
  join();
  for(const [i,w] of workers.entries()){
    w.message(msg(i,'去吃晚餐'));
    w.message({...msg(i,'我想吃拉面'),author:{id:'other'+i}});
  }
  await flush();
  assert.equal(sent.length,10);
  assert.deepEqual(asked[0].history.map(x=>x.text),['去吃晚餐','我想吃拉面']);
  assert.deepEqual(sent.map(x=>x.target.msgId),alternating.map(i=>i?'msg1-6':'msg0-4'));
});

test('bare and prefixed codes, full-width spaces and QQ timestamps pair via the installed SDK',async()=>{
  for(const content of ['a1b2c3d4','同聊 a1b2c3d4','同聊a1b2c3d4',' 同聊　 A1B2C3D4 ']){
    const {workers,states,sent,asked,msg}=pair();
    for(const w of workers)w.control({type:'groupSetup',code:'a1b2c3d4',room:'c'.repeat(32),proactive:true});
    for(const [i,w] of workers.entries()){
      const m=msg(i,content);
      const {msg:incoming}=dispatchEvent('GROUP_MESSAGE_CREATE',{
        id:m.messageId,author:{member_openid:m.author.id},group_openid:m.groupOpenid,content,
        timestamp:i?String(Date.parse(m.timestamp)/1000):m.timestamp
      },'test');
      w.message({...incoming,replyTarget:m.replyTarget});
    }
    assert.deepEqual(states.filter(x=>x.state==='ready').map(x=>x.target).sort(),['a0','a1']);
    assert.ok(states.filter(x=>x.state==='ready').every(x=>x.proactive));
    assert.doesNotMatch(JSON.stringify(states),/a1b2c3d4|friend/i);
    await flush();
    assert.deepEqual([...sent,...asked],[]);
  }
});

test('a wrong code or stale event explains the failure without exposing content and allows retry',()=>{
  const {workers:[a,b],setup,states,msg,both}=pair();
  setup();
  a.message(msg(0,'abcde123'));
  b.message({...msg(1,'aaaaaaaa'),timestamp:'invalid'});
  assert.deepEqual(states.map(s=>s.state),['mismatch','invalid']);
  assert.doesNotMatch(JSON.stringify(states),/abcde123|friend/);
  a.message(msg(0,'aaaaaaaa'));
  const later=msg(1,'aaaaaaaa');
  b.message({...later,timestamp:Date.parse(later.timestamp)+2000});
  assert.ok(states.some(s=>s.state==='different'));
  assert.equal(states.some(s=>s.state==='ready'),false);
  both('aaaaaaaa');
  assert.equal(states.filter(s=>s.state==='ready').length,2);
});

test('restore uses only the approved local target with no prior history, code, or replay',async()=>{
  const {workers,both,sent,asked,tick,states}=pair();
  const restore=()=>workers.forEach((w,i)=>w.control({type:'groupRestore',room:'b'.repeat(32),
    target:'b'+i,proactive:true,waiting:true,day:''}));
  restore();restore();
  tick(60*24);await flush();
  assert.equal(states.filter(s=>s.state==='restored').length,2);
  both('没配对的群','a');await flush();
  assert.equal(asked.length,0);
  both('新消息','b');await flush();
  assert.deepEqual(asked[0].history,[{speaker:'群友1',text:'新消息'}]);
  assert.deepEqual(sent.map(x=>x.target.targetId),alternating.map(i=>'b'+i));
  assert.ok(states.some(s=>s.state==='schedule'&&!s.waiting&&s.i===0));
  tick(46);await flush();
  const schedule=states.filter(s=>s.state==='schedule').at(-1);
  assert.ok(schedule.waiting&&schedule.day);
  workers.forEach((w,i)=>{
    w.reset();
    w.control({type:'groupRestore',room:'b'.repeat(32),target:'b'+i,proactive:true,waiting:false,day:schedule.day});
  });
  tick(60);await flush();
  assert.equal(sent.length,20);
  both('重连后','b');await flush();
  assert.deepEqual(asked.at(-10).history,[{speaker:'群友1',text:'重连后'}]);
});

test('an @ with the current code only inspects that bot’s receiving scope, even when QQ says all',async()=>{
  for(const [value,state] of [['only_mention','scopeMention'],['mention_and_context','scopeContext'],
      ['all','scopeAll'],[null,'scopeUnknown']]){
    const queries=[];
    const {workers,setup,states,msg,both,asked,sent}=pair({scope:async id=>{
      queries.push(id);
      if(!value)throw Error('not available');
      return value;
    }});
    setup('a',true);
    workers.forEach((w,i)=>{
      w.message({...msg(i,'aaaaaaaa'),mentions:[{is_you:false}]});
      w.message({...msg(i,'aaaaaaab'),rawEventType:'GROUP_AT_MESSAGE_CREATE'});
      w.message({...msg(i,'<@other> aaaaaaaa'),rawEventType:'GROUP_AT_MESSAGE_CREATE'});
    });
    await flush();
    assert.deepEqual(queries,['a0','a1']);
    assert.equal(states.filter(x=>x.state===state).length,2);
    assert.equal(states.some(x=>x.state==='ready'),false);
    assert.deepEqual([...asked,...sent],[]);
    both('aaaaaaaa');
    assert.equal(states.filter(x=>x.state==='ready').length,2);
  }
});

test('updated QQ receive scope and proactive permission events affect only their own group',async()=>{
  const {workers,join,both,sent,states,tick}=pair();
  join('a',true);join('b',true);
  workers[0].raw({eventType:'GROUP_BOT_RECV_SCOPE_CHANGE',data:{group_openid:'a0',recv_msg_setting:'only_mention'}});
  workers[1].raw({eventType:'GROUP_BOT_PROACTIVE_MSG_CHANGE',data:{group_openid:'b1',allow_proactive_msg:false}});
  tick(55);both('不再接收','a');await flush();
  assert.deepEqual(sent,[]);
  assert.equal(states.filter(x=>x.state==='left').length,2);
  both('正常接收','b');await flush();
  assert.equal(sent.length,10);
});
