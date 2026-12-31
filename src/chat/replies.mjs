import {setTimeout as wait} from 'node:timers/promises';

const maxChars=1500, maxParts=3;
const graphemes=new Intl.Segmenter('zh',{granularity:'grapheme'});
const overflow='\n（回复过长，请发“继续”。）';

export function multiEnabled(data){return data?.multiReply!==false;}

export function multiCommand(data,text){
  const change=/^\/连发\s*([开关])$/.exec(text);
  if(change)data.multiReply=change[1]==='开';
  if(!change&&text!=='/连发')return null;
  return (multiEnabled(data)?'自然连发已开启。闲聊和看图时，我会看情况发 1～3 条。你一接话，我就收住。':
    '自然连发已关闭。回复会合在一起发，只在内容过长时分条。')+
    '\n主动找你时仍然只发一条。\n/连发 开 或 /连发 关\n/连发 测试 可以单独试一次。';
}

export const preview={
  out:'等一下',
  more:['关于天文台里那把带轮子的椅子，我得澄清一件事。','……是它先动的。'],
  late:true
};

// Only an explicit model break creates a pause. A newline in a list, poem,
// piece of code or pasted message is never a command to send another bubble.
export function planReply(value,enabled=true){
  const first=typeof value==='string'?value:value.out;
  const texts=[first];
  if(Array.isArray(value.more)){
    for(const extra of value.more.slice(0,2)){
      if(typeof extra!=='string')continue;
      const candidate=extra.trim();
      if(candidate&&!texts.some(t=>t.trim()===candidate))texts.push(candidate);
    }
  }
  const joined=texts.join('\n');
  const natural=enabled&&texts.length>1&&Array.from(joined).length<=360&&
    !/(?:\x60{3}|~~~|https?:\/\/|(?:^|\n)\s*(?:[-*•]\s|(?:\d+|[一二三四五六七八九十]+)[、）)]|\d+\.\s|\|.*\|))/u.test(joined);
  if(natural)return {parts:texts,natural:true,late:value.late===true};
  return {parts:transportParts(joined),natural:false,late:false};
}

// Hard message-size splits are independent of conversational pauses.
function transportParts(text){
  if(!text.trim())throw new Error('empty reply');
  if(Array.from(text).length<=maxChars)return [text];
  const chunks=[];
  let part='',count=0;
  for(const {segment} of graphemes.segment(text)){
    const len=Array.from(segment).length;
    if(count+len>maxChars){
      if(chunks.length===maxParts-1||len>maxChars){
        const limit=maxChars-Array.from(overflow).length;
        while(count>limit){
          const last=graphemes.segment(part).containing(part.length-1);
          part=part.slice(0,last.index);
          count-=Array.from(last.segment).length;
        }
        part+=overflow;
        break;
      }
      chunks.push(part);
      part='';count=0;
    }
    part+=segment;count+=len;
  }
  if(part)chunks.push(part);
  return chunks.filter(piece=>piece.trim());
}

export function pauseMs(text,late=false,random=Math.random){
  const length=Array.from(graphemes.segment(text)).length;
  const base=Math.min(2400,490+length*62);
  return Math.round(base+random()*210+(late?1500+random()*800:0));
}

export async function typingPause(ms,signal){
  try{await wait(ms,undefined,{signal});}
  catch(e){if(e.name!=='AbortError')throw e;}
}

// The same incoming message anchors all parts. Use a different explicit
// sequence on each part. Never fall back to a proactive push after a failure.
export async function sendQQ(bot,target,content,sequence){
  if(target.msgId){
    const limit=target.scope==='group'?5:maxParts;
    if(!Number.isInteger(sequence)||sequence<1||sequence>limit)throw new Error('invalid sequence');
    const receipt=await bot.send({target,msgType:0,content,extra:{msg_seq:sequence}});
    if(!receipt?.id)throw new Error('unconfirmed reply');
    return receipt;
  }
  if(sequence!==undefined)throw new Error('reply without anchor');
  const receipt=await bot.sendText(target,content);
  if(!receipt?.id)throw new Error('unconfirmed push');
  return receipt;
}
