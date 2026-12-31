import {modelFor} from './tts-models.mjs';
import {asrManifest,senseAsr,defaultSenseLanguage,validSenseLanguage} from './local-asr.mjs';
import {defaultModel,deepseekModels,flash,modelId} from '../companion.mjs';

// Keep the original three model IDs readable in existing account vaults.
const luna='gpt-6-luna';
const translators=Object.freeze({
  [luna]:{name:'GPT-6 Luna',hint:'出字幕快，费用较低。'},
  'gpt-6.1-terra':{name:'GPT-6.1 Terra',hint:'人称容易翻反时可以试试，速度稍慢。'},
  'gpt-6.3-astra':{name:'GPT-6.3 Astra',hint:'适合复杂语境，耗时和费用较高。'}
});
export const officialTranslator=id=>typeof id==='string'&&Object.hasOwn(translators,id);
export function automaticTranslator(profile){
  if(profile.auxSource&&profile.auxSource!=='api')return null;
  if(profile.auxModel)return profile.auxModel;
  if(profile.auxSource==='api'&&profile.chatSource!=='api')return luna;
  if(profile.chatSource==='subscription')return null;
  return profile.protocol==='openai'&&[defaultModel,luna].includes(profile.model)?luna:null;
}
// A selection is scoped to a service. Only expose routes whose credentials
// already belong to this companion. The phone never supplies a model or URL.
export function captionMenu(profile,{catalog,hasApi=true}={}){
  if(profile.localAsr)return [{id:'auto',name:'通话模型',hint:'翻译任务由通话模型完成'}];
  const live=profile.callSource??'api',sources=[live,profile.chatSource,profile.auxSource];
  const choices=new Map();
  function add(id,name,hint,source,model,effort=''){
    if(!choices.has(id))choices.set(id,{id,name,hint,isDefault:source===live&&model===luna,translator:{source,model,effort}});
  }
  const subscriptionEffort=levels=>levels?.length&&!levels.includes('low')?levels[0]:'low';
  if(live==='subscription'){
    // Keep a concrete subscription target even if the catalog is missing or incomplete.
    const row=catalog?.models?.find(m=>m.id===luna);
    const hint=row?'出字幕快，消耗订阅额度。':
      '消耗订阅额度。若账号不支持 Luna，请改选其他订阅模型。';
    add('subscription:'+luna,'订阅 · '+translators[luna].name,hint,'subscription',luna,subscriptionEffort(row?.efforts));
  }
  if(live==='api'||hasApi&&sources.includes('api')){
    for(const [id,info] of Object.entries(translators)){
      add(id,'API · '+info.name,'OpenAI API，按量计费。'+info.hint,'api',id,id===defaultModel?'low':'none');
    }
    const other=[profile.auxSource==='api'&&profile.auxModel,profile.chatSource==='api'&&profile.model];
    for(const model of other)if(model&&modelId(model)&&!officialTranslator(model)){
      add('api:'+model,'API · '+model,'使用已配置的 OpenAI 文字模型，按 API 计费。','api',model);
    }
  }
  if(sources.includes('subscription')){
    if(live!=='subscription')add('subscription:','订阅 · 跟随 Codex','使用当前 Codex 默认模型，消耗订阅额度。','subscription','','low');
    // A configured chat/assistant ID may belong only to the previous host.
    // Never reintroduce it into a different subscription's reported catalog.
    const rows=catalog?.models??[];
    if(!catalog){
      if(profile.chatSource==='subscription')rows.push({id:profile.subscriptionChatModel});
      if(profile.auxSource==='subscription')rows.push({id:profile.subscriptionCallModel});
    }
    for(const {id,label,efforts} of rows){
      if(!modelId(id)||/^gpt-live/i.test(id))continue;
      add('subscription:'+id,'订阅 · '+(label||id),'使用 '+id+'，消耗订阅额度。','subscription',id,subscriptionEffort(efforts));
    }
  }
  if(sources.includes('deepseek')){
    for(const id of deepseekModels)add('deepseek:'+id,id===flash?'DeepSeek Flash':'DeepSeek V4 Pro',
      '仅将翻译所需的通话转写发给 DeepSeek，按 API 计费。','deepseek',id,'none');
  }
  // The compatible endpoint must already be approved for call transcripts.
  if(profile.auxSource==='custom'&&profile.auxModel){
    add('custom:'+profile.auxModel,'其他 API · '+profile.auxModel,'翻译所需的转写会发往已配置的通话兼容接口。','custom',profile.auxModel);
  }
  return [...choices.values()];
}

