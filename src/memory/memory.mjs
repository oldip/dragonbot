import {randomInt} from 'node:crypto';
import {looksSecret,sensitive,compact,valid} from './guards.mjs';
import {clearFollowUps,dueFollowUp,followCommand,learnFollowUps,pruneFollowUps} from './follow-ups.mjs';
export {looksSecret,sensitive};
import {listNotes} from './recall.mjs';
const day=ms=>new Date(ms).toDateString();
export const outreach=Object.freeze({start:9,end:23,limit:6,checks:12,lookups:3,gapMinutes:90});
const nextCheck=ms=>ms+randomInt(45,76)*60000;
export function browsing(data){
  return data.enabled&&data.browseEnabled!==false&&(!data.webMode||data.webMode==='auto');
}
export function canBrowse(data){
  return browsing(data)&&(data.browsed??0)<outreach.lookups;
}
export function inWindow(ms){
  const hour=new Date(ms).getHours();
  return hour>=outreach.start&&hour<outreach.end;
}
export const localTime=ms=>new Date(ms).toLocaleString('zh-CN',{hour12:false});
export function initial(ms){
  return {version:2,notes:[],followUps:[],followSeq:0,enabled:true,waiting:false,previous:'',lastPush:0,
    day:day(ms),pushed:0,checks:0,browsed:0,browseEnabled:true,checkAt:nextCheck(ms),lastResult:''};
}
export function daily(data,ms){
  if(data.day!==day(ms)){data.day=day(ms);data.pushed=0;data.checks=0;data.browsed=0;}
}
export function eligible(data,ms){
  daily(data,ms);
  return data.enabled&&!data.waiting&&inWindow(ms)&&data.pushed<outreach.limit&&data.checks<outreach.checks&&
    ms>=data.checkAt&&(!data.lastPush||ms>=data.lastPush+outreach.gapMinutes*60000);
}
export function delay(data,ms){
  pruneFollowUps(data,ms);
  data.checkAt=nextCheck(ms);
  const next=data.followUps.find(f=>f.at>ms);
  if(next)data.checkAt=Math.max(ms+45*60000,Math.min(next.at,data.checkAt));
}
export function context(data,ms,mode,choice=dueFollowUp(data,ms)){
  const topic=mode==='test'?'':choice?.topic||'';
  const call=data.callSummary;
  return {notes:[],time:localTime(ms),mode,topic,previous:data.previous,
    ...(call?{callSummary:localTime(call.at)+' · '+call.text}:{})};
}
const declineStorage=/别记|不要留存|不留记录|别留记录|不要记录|不记录|不[要用必]记|别保存|不要保存|不许记|别存|不要存|忘了这|忘掉|保密/;
// Preserve the existing 忘记 guard. Match Traditional requests without
// dropping older statements like 我忘記關燈了 when reloading the vault.
const forgetRequest=/忘记|(?:^|[请請，。！？、,!?\s])忘記|忘記[这這那]/;
const noNote=/(?:不准|不要|别|不用|禁止|不许).{0,12}(?:记下|记住|记到|记录|存入|保存|留档|写入记忆)/;
const storageChars={別:'别',記:'记',錄:'录',許:'许',這:'这',準:'准',檔:'档',寫:'写',憶:'忆'};
export function declinesStorage(text,scope='turn'){
  // Ignore only the reminder, not a separate opt-out in the same message.
  // Removing 特别 leaves 不要特别记录 as 不要记录. Never edit the evidence.
  const wording=text.replace(/特[别別](?=[记記])/g,'')
    .replace(/(?:[别別]|不要|勿|不[准準许許能可])忘(?:[记記]|掉|了)/g,'…');
  if(scope!=='video'&&forgetRequest.test(wording))return true;
  const check=wording.replace(/[別記錄許這準檔寫憶]/g,c=>storageChars[c]);
  // A reminder may also contain a longer refusal such as 不要把这件事记下来.
  return declineStorage.test(check)||((scope==='note'||wording!==text)&&noNote.test(check));
}
// Only self-contained hobby statements can fill an empty model result.
// No inference from chat history, rejected corrections or partial replies.
const hobby=/^我(?:(?:最近|这阵子|这段时间)在(?:玩|追番|追剧|追(?= *《))|(?:平时|一直)?(?:很|最|特别)?喜欢(?:玩|喝)|最?喜欢的(?:游戏|动画|番剧|电影|音乐|饮料)是) *(《[\p{L}\p{N}· -]{1,24}》|[\p{L}\p{N}· -]{2,18})$/u;
const uncertain=/吗|么|呢|哪|怎么|为何|如果|假如|的话|比如|可能|好像|大概|要是|还是|不是|但是|不过|其实|因为|之前|今天|今晚|明天|暂时|你|他|她|别人|这个|那个|药|病|治疗|账号|电话|地址|隐私/;
const retracted=/(?:才怪|骗你的|开玩笑的?|开个玩笑|说着玩的)[啊呀呢啦哈。！!…~～\s]*$/u;
function hobbyNote(input){
  const quote=input.trim().replace(/[。！!]+$/u,'').trim();
  const match=hobby.exec(quote);
  if(!match||uncertain.test(quote)||!/\p{L}/u.test(match[1]))return [];
  return [{text:quote.slice(1),quote,replace:0}];
}
export const noteKey=s=>compact(s).normalize('NFKC').replace(/[。.!]+$/u,'')
  .replace(/^(?:用户|我)(?=(?:最近|平时|一直|很|最|特别|喜欢|不喜欢|这阵子|这段时间))/u,'');
