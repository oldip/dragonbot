import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {QQBot} from '@tencent-connect/qqbot-nodejs';
import {dispatchEvent} from '@tencent-connect/qqbot-nodejs/protocol';
test('Real Tencent SDK routes a simulated inbound message and preserves passive reply anchor',async()=>{
  const sdk = new QQBot({appId:'123456',appSecret:'offline-fixture'});
  const x=make();
  sdk.on('message',(_,msg)=>x.bot.handle(msg));
  const ev=dispatchEvent('C2C_MESSAGE_CREATE',{author:{user_openid:'owner'},id:'abc',content:'你好',timestamp:new Date().toISOString()},'offline');
  assert.equal(ev.action,'message');
  await sdk.handleInboundMessage(ev.msg);
  assert.deepEqual(x.sent,[[{scope:'c2c',targetId:'owner',msgId:'abc'},'echo 你好']]);
});
const event = (content, messageId='m1', id='owner', kind='c2c') => ({
  content,messageId,author:{id},senderId:id,kind,replyTarget:{targetId:id,scope:kind,msgId:messageId}
});
function make(owner='owner',custom={}){
  const sent=[], history=[], states=[], binding=[];
  const bot=createDialogue({owner,send:async(t,s)=>sent.push([t,s]),
    ask:async(h,s)=>{history.push([...h]);return {out:'echo '+s,tokens:3}},
    report:(name,d)=>states.push({name,...d}),setOwner:id=>binding.push(id), ...custom});
  return {bot,sent,history,states,binding};
}
test('No group, other users, spoofed targets, duplicate events or secret-like text sent to model',async()=>{
 const {bot,history,sent}=make();
 await bot.handle(event('hi','a','owner','group'));
 await bot.handle(event('hi','b','other'));
 await bot.handle({...event('hi','c'),replyTarget:event('hi','c','other').replyTarget});
 await bot.handle(event('hi','d'));
 await bot.handle(event('hi','d'));
 assert.equal(sent.length,1);
 await bot.handle(event('sk-' + 'x'.repeat(25),'secret'));
 assert.equal(history.length,1);
 assert.equal(sent.length,2);
 assert.equal(sent[0][0].targetId,'owner');
});
test('Private pairing requires correct local PIN when no openid was provided',async()=>{
 const {bot,history,sent,states,binding}=make('');
 bot.ready();
 const pin=states[0].pin;
 assert.equal(pin.length,8);
 await bot.handle(event('no','0','stranger'));
 await bot.handle(event('绑定 '+pin,'a','stranger','group'));
 assert.equal(sent.length,0);
 await bot.handle(event('绑定 '+pin,'1'));
 await bot.handle(event('绑定 '+pin,'2','stranger'));
 await bot.handle(event('hi','3'));
 assert.deepEqual(binding,['owner']);
 assert.equal(history.length,1);
 assert.equal(sent.length,2);
});
test('Messages stay ordered past the old 8-turn cap; slash commands are local',async()=>{
 const {bot,history,sent,states}=make();
 await Promise.all([bot.handle(event('one','1')),bot.handle(event('two','2'))]);
 assert.deepEqual(history[1].map(m=>m.content),['one','echo one']);
 for(let i=3;i<=12;i++)await bot.handle(event('hi',String(i)));
 assert.equal(history.at(-1).length,22);
 assert.equal(history.at(-1)[0].content,'one');
 await bot.handle(event('/帮助','h'));
 await bot.handle(event('/状态','s'));
 await bot.handle(event('/清空','r'));
 assert.equal(history.length,12);assert.equal(sent.length,15);assert.equal(states.at(-1).tokens,36);
 await bot.handle(event('new','n'));
 assert.equal(history.length,13);
 assert.equal(history.at(-1).length,0);
 assert.equal(sent.at(-1)[1],'echo new');
});
test('Provider failures and send errors do not echo sensitive messages',async()=>{
 const x=make('owner',{ask:async()=>{throw Object.assign(new Error('nonpublic'),{http:401})}});
 await x.bot.handle(event('hi'));
 assert.equal(x.states.at(-1).name,'apiError');
 assert.ok(!JSON.stringify([x.sent,x.states]).includes('nonpublic'));
 const y=make('owner',{send:async()=>{throw new Error('send failure')}});
 await y.bot.handle(event('hi'));
 assert.equal(y.states.at(-1).name,'sendError');
});
test('QQ and the panel distinguish model timeouts from connection failures without raw proxy errors',async()=>{
  for(const [properties,network,match] of [
    [{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}},'timeout',/API 回复超时/],
    [{http:504},'timeout',/API 回复超时/],
    [{code:'ECONNREFUSED'},'connection',/连不上 API/],
    [{subscription:'timeout'},'timeout',/订阅回复超时/],
    [{subscription:'connection'},'connection',/连不上订阅服务/]
  ]){
    const x=make('owner',{ask:async()=>{throw Object.assign(Error('private.invalid'),properties);}});
    await x.bot.handle(event('周末散步去哪好呀'));
    assert.match(x.sent[0][1],match);
    assert.equal(x.states.at(-1).network,network);
    assert.doesNotMatch(JSON.stringify([x.sent,x.states]),/private\.invalid|合成失败/);
  }
});
