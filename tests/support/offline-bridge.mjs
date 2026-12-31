// Synthetic transport used only by the two-companion integration test.
import {registerHooks} from 'node:module';
import {EventEmitter} from 'node:events';
import {Socket} from 'node:net';
import {createInterface} from 'node:readline';
import {appendFileSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {createGroups} from '../../src/chat/groups.mjs';
import {typingPause} from '../../src/chat/replies.mjs';

const root=process.env.LOCALAPPDATA;
if(!basename(root||'').startsWith('qq-workers-')||process.env.OPENAI_API_KEY||
  process.env.ASTRA_QQ_LOCAL!==join(root,'local'))throw Error('fixture only');
Socket.prototype.connect=function(){throw Error('network disabled');};
let botId,bot,groupInput;
const second=()=>botId==='second';
const groupMetadata=/測試群名|测试群名|不存[進进]去|room-(?:first|second)/;
class FakeBot extends EventEmitter{
  constructor({appId}){super();botId=appId;bot=this;}
  api={get:async path=>{
    const id='room-'+botId;
    if(path!=='/v2/groups/'+id+'/info'||second())throw Error('group info denied');
    return {group_openid:id,group_name:'測試群名',group_finger_memo:'不存進去'};
  }};
  async start(){
    if(botId==='blocked')throw Object.assign(Error('denied'),{code:'GATEWAY_FATAL_CLOSE'});
    this.emit('ready');
    this.emit('message',{},{
      kind:'c2c',author:{id:'owner'},content:botId==='subscriber'?'去海边吗':second()?'岛上下雪了':'你好呀',messageId:botId,
      replyTarget:{scope:'c2c',targetId:'owner',msgId:botId}
    });
  }
  async send({target,content}){
    if(groupMetadata.test(content))throw Error('group metadata in reply');
    if(target.scope==='group')writeFileSync(join(root,target.msgId+'.group'),JSON.stringify({target,content,groupInput}));
    else writeFileSync(join(root,botId+'.reply'),content);
    return {id:'mock'};
  }
  stop(){}
}
globalThis.fetch=async(url,opts)=>{
  if(botId==='subscriber')throw Error('unexpected API');
  const {headers,body}=opts,packet=JSON.parse(body);
  if(groupMetadata.test(body))throw Error('group metadata in model request');
  const group=(packet.text?.format?.name??packet.response_format?.json_schema?.name)==='group_reply';
  const again=body.includes('今晚看星星吧');
  if(group){
    groupInput=packet.input??packet.messages;
    appendFileSync(join(root,botId+'.asks'),groupInput.at(-1).content+'\n');
  }
  if(second()){
    if(url!=='http://localhost:11434/v1/chat/completions'||headers.Authorization!=='Bearer alternate'||
      packet.model!=='fixture:latest')throw Error('wrong secondary provider');
    if(group)return Response.json({choices:[{message:{content:JSON.stringify({out:again?'我等雲散。':'我想加點焦糖。'})}}]});
    if(!body.includes('小满')||!body.includes('岛上下雪了')||
      /银龙|Astra|你好呀/.test(body))throw Error('wrong secondary');
    return Response.json({choices:[{message:{content:'小满回信'}}]});
  }
  if(url!=='https://api.openai.com/v1/responses'||headers.Authorization!=='Bearer primary')throw Error('wrong primary provider');
  if(group)return Response.json({status:'completed',output:[{type:'message',content:[
    {type:'output_text',text:JSON.stringify({out:again?'星星在云后。':'布丁要冻一点。'})}]}]});
  if(!body.includes('你好呀')||/小满|岛上下雪了/.test(body))throw Error('wrong primary');
  return Response.json({status:'completed',output:[{type:'message',content:[{text:JSON.stringify({out:'主账号回信'})}]}]});
};
globalThis.testBot=FakeBot;
// Keep asynchronous turn handoffs and cancellation without waiting for human typing speed.
globalThis.testGroups=options=>createGroups({...options,pause:(ms,signal)=>typingPause(Math.min(ms,20),signal)});
globalThis.testSubscription=async (packet,options)=>{
  if(options.model!=='fixture-chat')throw Error('wrong subscription model');
  if(options.effort!=='high'||options.window!==360000)throw Error('wrong subscription effort or budget');
  const text=JSON.stringify(packet);
  if(botId!=='subscriber'||!text.includes('去海边吗')||!text.includes('小雨')||/小满|岛上下雪了|你好呀|primary|alternate/.test(text))
    throw Error('wrong subscription request');
  return {status:'completed',output:[{type:'message',content:[{text:JSON.stringify({out:'一起去看海。'})}]}]};
};
globalThis.testScan=({onSuccess})=>{
  onSuccess(['first','second'].map(appId=>({appId,appSecret:'mock',userOpenid:'owner'})));
  return ()=>{};
};
registerHooks({resolve(specifier,context,next){
  if(specifier==='./chat/groups.mjs')return {
    shortCircuit:true,url:'data:text/javascript,export const createGroups=globalThis.testGroups'};
  if(specifier.endsWith('subscription/codex.mjs'))return {
    shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(`
      export async function checkSubscription(){
        const route=process.env.ASTRA_CODEX_ROUTE;
        if(route!=='local'&&route!=='remote:server-a')throw Error('wrong destination');
        const ssh=route!=='local';
        return {models:[{id:'fixture-chat',window:ssh?128000:272000,maxWindow:872000},
          {id:ssh?'ssh-only':'fixture-vision'}]};
      }
      export function closeSubscriptions(){}`)};
  if(specifier.endsWith('subscription/text.mjs'))return {
    shortCircuit:true,url:'data:text/javascript,export const subscriptionText=globalThis.testSubscription;export function createPhoneSession(){throw Error("unexpected phone")}export function frameReader(){return ()=>{throw Error("unexpected frame")}}export function createVisionSession(){throw Error("unexpected vision")}'};
  if(specifier.startsWith('@tencent-connect/'))writeFileSync(join(root,process.pid+'.sdk'),'loaded');
  if(specifier==='@tencent-connect/qqbot-nodejs')return {
    shortCircuit:true,url:'data:text/javascript,export const QQBot=globalThis.testBot,MediaFileType={}'};
  if(specifier==='@tencent-connect/qqbot-connector')return {
    shortCircuit:true,url:'data:text/javascript,export const startQrConnect=globalThis.testScan'};
  return next(specifier,context);
}});
await import('../../src/bridge.mjs');
createInterface({input:process.stdin,terminal:false}).on('line',line=>{
  const {type,tag,content,timestamp}=JSON.parse(line);
  if(type!=='fixtureGroup')return;
  // Both apps see the same event under different group, author and message IDs.
  const groupOpenid='room-'+botId,messageId=tag+'-'+botId;
  bot.emit('message',{},{
    kind:'group',rawEventType:'GROUP_MESSAGE_CREATE',groupOpenid,author:{id:'guest-'+botId},content,timestamp,messageId,
    replyTarget:{scope:'group',targetId:groupOpenid,msgId:messageId}
  });
});