// Before the split, a pinned OpenAI model could be dormant behind a fixed
// auxiliary route. Never reactivate that pin just because the picker unlocked.
export function migrateCaption(profile,data,choices){
  if(profile.localAsr||data.independentCaptions)return;
  data.independentCaptions=true;
  if(!data.captionModel||data.captionModel==='auto')return;
  if(officialTranslator(data.captionModel)&&(profile.legacyCaption||profile.auxSource==='api'&&!profile.auxModel))return;
  const source=profile.auxSource;
  const model=source==='subscription'?profile.subscriptionCallModel:
    source==='api'?automaticTranslator(profile)||profile.model:profile.auxModel;
  const prior=choices.find(c=>c.translator?.source===source&&c.translator.model===model);
  // If access was lost, show the unavailable selection instead of charging Live.
  const missing=source==='api'&&officialTranslator(model)?model:source+':'+(model??'');
  data.captionModel=prior?.id??(validCaptionChoice(missing)?missing:'auto');
}

function validCaptionChoice(value){
  if(value==='auto'||officialTranslator(value))return true;
  if(typeof value!=='string')return false;
  const index=value.indexOf(':');
  if(index<1)return false;
  const source=value.slice(0,index),model=value.slice(index+1);
  if(source==='deepseek')return deepseekModels.includes(model);
  if(source==='subscription'&&!model)return true;
  return ['api','subscription','custom'].includes(source)&&modelId(model)&&!/^gpt-live/i.test(model);
}

// The two sources have independent settings, with the same pixel limits.
const edgeRange=Object.freeze({min:320,max:1728,unit:'像素'});
// Personal voice files, paths and hashes stay on the PC.
export const callRanges=Object.freeze({
  callMinutes:Object.freeze({min:1,max:60}),
  inviteMinutes:Object.freeze({min:1,max:1440}),
  asrPauseMs:Object.freeze({min:100,max:5000,unit:'毫秒'}),
  sightActive:Object.freeze({min:1,max:300,decimals:1}),
  sightIdle:Object.freeze({min:1,max:300,decimals:1}),
  sightCameraEdge:edgeRange,sightScreenEdge:edgeRange,
  topicQuiet:Object.freeze({min:3,max:60}),
  topicInterval:Object.freeze({min:15,max:300}),
  topicCooldown:Object.freeze({min:0,max:600})
});
export const defaults=Object.freeze({
  callMinutes:15,inviteMinutes:5,callTiming:false,modelStreaming:false,audioStreaming:true,
  topicsEnabled:true,topicIdeas:false,topicQuiet:6,topicInterval:30,topicCooldown:30,
  sightActive:2.5,sightIdle:6,sightCameraEdge:720,sightScreenEdge:1728,
  callSound:'ja',captionModel:'auto',ttsZh:'whale',ttsJa:'iro',
  asrModel:senseAsr,senseLanguage:defaultSenseLanguage,asrPauseMs:600
});
export const defaultInviteMs=defaults.inviteMinutes*60000;
export const maxInviteMs=callRanges.inviteMinutes.max*60000;
export const defaultDuration=defaults.callMinutes*60000;
export const longestDuration=callRanges.callMinutes.max*60000;

// Keep per-minute limits. Longer sessions get proportionally more room for
// completed turns, translated subtitles and local speech segments.
export const sessionBudget=(standard,duration=defaultDuration)=>
  Math.ceil(standard*Math.max(1,Math.min(duration,longestDuration)/defaultDuration));