export function learn(data,input,result,ms,selected=[],channel='qq'){
  const source=compact(input);
  if(channel!=='call'&&declinesStorage(source,'note'))return 0;
  if(retracted.test(source)||sensitive(input))return 0;
  const remove=new Set();
  const added=[];
  const candidates=Array.isArray(result.notes)?result.notes.slice(0,2):[];
  if(Array.isArray(result.notes)&&!candidates.length)candidates.push(...hobbyNote(input));
  for(const n of candidates){
    const text=compact(n.text),quote=compact(n.quote);
    const key=noteKey(text);
    if(!valid(text)||quote.length<2||!source.includes(quote)||
       data.notes.some(note=>noteKey(note.text)===key)||added.some(note=>noteKey(note.text)===key))continue;
    if(n.replace){
      const prev=data.notes[n.replace-1];
      if(!prev||prev.pinned||!Number.isInteger(n.replace)||remove.has(prev)||
         !selected.some(note=>note.ref===n.replace&&note.text===prev.text))continue;
      remove.add(prev);
    }
    added.push({text,pinned:false});
  }
  data.notes=data.notes.filter(n=>!remove.has(n));
  data.notes.push(...added);
  learnFollowUps(data,source,result.followUps,ms);
  return added.length;
}
export function describe(data,ms){
  daily(data,ms);
  pruneFollowUps(data,ms);
  const web=data.browseEnabled===false?'已关闭':!data.enabled?'随主动聊天暂停':!browsing(data)?'随联网模式暂停':'已开启';
  return '主动聊天'+(data.enabled?'已开启':'已关闭')+' · 本机 09:00–23:00\n今日已主动发 '+data.pushed+'/'+outreach.limit+' 次，至少间隔 '+outreach.gapMinutes+' 分钟。'+
    '\n主动联网'+web+'，今日已逛 '+(data.browsed??0)+'/'+outreach.lookups+' 次。发 /主动联网 关 可单独暂停。'+
    (data.followUps.length?'\n待跟进 '+data.followUps.length+' 件，发 /跟进 查看。':'')+
    (data.enabled&&data.waiting?'\n等你回一句再继续。':'')+
    (data.lastResult==='linkRejected'&&data.browseEnabled===false?'\n上次网址被 QQ 拒收，已暂停主动联网。普通聊天照常。':'')+
    (data.lastResult==='failed'?'\n上次主动发送未获确认，已暂停。请检查 QQ 权限后发 /主动 开。':'');
}
export function command(data,text,ms,clear){
  const follow=followCommand(data,text,ms);
  if(follow!==null)return follow;
  if(text==='/主动')return describe(data,ms);
  const toggle=/^\/主动\s*联网\s*(开|关|状态)?$/.exec(text);
  if(toggle){
    if(toggle[1]==='开'||toggle[1]==='关')data.browseEnabled=toggle[1]==='开';
    return describe(data,ms);
  }
  if(/^\/主动\s*[开关]$/.test(text)){
    data.enabled=text.endsWith('开');
    if(!data.enabled)clearFollowUps(data);
    if(data.lastResult==='failed'&&data.enabled)data.lastResult='';
    return describe(data,ms);
  }
  const page=text.match(/^\/记忆(?:\s*(\d+))?$/);
  if(page)return listNotes(data,Number(page[1]??1));
  if(text.startsWith('/记住')){
    const value=compact(text.slice(3));
    if(!valid(value))return '请用 /记住 加一条 2–80 字的偏好，避开敏感信息。';
    const match=data.notes.find(n=>n.text===value);
    if(match)match.pinned=true;
    else data.notes.push({text:value,pinned:true});
    return '记住啦。重启后也还在，发 /记忆 可以查看。';
  }
  if(text.startsWith('/忘记')){
    const arg=text.slice(3).trim();
    if(!/^[1-9]\d*$/.test(arg)||!data.notes[Number(arg)-1])return '先发 /记忆 查看编号，再发 /忘记 编号。';
    data.notes.splice(Number(arg)-1,1);
    clear();
    return '已删除这条记忆，同时清空近期上下文和待跟进的话题。';
  }
  if(/^\/清空记忆\s*确认$/.test(text)){
    data.notes=[];clear();return '已清除全部长期记忆、近期上下文、对话摘要和待跟进的话题。';
  }
  if(text.startsWith('/清空记忆'))return '要删除全部长期记忆和近期上下文，请发 /清空记忆 确认。';
  if(text==='/清空'||text==='/reset'){
    clear();return '已清空近期上下文、对话摘要和待跟进的话题。长期记忆保留。';
  }
  return null;
}

