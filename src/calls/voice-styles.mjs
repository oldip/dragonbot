import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {checkImport} from '../desktop-import.mjs';
import {looksSecret} from '../memory/guards.mjs';

// Python and the editor share the same labels and captions. Missing settings on
// disk mean "keep the old delivery"; an explicitly blank style means clone only.
const presets=JSON.parse(readFileSync(new URL('../../voice/style-presets.json',import.meta.url),'utf8'));
const toneKeys=Object.keys(presets.zh.tones);
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export const styleModel={zh:'breeze',ja:'irodori'};
export const isBreeze=model=>model==='breeze'||model==='breeze-int4';
export const supportsStyle=(lang,model)=>lang==='zh'?isBreeze(model):lang==='ja'&&model==='irodori';

function direction(value='',limit){
  checkImport(typeof value==='string'&&value.length<=limit&&value.isWellFormed()&&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f<>]/.test(value)&&!looksSecret(value),'style');
  return value.trim().replace(/[\r\n\t]+/g,' ');
}

function normalize(style,lang){
  checkImport(record(style)&&Object.keys(style).every(k=>['prompt','dynamic','tones','temperature'].includes(k)),'style');
  const {prompt,dynamic=false,tones={},temperature}=style;
  checkImport(typeof dynamic==='boolean'&&record(tones)&&Object.keys(tones).every(k=>toneKeys.includes(k)),'style');
  checkImport(temperature===undefined||(lang==='zh'&&Number.isFinite(temperature)&&temperature>=0.1&&temperature<=2),'style');
  return {prompt:direction(prompt,240),dynamic,
    tones:Object.fromEntries(toneKeys.map(k=>[k,direction(tones[k],160)])),
    ...(temperature===undefined?{}:{temperature})};
}

export function voiceStyleFields(styles,routes,{adding=false,retain=false}={}){
  if(styles===undefined&&!adding)return {};
  if(styles===undefined)styles={};
  checkImport(record(styles),'style');
  const saved={};
  for(const [lang,style] of Object.entries(styles)){
    checkImport(Object.hasOwn(styleModel,lang),'style');
    if(retain&&!supportsStyle(lang,routes[lang]))continue;
    checkImport(supportsStyle(lang,routes[lang]),'style');
    saved[lang]=normalize(style,lang);
  }
  if(adding)for(const lang of Object.keys(styleModel)){
    if(supportsStyle(lang,routes[lang])&&!saved[lang])saved[lang]=normalize({},lang);
  }
  return Object.keys(saved).length?{voiceStyles:saved}:{};
}

export function presetFor(clip,lang,breezeEmotion){
  if(lang==='ja')return presets.ja;
  if(lang==='zh'&&clip.bundled===true&&clip.id==='whale')
    return {...presets.zh,dynamic:breezeEmotion===true};
}

// Only this private desktop view contains editable prompts. The worker only
// needs an override for the selected language, never the other voice settings.
export function styleMenu(menu,modelFor,breezeEmotion){
  function describe(clip){
    const voiceStyles={},presetStyles={};
    for(const lang of Object.keys(styleModel)){
      if(!supportsStyle(lang,modelFor(clip,lang)))continue;
      const preset=presetFor(clip,lang,breezeEmotion);
      if(preset)presetStyles[lang]=preset;
      voiceStyles[lang]=clip.voiceStyles?.[lang]??preset??normalize({},lang);
    }
    return {...clip,voiceStyles,presetStyles};
  }
  return {...menu,voices:menu.voices.map(describe),hiddenVoices:menu.hiddenVoices.map(describe)};
}

export function workerStyle(clip,lang){
  const saved=clip.voiceStyles?.[lang];
  // The original Japanese delivery also tunes breathing, tags and goodnights.
  if(lang==='ja'&&isDeepStrictEqual(saved,presets.ja))return undefined;
  return saved;
}
