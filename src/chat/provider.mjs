import {companion,defaultModel,modelId,officialEndpoint,parseCompanion,deepseekEndpoint,deepseekModels,flash} from '../companion.mjs';
import {roughText} from '../memory/context.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {subscriptionText} from '../subscription/text.mjs';
import {subscriptionBudget} from '../subscription/options.mjs';
import {apiFetch,networkFailure} from '../subscription/network.mjs';

function headers(secret){
  if(secret&&(typeof secret!=='string'||!/^[\x21-\x7e]{1,4096}$/.test(secret)))throw Error('credential');
  return {'Content-Type':'application/json',...(secret?{Authorization:'Bearer '+secret}:{})};
}
function fail(resp,error){
  const e=new Error('api');e.http=resp.status;
  if(['context_length_exceeded','too_many_input_tokens','array_above_max_length'].includes(error?.code))e.code=error.code;
  if(resp.status===429)e.quota=['insufficient_quota','credit_balance_exhausted','billing_hard_limit_reached'].includes(error?.code);
  throw e;
}
async function readJson(resp){
  if(!resp.body?.getReader)return resp.json();
  const reader=resp.body.getReader(),chunks=[];
  let bytes=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if((bytes+=value.length)>8*1024*1024)throw Error('response size');
      chunks.push(value);
    }
  }catch(e){await reader.cancel().catch(()=>{});throw e;}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
