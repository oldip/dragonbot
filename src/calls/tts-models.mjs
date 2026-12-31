import {checkImport} from '../desktop-import.mjs';
import {looksSecret} from '../memory/guards.mjs';
import {isDeepStrictEqual} from 'node:util';
import {isBreeze,voiceStyleFields,workerStyle} from './voice-styles.mjs';

// Order matters. A library written before per-language routing keeps its old
// voices, even when a different engine was installed more recently.
export const modelsByLanguage=Object.freeze({
  zh:Object.freeze(['voxcpm','breeze','breeze-int4']),
  ja:Object.freeze(['irodori','voxcpm'])
});

export {isBreeze};

export function modelFor(voice,language){
  if(!voice||typeof language!=='string'||!Object.hasOwn(modelsByLanguage,language)||(voice.language&&voice.language!==language))return null;
  const choices=modelsByLanguage[language];
  const selected=voice.ttsModels?.[language]??choices[0];
  return choices.includes(selected)?selected:null;
}

// Only accept names from the desktop's two fixed lists. The transcript belongs
// to a particular WAV, not to the character prompt, the caption or QQ history.
export function ttsSettings(input,language='both',options={}){
  const {ttsModels={},refText,breezeStreaming,voiceStyles}=input;
  checkImport(ttsModels&&typeof ttsModels==='object'&&!Array.isArray(ttsModels),'model');
  const models={};
  for(const [lang,name] of Object.entries(ttsModels)){
    checkImport(Object.hasOwn(modelsByLanguage,lang)&&(language==='both'||language===lang)&&
      modelsByLanguage[lang].includes(name),'model');
    models[lang]=name;
  }
  checkImport(breezeStreaming===undefined||(isBreeze(models.zh)&&typeof breezeStreaming==='boolean'),'model');
  const routes={...models};
  if(language!=='zh')routes.ja??='irodori';
  const fields=voiceStyleFields(voiceStyles,routes,options);
  if(Object.keys(models).length)fields.ttsModels=models;
  if(isBreeze(models.zh)){
    checkImport(typeof refText==='string'&&refText.trim()&&refText.length<=1000&&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(refText)&&!looksSecret(refText),'transcript');
    return {...fields,refText:refText.trim().replace(/[\r\n\t]+/g,' '),
      ...(breezeStreaming===undefined?{}:{breezeStreaming})};
  }
  checkImport(refText===undefined||refText==='','transcript');
  return fields;
}

// Old editors can still rename, hide or narrow a voice without losing its
// saved models. Drop a transcript when the Breeze route is explicitly removed.
export function retainTts(voice,language){
  if(!voice?.ttsModels&&!voice?.voiceStyles)return {};
  const ttsModels=Object.fromEntries(Object.entries(voice.ttsModels??{})
    .filter(([lang])=>language==='both'||lang===language));
  return ttsSettings({ttsModels,voiceStyles:voice.voiceStyles,...(isBreeze(ttsModels.zh)
    ?{refText:voice.refText,breezeStreaming:voice.breezeStreaming}:{})},language,{retain:true});
}

// Return only identifiers for the local worker cache. Never include prompt
// text in status, call options, invitations or messages between companions.
export function changedRoutes(before,after){
  const changes=[];
  for(const clip of after){
    const old=before.find(v=>v.id===clip.id);
    if(!old)continue;
    for(const lang of Object.keys(modelsByLanguage)){
      const model=modelFor(clip,lang);
      if(model&&modelFor(old,lang)&&(modelFor(old,lang)!==model||clip.sha256!==old.sha256||
          (isBreeze(model)&&old.refText!==clip.refText)||
          !isDeepStrictEqual(workerStyle(old,lang),workerStyle(clip,lang))))changes.push({id:clip.id,language:lang});
    }
  }
  return changes;
}