export function supportsVoiceLanguage(voice,language){
  return !!modelFor(voice,language);
}
export function acceptsCallOption(name,value,voices=[]){
  if(typeof name!=='string')return false;
  if(Object.hasOwn(callRanges,name)){
    const {min,max,decimals=0}=callRanges[name];
    return Number.isFinite(value)&&value>=min&&value<=max&&Number.isSafeInteger(value*10**decimals);
  }
  if(name==='captionModel')return validCaptionChoice(value);
  if(name==='asrModel')return !!asrManifest(value);
  if(name==='senseLanguage')return validSenseLanguage(value);
  if(name==='callSound')return ['ja','zh','native','vc'].includes(value);
  if(['callTiming','modelStreaming','audioStreaming','topicsEnabled','topicIdeas'].includes(name))return typeof value==='boolean';
  if(name==='ttsZh'||name==='ttsJa')
    return voices.some(v=>v.id===value&&supportsVoiceLanguage(v,name==='ttsJa'?'ja':'zh'));
  return false;
}
// Snapshot the two intervals with the invitation. The audio-only relay
// adapter uses stills. The realtime API keeps its existing video track.
export function sightPolicy(prefs){
  const ms=key=>Math.round((acceptsCallOption(key,prefs?.[key])?prefs[key]:defaults[key])*1000);
  return {activeMs:ms('sightActive'),idleMs:ms('sightIdle')};
}
export function callOptions(data,voices){
  const prefs={...defaults};
  for(const name of Object.keys(prefs)){
    if(acceptsCallOption(name,data?.[name],voices))prefs[name]=data[name];
    else if(name==='ttsJa'||name==='ttsZh'){
      if(data?.[name]==='')prefs[name]='';
      else if(voices&&(name==='ttsZh'||voices.some(v=>v.id===defaults[name]))&&
              !acceptsCallOption(name,defaults[name],voices)){
        // The preset may be hidden, restricted or missing its engine.
        const lang=name==='ttsJa'?'ja':'zh';
        prefs[name]=voices.find(v=>supportsVoiceLanguage(v,lang))?.id??'';
      }
    }
  }
  return prefs;
}

// A deliberate removal from one or both menus is different from a WAV going
// temporarily offline. Keep pinned QQ speakers independent and @call linked.
// An empty selection is retried when the language gets its first voice.
export function replaceRemovedVoices(data,voices,removed,queued){
  const patch={};
  for(const key of ['ttsJa','ttsZh']){
    const language=key==='ttsJa'?'ja':'zh';
    const first=voices.find(v=>supportsVoiceLanguage(v,language))?.id??'';
    const qq=key==='ttsJa'?'qqTtsJa':'qqTtsZh';
    for(const field of [key,qq]){
      const prior=data[field]??(field===key?defaults[key]:'@call');
      if(prior==='@call')continue;
      const change=queued?.[field];
      const deferred=change?.from===prior;
      if(!deferred&&prior!==''){
        // A new companion may start after the default speaker was restricted.
        // An absent WAV, unlike a listed but incompatible voice, may return.
        const listed=voices.find(v=>v.id===prior);
        const initialChinese=field==='ttsZh'&&data[field]==null&&!listed&&first;
        if(!initialChinese&&(listed?supportsVoiceLanguage(listed,language):prior!==removed))continue;
      }
      const next=deferred&&acceptsCallOption(key,change.to,voices)?change.to:first;
      if(prior!==next)patch[field]=next;
    }
  }
  return patch;
}

const retryMs=Object.freeze([30000,90000,180000]);
export function topicPolicy(prefs={},duration=defaultDuration){
  const {topicsEnabled,topicIdeas,topicQuiet,topicInterval,topicCooldown}=callOptions(prefs);
  const intervalMs=topicInterval*1000;
  return {enabled:topicsEnabled,ideas:topicIdeas,quietMs:topicQuiet*1000,intervalMs,cooldownMs:topicCooldown*1000,retryMs,sceneGapMs:60000,
    limit:Math.ceil(Math.min(duration,longestDuration)/intervalMs)};
}