// Proxies can split UTF-8, CRLF and event fields at arbitrary byte offsets.
// Some compatible endpoints ignore stream:true and return one JSON packet.
async function* phoneEvents(resp,signal){
  const reader=resp.body.getReader(),decoder=new TextDecoder();
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  let bytes=0,buffer='',sse,event='',data=[];
  signal.addEventListener('abort',cancel,{once:true});
  try{
    signal.throwIfAborted();
    for(;;){
      const {done,value}=await reader.read();
      signal.throwIfAborted();
      bytes+=value?.length??0;
      if(bytes>8*1024*1024)throw Error('response size');
      buffer+=decoder.decode(value,{stream:!done});
      if(sse===undefined&&buffer.trimStart())sse=!/^\s*[\[{]/.test(buffer);
      if(!sse){
        if(!done)continue;
        yield {packet:JSON.parse(buffer)};
        return;
      }
      // Leave an isolated trailing CR until we can tell whether LF follows.
      const pending=!done&&buffer.endsWith('\r');
      const lines=(pending?buffer.slice(0,-1):buffer).split(/\r\n|\r|\n/);
      if(done)lines.push('');
      else buffer=lines.pop()+(pending?'\r':'');
      for(const line of lines){
        if(line.startsWith('event:'))event=line.slice(6).trim();
        else if(line.startsWith('data:'))data.push(line.slice(5).replace(/^ /,''));
        else if(!line){
          const value=data.join('\n').trim();
          if(value)yield {event,value};
          event='';data=[];
        }
      }
      if(done)return;
    }
  }finally{
    signal.removeEventListener('abort',cancel);
    cancel();
    reader.releaseLock();
  }
}
async function readPhone(resp,chat,onTextDelta,signal){
  let text='',started=false,finish,usage,refusal='',done=false;
  const ignored=new Set();
  function append(delta){
    if(typeof delta!=='string'||!delta)return;
    text+=delta;
    // Some custom models put <think> in content instead of reasoning_content.
    if(!started&&/^\s*</.test(text)){
      if(!/^\s*<think>[\s\S]*?<\/think>/i.test(text))return;
      delta=text=text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i,'');
      if(!delta)return;
    }
    if(delta.trim())started=true;
    onTextDelta(delta);
    signal.throwIfAborted();
  }
  for await(const {packet,event,value} of phoneEvents(resp,signal)){
    signal.throwIfAborted();
    if(packet!==undefined){
      if(packet?.error)throw Error('provider response');
      return packet;
    }
    if(value==='[DONE]'){done=true;break;}
    const part=JSON.parse(value),type=part.type||event;
    if(type==='error'||part.error)throw Error('provider stream');
    if(part.usage)usage=part.usage;
    if(chat){
      // The usage-only packet can arrive after the final choice.
      const choice=part.choices?.find(c=>(c.index??0)===0);
      if(!choice)continue;
      const delta=choice.delta??{};
      if((delta.role&&delta.role!=='assistant')||delta.tool_calls?.length||delta.function_call)
        throw Error('provider response');
      if(delta.refusal)refusal+=delta.refusal;
      if(!refusal){
        if(Array.isArray(delta.content)){
          for(const p of delta.content)if(p.type==='text'||p.type==='output_text')append(p.text);
        }else append(delta.content);
      }
      if(choice.finish_reason)finish=choice.finish_reason;
      continue;
    }
    if(type==='response.output_item.added'){
      const item=part.item;
      if(item?.type!=='message'||item.phase&&item.phase!=='final_answer'||item.role&&item.role!=='assistant'){
        if(part.output_index!=null)ignored.add(part.output_index);
        if(item?.id)ignored.add(item.id);
      }
    }
    if(type==='response.output_text.delta'&&!refusal&&!ignored.has(part.output_index)&&!ignored.has(part.item_id))
      append(part.delta);
    if(type==='response.refusal.delta')refusal+=part.delta;
    if(['response.completed','response.incomplete','response.failed'].includes(type)){
      const result=part.response??{};
      result.status??=type.slice('response.'.length);
      if(usage)result.usage??=usage;
      if(result.output?.length||result.status!=='completed')return result;
      return {...result,output:[{type:'message',content:[refusal?{type:'refusal',refusal}:
        {type:'output_text',text:result.output_text??text}]}]};
    }
  }
  // EOF after partial text must never be mistaken for an accepted reply.
  if(chat&&(finish||done)){
    if(finish&&finish!=='stop'&&finish!=='length')throw Error('provider response');
    return {choices:[{message:{content:text,refusal},finish_reason:finish}],usage};
  }
  throw Error('incomplete provider stream');
}
function rejectsStreaming(status,error){
  if(![400,422,501].includes(status)||!error)return false;
  const detail=[error.param,error.code,error.message,error].join(' ').replaceAll('_',' ');
  return /\bstream(?:ing)?\b/i.test(detail)&&
    /unsupported|not support|not allowed|unknown|unrecognized|must be false|不支持/i.test(detail);
}
function portableInput(input){
  if(typeof input==='string')return [{role:'user',content:input}];
  return input.map(msg=>!Array.isArray(msg.content)?msg:{...msg,content:msg.content.map(
    ({prompt_cache_breakpoint,...part})=>part)});
}
function asMessages(input,format){
  const system=[],messages=[];
  for(const {role,content} of input){
    if(role==='developer'||role==='system'){
      system.push(typeof content==='string'?content:content.map(c=>c.text).join('\n'));continue;
    }
    if(typeof content==='string')messages.push({role,content});
    else if(content.every(c=>c.type!=='input_image'))messages.push({role,content:content.map(c=>c.text).join('')});
    else messages.push({role,content:content.map(c=>c.type==='input_image'?
      {type:'image_url',image_url:{url:c.image_url,...(c.detail?{detail:c.detail}:{})}}:{type:'text',text:c.text})});
  }
  if(format?.schema)system.push(jsonRule(format));
  if(system.length)messages.unshift({role:'system',content:system.join('\n\n')});
  return messages;
}
function jsonRule(format){
  return '只返回一个符合下列 JSON Schema 的 JSON 对象，不附带分析或 Markdown。可选内容没有时填空字符串、空数组、false 或 0。\n'+JSON.stringify(format.schema);
}
function normalizeReply(text,format){
  if(typeof text!=='string')return '';
  text=text.trim().replace(/^<think>[\s\S]*?<\/think>\s*/i,'').replace(/^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/i,'$1').trim();
  if(!format?.schema||!text)return text;
  try{
    const obj=JSON.parse(text);
    if(typeof obj!=='string')return text;
    text=obj;
  }catch{}
  // Plain conversation is useful on small models without structured outputs.
  // Never turn prose into a command, a memory write, or a public comment.
  if(!/^[\[{<]/.test(text)){
    if(['chat_reply','picture_reply'].includes(format.name))return JSON.stringify({out:text});
    // A direct call has already been authorized. A plain response can
    // supply its greeting only, subject to the same QQ copy checks.
    if(format.name==='call_invite')return JSON.stringify({callCopy:{greeting:text,waiting:''}});
  }
  return text;
}
function fromChat(result,format){
  const choice=result.choices?.[0],msg=choice?.message;
  if(!msg||msg.tool_calls?.length)throw Error('provider response');
  const raw=Array.isArray(msg.content)?msg.content.map(c=>c.text||'').join(''):msg.content;
  const text=normalizeReply(raw,format);
  const usage=result.usage||{};
  return {status:choice.finish_reason==='length'?'incomplete':'completed',
    output:[{type:'message',content:[msg.refusal?{type:'refusal',refusal:msg.refusal}:{type:'output_text',text}]}],
    usage:{total_tokens:usage.total_tokens??(usage.prompt_tokens||0)+(usage.completion_tokens||0),
      input_tokens:usage.prompt_tokens,input_tokens_details:usage.prompt_tokens_details}};
}
function localCount(payload){
  const text=JSON.stringify(payload,(key,value)=>key==='image_url'?'':value);
  const images=portableInput(payload.input).flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(c=>c.type==='input_image').length;
  return {input_tokens:Math.ceil(roughText(text)*1.12)+images*1600};
}
// A provider is chosen for each job before building any HTTP headers. A
// concurrent chat request must never inherit the call's model or credentials.
function roleFor(profile,payload,translator){
  const name=payload.text?.format?.name;
  if(name==='live_caption'&&translator&&!profile.localAsr)
    return {role:'caption',source:translator.source,model:translator.model,effort:translator.effort};
  if(profile.localAsr&&name==='astra_phone_reply')
    return {role:'voice',source:profile.callSource,model:profile.voiceModel,effort:profile.voiceEffort};
  if(callScope.getStore()!==undefined||name==='live_caption'||name==='describe_frame'||name==='avatar_reaction'){
    const source=profile.auxSource||'api';
    if(source==='subscription')
      return {role:'aux',source,model:profile.subscriptionCallModel,effort:profile.subscriptionCallEffort};
    return {role:'aux',source,model:profile.auxModel||(profile.protocol==='openai'?profile.model:defaultModel),
      effort:profile.apiCallEffort??companion.apiCallEffort};
  }
  const source=profile.chatSource||'api';
  return {role:'chat',source,model:source==='subscription'?profile.subscriptionChatModel:profile.model,
    effort:source==='subscription'?profile.subscriptionChatEffort:profile.apiChatEffort};
}
// Only the official local-ASR reply route can opt into Responses cache
// breakpoints. A compatible endpoint may advertise the same model IDs.
export function explicitPhoneCache(profile){
  return profile.localAsr&&profile.callSource==='api'&&/^gpt-(?:5\.[6-9]|6(?:\.\d+)?)(?:-|$)/.test(profile.voiceModel);
}
function deepseekBody(payload,model,effort){
  // Pro treats a developer message as user input. Retain the original
  // instruction boundary for both models, and omit OpenAI-only cache fields.
  const input=portableInput(payload.input).map(m=>m.role==='developer'?{...m,role:'system'}:m);
  if(input.some(m=>Array.isArray(m.content)&&m.content.some(c=>c.type==='input_image')))model=flash;
  const body={model,input,reasoning:{effort:effort||'none'},stream:false};
  if(payload.text?.format)body.text={format:payload.text.format};
  if(payload.max_output_tokens)body.max_output_tokens=payload.max_output_tokens;
  return body;
}
// Measure until speech synthesis actually starts, not the first JSON token.
// If no segment can be used early, count through the complete response.
const voiceTiming=new AsyncLocalStorage();
export async function measureVoiceRequests(stats,run){
  return voiceTiming.run(stats,run);
}
function timeResponse(stats,options,send){
  if(!stats)return send(options);
  const start=performance.now();
  let recorded=false;
  function finish(){
    if(recorded)return;
    recorded=true;
    stats.modelMs=(stats.modelMs??0)+(performance.now()-start);
  }
  const {onTextDelta}=options;
  if(typeof onTextDelta==='function'){
    options={...options,onTextDelta(delta){
      const started=onTextDelta(delta);
      if(started===true)finish();
      return started;
    }};
  }
  return send(options).finally(finish);
}
export function createProvider(profile,customKey='',fetcher,catalog,deepseekKey=''){
  const subscribed=profile.chatSource==='subscription';
  const override=subscribed?subscriptionBudget(profile,catalog).override:0;
  // The optional custom adapter can learn that it needs a schema fallback.
  // That choice must never downgrade the official APIs sharing this worker.
  let simple=false;
  return async function request(openAIKey,payload,options={}){
    const {count=false,timeout=85000,signal}=options;
    const {role,source,model,effort}=roleFor(profile,payload,options.translator);
    const stats=role==='voice'&&!count&&voiceTiming.getStore();
    if(source==='subscription')return timeResponse(stats,options,opts=>subscriptionProvider('',payload,opts,model,effort,role==='chat'?override:0));
    const official=source==='api',deep=source==='deepseek',custom=source==='custom';
    if(!official&&!deep&&!custom)throw Error('provider');
    if(official&&role==='caption'&&!openAIKey)throw Error('credential');
    if(official&&role==='chat'&&profile.callSource!=='api'&&!openAIKey)
      throw Object.assign(Error('missing chat key'),{missingChatKey:true});
    const chat=custom&&profile.customProtocol==='chat';
    if(!official&&count)return localCount(payload);
    if(!official&&payload.tools?.length)throw Error('unsupported search provider');
    if(deep&&(!deepseekKey||/^sk-(proj|svcacct|admin)-/.test(deepseekKey)))throw Error('credential');
    const standard=official&&model===defaultModel;
    const path=chat?'/chat/completions':'/responses'+(count?'/input_tokens':'');
    const url=(official?officialEndpoint:deep?deepseekEndpoint:profile.customEndpoint)+path;
    const opts={method:'POST',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout),
      headers:headers(official?openAIKey:deep?deepseekKey:customKey)};
    const format=payload.text?.format;
    const stream=role==='voice'&&!count&&format?.name==='astra_phone_reply'&&typeof options.onTextDelta==='function';
    const send=async(minimal,onTextDelta)=>{
      opts.signal.throwIfAborted();
      let body;
      if(deep)body=deepseekBody(payload,model,effort);
      else if(role==='voice'&&explicitPhoneCache(profile)&&!standard)
        body={...payload,model,store:false};
      else if(standard||official&&payload.model===model&&format?.name==='live_caption'&&
          (model==='gpt-6-luna'||role==='caption'&&model==='gpt-6.1-terra'))
        body={model,...(count?{}:{store:false}),reasoning:{effort:'low'},...payload};
      else{
        const {prompt_cache_options,reasoning,model:ignored,...rest}=payload;
        const input=portableInput(payload.input);
        if(chat){
          body={model,messages:asMessages(input,format),stream:false};
          if(!minimal&&format?.schema)body.response_format={type:'json_schema',
            json_schema:{name:format.name,schema:format.schema,strict:true}};
        }else{
          body={...rest,model,input,...(count?{}:{store:false})};
          if(minimal&&format?.schema){
            delete body.text;
            body.input=[{role:'developer',content:jsonRule(format)},...input];
          }
        }
      }
      // A task-specific selection always wins over model hints in the payload.
      if(official){
        if(role==='voice'||role==='caption'||role==='aux'&&profile.auxModel)body.model=model;
        if(effort)body.reasoning={...body.reasoning,effort};
      }
      if(onTextDelta){
        body.stream=true;
        if(chat)body.stream_options={include_usage:true};
      }
      const init={...opts,body:JSON.stringify(body)};
      const resp=await (fetcher?fetcher(url,init):apiFetch(source,url,init));
      if(!resp.ok){
        const error=(await readJson(resp).catch(()=>null))?.error;
        // Only retry a rejected parameter, never a broken or partial stream.
        if(onTextDelta&&rejectsStreaming(resp.status,error))return send(minimal,null);
        const schemaRejected=error?/response_format|text\.format|json[_ ]?schema|structured output|unsupported.*format/i.test(
          [error.code,error.param,error.message,error].join(' ')):!onTextDelta;
        if(custom&&!minimal&&format?.schema&&[400,422].includes(resp.status)&&schemaRejected){
          const result=await send(true,onTextDelta);simple=true;return result;
        }
        fail(resp,error);
      }
      const result=onTextDelta&&resp.body?.getReader?
        await readPhone(resp,chat,onTextDelta,opts.signal):await readJson(resp);
      if(chat)return fromChat(result,format);
      if(!official){
        if(!result.output&&typeof result.output_text==='string'){
          result.output=[{type:'message',content:[{type:'output_text',text:result.output_text}]}];
        }
        if(!result.status&&Array.isArray(result.output))result.status='completed';
        for(const entry of result.output||[]){
          if(entry.type==='message'&&entry.content?.length===1&&entry.content[0].text)
            entry.content[0].text=normalizeReply(entry.content[0].text,format);
        }
      }
      return result;
    };
    return timeResponse(stats,options,opts=>send(custom&&simple,stream&&opts.onTextDelta));
  };
}
export function subscriptionProvider(_key,payload,options={},model='',effort='low',window=0){
  // The API request body can contain a paid model ID. Never use it as a
  // subscription preference, even when both connections are configured.
  return options.count?Promise.resolve(localCount(payload)):subscriptionText(payload,{...options,model,effort,window});
}
// Scope the task, not the connection. The reply and the visual description
// can use different services even in the same call.
const callScope=new AsyncLocalStorage();
export const inSubscriptionCall=()=>callScope.getStore()!==undefined&&companion.auxSource==='subscription';
export const forCall=fn=>(...args)=>callScope.run('call',()=>fn(...args));
let transport;
export function configureProvider(customKey,catalog,deepseekKey){
  if(transport)throw Error('provider already configured');
  transport=createProvider(companion,customKey,undefined,catalog,deepseekKey);
}
export function request(...args){
  return (transport??createProvider(companion))(...args);
}
// /models is an inventory, not a capabilities API. Put likely general chat
// aliases first, without hiding new families, fine-tunes or dated snapshots.
export function chatCandidate(id){
  return /^(?:gpt-\d|chatgpt-|o\d)/i.test(id)&&
    !/-(?:audio|codex|image|healthcare|realtime|search|transcribe|tts|deep-research|20\d\d-\d\d-\d\d)(?:-|$)/i.test(id);
}
// The desktop receives a fixed category and, when available, an HTTP status.
// Provider response bodies and exception messages may contain credentials.
export function modelListFailure(e){
  const network=networkFailure(e);
  const status=e.http;
  if(Number.isInteger(status)&&status>=400&&status<600){
    const kinds={401:'auth',402:'quota',403:'permission',404:'missing',405:'missing',429:e.quota?'quota':'limit'};
    return {error:network??kinds[status]??(status>=500?'server':'http'),status};
  }
  if(network)return {error:network};
  if(e.code==='ERR_INVALID_URL'||e.message==='endpoint')return {error:'endpoint'};
  if(e.message==='credential')return {error:'credential'};
  if(e.message==='empty models')return {error:'empty'};
  if(e.message==='unsupported models')return {error:'unsupported'};
  if(e.message==='response size')return {error:'size'};
  if(e.message==='models'||e instanceof SyntaxError)return {error:'format'};
  return {error:'failed'};
}

export async function listModels(settings,credential,fetcher){
  const deep=settings.protocol==='deepseek';
  const profile=parseCompanion({...settings,model:deep?flash:defaultModel});
  const official=profile.protocol==='openai';
  if((official||deep)&&!credential||deep&&/^sk-(proj|svcacct|admin)-/.test(credential))throw Error('credential');
  const ids=new Set(),cursors=new Set(),signal=AbortSignal.timeout(12000);
  let query='',hasEntries=false;
  for(;;){
    const url=profile.endpoint+'/models'+query,init={headers:headers(credential),redirect:'error',signal};
    const resp=await (fetcher?fetcher(url,init):apiFetch(profile.chatSource,url,init));
    if(!resp.ok){
      // Some providers use 429 for both rate limits and exhausted credit.
      const detail=resp.status===429?(await readJson(resp).catch(()=>null))?.error:null;
      fail(resp,{code:detail?.code||detail?.type});
    }
    const page=await readJson(resp);
    if(!Array.isArray(page?.data))throw Error('models');
    const {data,has_more,last_id}=page;
    if(data.length)hasEntries=true;
    for(const m of data)if(modelId(m?.id))ids.add(m.id);
    if(!official||has_more!==true)break;
    if(!modelId(last_id)||cursors.has(last_id)||cursors.size>=20)throw Error('models');
    cursors.add(last_id);
    query='?after='+encodeURIComponent(last_id);
  }
  if(!ids.size)throw Error(hasEntries?'models':'empty models');
  if(deep){
    const supported=deepseekModels.filter(id=>ids.has(id));
    if(!supported.length)throw Error('unsupported models');
    return supported;
  }
  if(!official)return [...ids].sort().slice(0,1500);
  return [...ids].sort((a,b)=>Number(chatCandidate(b))-Number(chatCandidate(a)));
}
