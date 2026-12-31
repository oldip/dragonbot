import test from 'node:test';
import assert from 'node:assert/strict';
import {installCompanion} from '../../src/companion.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {answer,phoneAnswer} from '../../src/chat/model.mjs';
import {forCall,subscriptionProvider} from '../../src/chat/provider.mjs';
import {initial} from '../../src/memory/memory.mjs';
import {CodexSession} from '../../src/subscription/codex.mjs';
import {createPhoneSession} from '../../src/subscription/text.mjs';

installCompanion({id:'c'.repeat(32),name:'小满',personality:'虚构的旅伴',localAsr:true,
  chatSource:'api',callSource:'subscription',voiceModel:'test-voice',voiceEffort:'low'});

function mockThreads(t,onTurn){
  const tasks=[],clients=[],closed=new Set();
  t.mock.method(globalThis,'fetch',()=>assert.fail('no API request'));
  t.mock.method(CodexSession.prototype,'start',async function(){
    this.threadId='offline-'+clients.length;
    clients.push(this);
  });
  t.mock.method(CodexSession.prototype,'close',async function(){closed.add(this.threadId);});
  t.mock.method(CodexSession.prototype,'rpc',async function(method,p){
    if(method==='thread/start'){
      assert.equal(p.ephemeral,true);
      assert.equal(p.model,'test-voice');
      this.rules=p.developerInstructions;
      return {model:p.model,thread:{id:this.threadId,ephemeral:true},sandbox:{type:'readOnly'}};
    }
    if(method==='turn/interrupt')return {};
    assert.equal(method,'turn/start');
    assert.equal(p.threadId,this.threadId);
    assert(!closed.has(p.threadId));
    const input=JSON.parse(p.input[0].text);
    tasks.push({id:p.threadId,rules:this.rules,input,text:p.input[0].text});
    if(onTurn)return onTurn(this,tasks.length);
    if(input.at(-1).text==='等待中')return {};
    const text=JSON.stringify({out:'好呀。',ja:'いいよ。',tone:'warm',searchQuery:''});
    this.emit('notice','thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:30,inputTokens:20,cachedInputTokens:10}}});
    this.emit('notice','turn/completed',{turn:{status:'completed',items:[{type:'agentMessage',text}]}});
    return {};
  });
  return {tasks,clients,closed};
}

function streamingPhone(t){
  const call=new AbortController(),session=createPhoneSession(call.signal);
  t.after(()=>call.abort());
  const lines=[],deltas=[];
  let emit;
  const {tasks}=mockThreads(t,(client,index)=>{
    const threadId=client.threadId,turnId='turn-'+index;
    emit=(name,data)=>client.emit('notice',name,{threadId,turnId,...data});
    // Simulate a stale notification on this thread before the RPC acknowledgement.
    if(index>1)emit('turn/completed',{turnId:'turn-1',turn:{id:'turn-1',status:'failed'}});
    emit('turn/started',{turn:{id:turnId}});
    return {turn:{id:turnId}};
  });
  const start=async(question,signal)=>{
    const payload={input:question,text:{format:{name:'astra_phone_reply',schema:{type:'object'}}}};
    const result=subscriptionProvider('',payload,{signal,onTextDelta:piece=>deltas.push(piece),
      phone:{send:session.send,opening:{},lines,data:{},question}},'test-voice');
    await new Promise(resolve=>setImmediate(resolve));
    return {result,emit};
  };
  return {start,deltas,lines,tasks,session};
}

test('only final subscription phone deltas reach the current turn before completion, preserving the full reply and usage',async t=>{
  const {start,deltas,lines,tasks}=streamingPhone(t);
  const first=await start('今天听什么？');
  const item={type:'agentMessage',id:'answer',phase:'final_answer'};
  const push=(id,delta,extra={})=>first.emit('item/agentMessage/delta',{itemId:id,delta,...extra});
  for(const phase of ['commentary','partial_answer',null]){
    first.emit('item/started',{item:{...item,id:'other',phase}});
    push('other','不要念。');
  }
  first.emit('item/started',{item});
  first.emit('item/reasoning/textDelta',{itemId:item.id,delta:'推理'});
  push(item.id,'其他伙伴',{threadId:'wrong'});
  push(item.id,'上一轮',{turnId:'wrong'});
  push('other','其他消息');
  push(item.id,'{"out":"听');
  push(item.id,'二胡。"}');
  assert.deepEqual(deltas,['{"out":"听','二胡。"}']);
  const text=deltas.join('');
  first.emit('item/completed',{item:{...item,text}});
  push(item.id,'重复的末尾。');
  first.emit('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:40,inputTokens:24,cachedInputTokens:10}}});
  first.emit('turn/completed',{turn:{status:'completed',items:[{...item,phase:'commentary',text:'旁白'}]}});
  const result=await first.result;
  assert.equal(result.output[0].content[0].text,text);
  assert.equal(result.usage.input_tokens_details.cached_tokens,10);
  lines.push(['对方','今天听什么？'],['我','听二胡。']);
  const next=await start('那明天呢？');
  assert.equal(tasks[0].id,tasks[1].id);
  first.emit('item/started',{item});
  push(item.id,'串轮。');
  first.emit('turn/completed',{turn:{status:'failed'}});
  next.emit('item/started',{item});
  next.emit('item/agentMessage/delta',{itemId:item.id,delta:'{"out":'});
  next.emit('error',{willRetry:true});
  next.emit('item/started',{item});
  next.emit('item/agentMessage/delta',{itemId:item.id,delta:'重试。'});
  const final='{"out":"听小提琴。"}';
  next.emit('turn/completed',{turn:{status:'completed',items:[{...item,text:final}]}});
  assert.equal((await next.result).output[0].content[0].text,final);
  assert.equal(deltas.join(''),text+'{"out":');
});

test('switching a camera during early playback finishes this answer and retires the old thread',async t=>{
  const {start,session,tasks,lines}=streamingPhone(t);
  const question='换个角度看看？',text='{"out":"小猫真可爱。"}';
  const finish=async current=>{
    current.emit('turn/completed',{turn:{status:'completed',items:[{type:'agentMessage',text}]}});
    assert.equal((await current.result).output[0].content[0].text,text);
  };
  const first=await start(question);
  session.reset({finishTurn:true});
  await finish(first);
  lines.push(['对方',question],['我','小猫真可爱。']);
  await finish(await start('现在呢？'));
  assert.notEqual(tasks[0].id,tasks[1].id);
});
test('resetting or interrupting a subscription phone turn stops delayed speech, and legacy replies still work',async t=>{
  const {start,deltas,session}=streamingPhone(t);
  for(const reset of [false,true]){
    const job=new AbortController();
    const {result,emit}=await start('等等。',job.signal);
    emit('item/started',{item:{type:'agentMessage',phase:'final_answer',id:'answer'}});
    if(reset)session.reset();else job.abort();
    emit('item/agentMessage/delta',{itemId:'answer',delta:'不要念。'});
    await assert.rejects(result,{name:'AbortError'});
  }
  const {result,emit}=await start('继续。');
  const text='{"out":"好呀。"}';
  emit('turn/completed',{turn:{status:'completed',items:[{type:'agentMessage',text}]}});
  assert.equal((await result).output[0].content[0].text,text);
  assert.deepEqual(deltas,[]);
});

test('subscription replies follow actual playback, rebuilding only from the accepted timeline on interruption or change of view',async t=>{
  const {tasks,closed}=mockThreads(t);
  const ac=new AbortController(),subscriptionPhone=createPhoneSession(ac.signal);
  let hooks;
  const bot=createDialogue({owner:'fixture',report(){},send:()=>assert.fail('no QQ'),
    openStorage:()=>({load:()=>({...initial(Date.now()),webMode:'off'}),save(){}}),
    voiceFactory:h=>{hooks=h;return {stop(){}};},ask:(history,text,ctx)=>answer('',history,text,ctx)});
  bot.localReady('paused');t.after(()=>{ac.abort();bot.disconnect();});
  const callContext=await hooks.readContext();
  const delegate=forCall(hooks.delegate),history=[];
  async function say(question,extra={},played=true){
    const r=await delegate({question,history,callTimeline:history.slice(),callContext,hybrid:true,language:'zh',
      alive:()=>true,subscriptionPhone,...extra});
    assert.equal(r.usage.cached,10);
    if(played)history.push({user:question,assistant:r.out});
    return tasks.at(-1);
  }
  const first=await say('小船叫月桂。');
  for(let i=0;i<8;i++){
    const next=await say('涂第'+i+'层颜色。');
    assert.equal(next.id,first.id);
    assert.doesNotMatch(next.text,/月桂|本次通话/);
  }
  const interrupted=await say('这个没播完。',{},false);
  const resumed=await say('刚才说到哪儿了？');
  assert.notEqual(interrupted.id,resumed.id);
  assert(closed.has(interrupted.id));
  assert.match(resumed.text,/月桂.*第7层/);
  assert.doesNotMatch(resumed.text,/没播完/);
  subscriptionPhone.reset();
  const view=await say('看这里。',{subscriptionView:'墙上有橙色的画。',screen:true});
  assert.notEqual(view.id,resumed.id);
  const change=await say('换了一幅。',{subscriptionView:'墙上是蓝色的画。',screen:true});
  assert.equal(change.id,view.id);
  assert.match(change.text,/蓝色的画/);
  assert.match(change.rules,/旧画面只用于回忆/);
  assert.doesNotMatch(change.text,/橙色的画/);
  const waiting=await say('又换了。');
  assert.equal(waiting.id,view.id);
  assert.match(waiting.input[0].text,/"当前画面":null/);
  await say('又翻了一页。',{subscriptionView:'这轮没播完的绿画。',screen:true},false);
  const rebuilt=await say('先前是什么颜色？',{subscriptionView:'现在挂了一幅白画。',screen:true});
  assert.notEqual(rebuilt.id,change.id);
  assert.match(rebuilt.input[0].text,/旧画面.*橙色的画.*蓝色的画/);
  assert.match(rebuilt.input[1].text,/当前画面.*白画/);
  assert.doesNotMatch(rebuilt.text,/绿画|又翻了一页/);
  subscriptionPhone.reset();
  assert(closed.has(rebuilt.id));
  const audio=await say('关掉画面继续。');
  assert.notEqual(audio.id,rebuilt.id);
  assert.doesNotMatch(audio.text,/橙色的画|蓝色的画|白画|绿画/);
  history.push({assistant:'天气真好。'});
  const afterAside=await say('是呀。');
  assert.notEqual(afterAside.id,audio.id);
  assert.match(afterAside.text,/天气真好/);
  ac.abort();
  assert(closed.has(afterAside.id));
});

test('timed visual records reuse the subscription and do not replay copies of aging snapshots on rebuild',async t=>{
  const {tasks}=mockThreads(t);
  const ac=new AbortController(),subscriptionPhone=createPhoneSession(ac.signal);
  t.after(()=>ac.abort());
  const send=forCall(phoneAnswer),history=[];
  async function ask(question,subscriptionView,played=true){
    await send('',history,question,{language:'zh',subscriptionPhone,subscriptionView});
    if(played)history.push({role:'user',content:question},{role:'assistant',content:'好呀。'});
    return tasks.at(-1);
  }
  const a=await ask('这是什么？','当前画面（约1秒前拍摄）：有蓝伞。\n此前画面（约4秒前，仅作回忆）：手里有水杯。');
  const b=await ask('再看一下。','本轮未取得新画面，以下仅作回忆。\n此前画面（约6秒前，仅作回忆）：有蓝伞。');
  assert.equal(b.id,a.id);
  assert.match(b.input[0].text,/画面记录.*未取得新画面.*蓝伞/);
  assert.doesNotMatch(b.text,/水杯/);
  await ask('等一下。','当前画面（约1秒前拍摄）：有白伞。',false);
  const c=await ask('换了什么？','当前画面（约1秒前拍摄）：手里有苹果。\n此前画面（约9秒前，仅作回忆）：有蓝伞。');
  assert.notEqual(c.id,b.id);
  assert.equal(c.text.match(/蓝伞/g)?.length,1);
  assert.doesNotMatch(c.text,/水杯|白伞|约6秒前/);
  assert.match(c.text,/苹果.*约9秒前/);
});
test('concurrent subscriptions never share threads or stale instructions and an aborted turn is discarded',async t=>{
  const {tasks,closed}=mockThreads(t);
  const a=new AbortController(),b=new AbortController();
  const send=forCall(phoneAnswer);
  const one=createPhoneSession(a.signal),two=createPhoneSession(b.signal);
  const ask=(subscriptionPhone,question,ctx={},history=[])=>send('',history,question,{language:'zh',subscriptionPhone,...ctx});
  const first=[{role:'user',content:'你好。'},{role:'assistant',content:'好呀。'}];
  await ask(one,'你好。',{time:'12:01',notes:[{text:'喜欢二胡'}]});
  await ask(two,'你好。',{time:'12:01',notes:[{text:'喜欢二胡'}]});
  assert.notEqual(tasks[0].id,tasks[1].id);
  await ask(one,'你好。',{time:'12:02',notes:[{text:'喜欢小提琴'}]},first);
  assert.notEqual(tasks[2].id,tasks[0].id);
  assert.doesNotMatch(tasks[2].text,/二胡/);
  await ask(one,'你好。',{language:'ja',time:'12:03',notes:[{text:'喜欢小提琴'}]},[...first,...first]);
  assert.notEqual(tasks[3].id,tasks[2].id);
  assert.notEqual(tasks[3].rules,tasks[2].rules);
  a.abort();
  assert(!closed.has(tasks[1].id));
  const job=new AbortController();
  const pending=ask(two,'等待中',{time:'12:05',notes:[{text:'喜欢二胡'}],signal:job.signal},first);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(tasks.at(-1).id,tasks[1].id);
  job.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert(closed.has(tasks[1].id));
  await ask(two,'继续。',{},first);
  assert.notEqual(tasks.at(-1).id,tasks[1].id);
  assert.doesNotMatch(tasks.at(-1).text,/等待中/);
  b.abort();
  await assert.rejects(ask(two,'已挂断'),{name:'AbortError'});
});