// Keep complete, eligible exchanges until a successful token-based summary.
// The same finalised turns are checked repeatedly during atomic vault writes.
const approved=new WeakMap();
// The call page already captured the memory choice. Remember the source in
// the encrypted history so QQ text opt-outs do not re-filter calls on restart.
export function restorable(turn,channel=turn?.source){
  if(!turn||typeof turn.user!=='string'||typeof turn.assistant!=='string'||
      !turn.user||!turn.assistant||turn.user.length>6400||turn.assistant.length>9200)return false;
  if(channel==='call'){
    if(sensitive(turn.user)||sensitive(turn.assistant))return false;
  }else if(declinesStorage(turn.user))return false;
  return [turn.user,turn.assistant].every(s=>!looksSecret(s)&&
    !/data:image\/|https?:\/\/(?:multimedia\.nt\.qq\.com(?:\.cn)?|[a-z0-9.-]+\.qpic\.cn)\//i.test(s));
}
export function savedTurns(turns=[]){
  if(!Array.isArray(turns))throw new Error('invalid saved conversation');
  const saved=[];
  for(const turn of turns){
    const prior=approved.get(turn);
    if(prior&&prior.user===turn.user&&prior.assistant===turn.assistant&&prior.source===turn.source){
      saved.push(prior);continue;
    }
    if(restorable(turn)){
      const item=Object.freeze({user:turn.user,assistant:turn.assistant,...(turn.source==='call'?{source:'call'}:{})});
      approved.set(turn,item);
      saved.push(item);
    }
  }
  return saved;
}
export function history(turns){
  return turns.flatMap(({user,assistant})=>[
    {role:'user',content:user},{role:'assistant',content:assistant}
  ]);
}
