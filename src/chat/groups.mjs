import {createHash} from 'node:crypto';
import {sensitive} from '../memory/guards.mjs';
import {typingPause} from './replies.mjs';

const minute=60000,roundLimit=2*5;
const daytime=date=>date.getHours()>=10&&date.getHours()<21;
const identifier=v=>typeof v==='string'&&v.length>0&&v.length<=256;
function eventTime(value){
  const ms=/^\d{10}$/.test(value)?Number(value)*1000:/^\d{13}$/.test(value)?Number(value):Date.parse(value);
  return Math.floor(ms/1000)*1000;
}

// Each selected worker must hear the local panel's one-use code in an ordinary group
// message. QQ member, group and reply IDs never cross the application boundary.
export function createGroups({role,ask,send,relay,status,scope,getName,now=Date.now,pause=typingPause}){
  const peer=role==='astra'?'whale':'astra';
  const help=role==='astra'?'唔使 @，直接傾就得。想淨係一位答就 @ 佢。發 /來個話題 換個話題。群內唔支援私聊指令。':
    '无需 @，直接聊就好。只想让一位回答就 @ 她。发 /来个话题 换个话题。群里不能用私聊指令。';
  const rooms=new Map(),seen=new Set();
  let pending,requests=[];
  const find=id=>[...rooms.values()].find(r=>r.id===id);
  const schedules=r=>role==='astra'||r.mode==='whale';
  function tell(r,action,data){
    if(r.mode==='both'&&!r.verifyOnly)relay({room:r.room,action,...data});
  }
  function reset(notify=true){
    if(notify&&(rooms.size||pending))status('reset');
    for(const r of rooms.values())r.job?.abort();
    rooms.clear();seen.clear();pending=undefined;
  }
  function expire(){
    if(pending&&now()>=pending.expires){
      const old=pending;
      pending=undefined;
      tell(old,'leave');
      status('expired',old.room);
    }
  }
  async function readName(r){
    if(!getName)return;
    let name;
    try{name=await getName(r.id);}catch{return;}
    if(rooms.get(r.room)!==r||typeof name!=='string')return;
    const groupName=name.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu,' ').trim();
    if(identifier(groupName))status('name',r.room,{groupName});
  }
  function activate(){
    if(!pending?.id)return;
    if(pending.mode==='both'){
      if(pending.peerAt===undefined)return;
      if(pending.at!==pending.peerAt)return status('different',pending.room);
    }
    const {id,room,mode,proactive,at,quietMinutes,dailyLimit,repeat}=pending;
    pending=undefined;
    rooms.set(room,{id,room,mode,proactive,at,quietMinutes,dailyLimit,repeat,attempts:0,whaleNext:false,last:now(),history:[],members:new Map()});
    status('ready',room,{target:id,proactive});
    void readName(rooms.get(room));
  }
  function schedule(r,waiting){
    if(!waiting&&!r.waiting)return;
    r.waiting=waiting;
    if(schedules(r))status('schedule',r.room,{waiting,day:r.day||'',attempts:r.attempts,whaleNext:r.whaleNext});
  }
  function leave(r,notify=true){
    r.job?.abort();rooms.delete(r.room);
    if(notify)tell(r,'leave');
    status('left',r.room);
  }
  function block(r,notify=true){
    r.proactive=false;
    if(r.push)r.job?.abort();
    if(notify)tell(r,'block');
    status('blocked',r.room);
  }
  async function checkScope(id,attempt){
    if(!scope||attempt.checking)return;
    attempt.checking=true;
    let setting;
    try{setting=await scope(id);}catch{}
    attempt.checking=false;
    if(pending!==attempt||attempt.at!==undefined||now()>=attempt.expires)return;
    status(setting==='all'?'scopeAll':setting==='only_mention'?'scopeMention':
      setting==='mention_and_context'?'scopeContext':'scopeUnknown',attempt.room);
  }
  function raw({eventType,data}){
    const removed=eventType==='GROUP_DEL_ROBOT'||eventType==='GROUP_ADD_ROBOT'||
      eventType==='GROUP_BOT_RECV_SCOPE_CHANGE'&&['only_mention','mention_and_context'].includes(data?.recv_msg_setting);
    const denied=eventType==='GROUP_MSG_REJECT'||
      eventType==='GROUP_BOT_PROACTIVE_MSG_CHANGE'&&data?.allow_proactive_msg===false;
    if(data?.group_openid&&pending?.id===data.group_openid&&removed){
      pending.expires=0;
      expire();
    }
    const r=find(data?.group_openid);
    if(!r)return;
    if(removed)leave(r);
    else if(denied)block(r);
  }
  function remember(r,speaker,text){
    r.last=now();
    r.history.push({speaker,text});
    if(r.history.length>12)r.history.shift();
  }
  function begin(r,turn,anchor,first,command){
    r.job?.abort();
    r.job=new AbortController();
    r.turn=turn;r.anchor=anchor;r.first=first;r.step=0;r.push=!anchor;r.command=command;
  }
  async function speak(r,solo=false){
    const {signal}=r.job;
    const {turn,step,push,anchor,command}=r;
    let sending=false;
    try{
      await pause(step?3500:1200,signal);
      if(signal.aborted)return;
      requests=requests.filter(t=>now()-t<minute);
      if(requests.length>=10)return;
      requests.push(now());
      const text=command==='help'?help:await ask({role,mode:r.mode,history:r.history.slice(),opening:push&&!step,signal});
      if(signal.aborted||!text||text.length>200||sensitive(text)||r.history.some(x=>x.speaker===role&&x.text===text))return;
      if(push&&(!r.proactive||!daytime(new Date(now()))))return;
      const target={scope:'group',targetId:r.id};
      if(!push)target.msgId=anchor;
      // Only a confirmed QQ receipt can hand the turn to the other bot.
      sending=true;
      await send(target,text,push?undefined:1+Math.floor(step/2));
      if(signal.aborted)return;
      if(command!=='help')remember(r,role,text);
      r.step++;
      status(push?'push':'reply',r.room);
      if(!solo&&!command)tell(r,'post',{turn,step:r.step,text,push});
    }catch{
      if(signal.aborted)return;
      if(push&&sending)block(r);
      else status('failed',r.room);
    }
  }
  function matched(r){
    if(!r.job||r.job.signal.aborted||r.push||r.synced===r.turn||r.other!==r.turn)return;
    r.synced=r.turn;
    if(r.first===role)void speak(r);
  }
  function control(item){
    const {room,code,action,turn,step,text,mode='both'}=item;
    if(item.type==='groupStop'&&room===undefined)return reset(false);
    if(typeof room!=='string'||!/^[a-f0-9]{32}$/.test(room))return;
    const r=rooms.get(room);
    if(item.type==='groupStop'){
      if(pending?.room===room)pending=undefined;
      r?.job?.abort();
      rooms.delete(room);
      return;
    }
    if((item.type==='groupRestore'||item.type==='groupSetup')&&mode!=='both'&&mode!==role)return;
    const {quietMinutes=r?.quietMinutes??45,dailyLimit=r?.dailyLimit??1,repeat=r?.repeat??false}=item;
    if(!Number.isInteger(quietMinutes)||quietMinutes<1||quietMinutes>1440||
       !Number.isInteger(dailyLimit)||dailyLimit<1||dailyLimit>660||typeof repeat!=='boolean')return;
    if(item.type==='groupRestore'){
      const {target:id,day,waiting,proactive,attempts=day?1:0}=item;
      if(!identifier(id)||r||pending?.room===room||find(id))return;
      if(!Number.isInteger(attempts)||attempts<0||attempts>660)return;
      rooms.set(room,{id,room,mode,proactive:proactive===true,waiting:waiting===true,day,attempts,quietMinutes,dailyLimit,repeat,whaleNext:item.whaleNext===true,
        last:now(),history:[],members:new Map()});
      status('restored',room);
      return void readName(rooms.get(room));
    }
    if(item.type==='groupSetup'){
      const {verifyOnly=false,expectedTarget}=item;
      if(typeof verifyOnly!=='boolean'||expectedTarget!==undefined&&(!verifyOnly||!identifier(expectedTarget)))return;
      if(typeof code==='string'&&/^[a-f0-9]{8}$/.test(code)&&!r)
        pending={room,code,mode,verifyOnly,expectedTarget,expires:now()+5*minute,proactive:item.proactive===true,quietMinutes,dailyLimit,repeat};
      return;
    }
    if(item.type==='groupProactive'){
      if(!r||typeof item.proactive!=='boolean')return;
      if(r.proactive!==item.proactive||r.quietMinutes!==quietMinutes){
        r.last=now();
        if(r.push)r.job?.abort();
      }
      r.proactive=item.proactive;
      r.quietMinutes=quietMinutes;
      r.dailyLimit=dailyLimit;
      r.repeat=repeat;
      return;
    }
    if(item.type!=='groupRelay')return;
    if(pending?.room===room&&action==='leave'){
      pending=undefined;
      return status('expired',room);
    }
    expire();
    if(pending?.room===room&&action==='pair'&&pending.mode==='both'&&!pending.verifyOnly){
      pending.peerAt=item.at;
      return activate();
    }
    if(!r)return;
    if(action==='leave')return leave(r,false);
    if(r.mode!=='both')return;
    if(action==='block')return block(r,false);
    if(action==='sync'){
      // QQ can timestamp two different messages in the same second.
      // Let local arrival order break ties, not the slower panel pipe.
      if(r.push||item.at>r.at)r.job?.abort();
      r.other=turn;
      return matched(r);
    }
    if(action==='open'){
      // Astra schedules both participants. Only the designated opener starts.
      if(role!=='whale'||!r.proactive||!daytime(new Date(now()))||!identifier(turn)||r.turn===turn||
         !['astra','whale'].includes(item.first)||!Number.isFinite(item.at)||item.at<r.last||
         r.at>item.at-r.quietMinutes*minute||r.waiting&&!r.repeat)return;
      r.waiting=true;r.last=now();
      begin(r,turn,null,item.first);
      if(item.first===role)void speak(r);
      return;
    }
    if(action!=='post'||r.command||!identifier(text)||!identifier(turn))return;
    if(!r.job||r.job.signal.aborted||turn!==r.turn||r.push!==item.push||step!==r.step+1||
       (step%2?r.first===role:r.first!==role)||step>roundLimit)return;
    r.step=step;
    remember(r,peer,text);
    if(step<roundLimit)void speak(r);
  }
  function message(msg){
    if(!pending&&!rooms.size)return;
    const {kind,groupOpenid:id,messageId,replyTarget:t,rawEventType,author}=msg;
    const at=eventTime(msg.timestamp);
    const direct=rawEventType==='GROUP_AT_MESSAGE_CREATE';
    if(kind!=='group'||!direct&&rawEventType!=='GROUP_MESSAGE_CREATE'||!identifier(id)||!identifier(messageId)||
       author?.isBot||msg.senderIsBot||
       t?.scope!=='group'||t.targetId!==id||t.msgId!==messageId||seen.has(messageId))return;
    expire();
    const r=find(id);
    if(!r&&!pending)return;
    seen.add(messageId);
    if(seen.size>500)seen.delete(seen.values().next().value);
    const content=typeof msg.content==='string'?msg.content.trim():'';
    const text=content.replace(/^(?:<@!?[\w-]+>\s*)+/,'');
    const mention=direct||Array.isArray(msg.mentions)&&msg.mentions.some(m=>m?.is_you);
    const tagged=mention||msg.mentions?.length||text!==content;
    const valid=identifier(author?.id)&&Number.isFinite(at)&&Math.abs(now()-at)<=minute;
    const token=/^(?:同聊\s*)?([a-f0-9]{8})$/i.exec(text.normalize('NFKC').trim())?.[1];
    if(token){
      if(!pending||msg.attachments?.length||pending.id&&pending.id!==id)return;
      if(pending.expectedTarget?pending.expectedTarget!==id:r)return;
      if(token.toLowerCase()!==pending.code)return status('mismatch',pending.room);
      if(!valid)return status('invalid',pending.room);
      if(tagged){
        if(mention&&!pending.id){
          status('mention',pending.room);
          void checkScope(id,pending);
        }
        return;
      }
      pending.at=at;
      if(pending.verifyOnly)return status('verified',pending.room,{target:id,at});
      pending.id=id;
      status('heard',pending.room);
      tell(pending,'pair',{at});
      return activate();
    }
    if(!r||!valid||at<r.at||r.history.some(x=>x.text===text&&(x.speaker===role||x.speaker===peer)))return;
    // Retired commands must not unpair a room or interrupt a pending reply.
    if(/^(?:停止群聊。?|\/stop)$/i.test(text))return;
    r.job?.abort();
    r.last=now();r.at=at;
    const command=/^\/群聊[說说]明$/.test(text)?'help':/^\/(?:來個話題|来个话题)$/.test(text)?'topic':null;
    if(!text||text.length>500||tagged&&!mention||msg.attachments?.length||!command&&text.startsWith('/')||/^同聊\s/.test(text)||sensitive(text))return;
    if(command!=='help'){
      if(!r.members.has(author.id))r.members.set(author.id,'群友'+(r.members.size+1));
      remember(r,r.members.get(author.id),command==='topic'?'给大家出个轻松有趣的新话题吧。':text);
    }
    schedule(r,false);
    // Match the same public utterance without sharing its text or QQ identifiers.
    const turn=createHash('sha256').update(at+'\n'+text).digest('hex');
    begin(r,turn,messageId,/大肥[魚鱼]/.test(text)?'whale':'astra',command);
    if(mention||r.mode!=='both')return void speak(r,true);
    tell(r,'sync',{turn,at});
    matched(r);
  }
  function tick(){
    expire();
    const date=new Date(now());
    if(!daytime(date))return;
    const day=date.toDateString();
    for(const r of rooms.values()){
      const attempts=r.day===day?r.attempts:0;
      if(!schedules(r)||!r.proactive||r.waiting&&!r.repeat||attempts>=r.dailyLimit||now()-r.last<r.quietMinutes*minute)continue;
      const first=r.mode==='both'?(r.whaleNext?'whale':'astra'):role;
      if(r.mode==='both')r.whaleNext=!r.whaleNext;
      r.last=now();r.day=day;r.attempts=attempts+1;schedule(r,true);
      begin(r,'idle-'+r.last,null,first);
      tell(r,'open',{turn:r.turn,first,at:r.last});
      if(first===role)void speak(r);
    }
  }
  return {control,message,raw,reset,tick};
}
