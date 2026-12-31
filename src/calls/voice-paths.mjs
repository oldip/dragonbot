import {existsSync,lstatSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isBreeze,ttsSettings} from './tts-models.mjs';
import {localRoot,projectRoot,silverDragon,blueWhale} from '../paths.mjs';

// Exports often include bracketed names, spaces and epoch suffixes. Accept
// basenames only and use the same rules for discovery, config and launch.
export function validRvcFile(file,ext){
  if(typeof file!=='string'||!file.toLowerCase().endsWith(ext))return false;
  const stem=file.slice(0,-ext.length);
  return /^(?![. ])[^\\/:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u.test(stem)&&!/[. ]$/.test(stem)&&
    !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(stem);
}

// Only local configuration can point to a Python runtime. No path is taken
// from QQ, a model response or an HTTP request. Relative paths start at local/.
export function readVoicePaths(root = localRoot) {
  let config = {};
  try {
    config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error();
  } catch (error) {
    if (error.code !== 'ENOENT') return {error: 'local/config.json 格式无效'};
  }
  for (const key of ['ttsHome', 'rvcHome', 'breezeHome', 'breezeInt4Home']) {
    if (key in config && (typeof config[key] !== 'string' || !config[key].trim() || config[key].includes('\0'))) {
      return {error: key + ' 需要填写目录'};
    }
  }
  const weights = config.rvcWeights ?? 'voice.pth';
  const sha = config.referenceSha256 ?? '';
  if (!validRvcFile(weights,'.pth')) {
    return {error: 'rvcWeights 只能填写 assets/weights 下的 .pth 文件名'};
  }
  if ('rvcIndex' in config && !validRvcFile(config.rvcIndex,'.index')) {
    return {error: 'rvcIndex 只能填写 assets/indices 下的 .index 文件名'};
  }
  if ('rvcIndexRate' in config && (!Number.isInteger(config.rvcIndexRate) ||
      config.rvcIndexRate < 0 || config.rvcIndexRate > 100)) {
    return {error:'rvcIndexRate 需要填写 0 到 100 的整数百分比'};
  }
  if (typeof sha !== 'string' || (sha && !/^[a-f0-9]{64}$/i.test(sha))) {
    return {error: 'referenceSha256 需要填写参考音频的 SHA-256'};
  }
  const extra = config.referenceVoices ?? [];
  if (!Array.isArray(extra) || extra.length > 32) return {error:'referenceVoices 最多可添加 32 条声线'};
  const ids = new Set(['iro']), names = new Set(['Iro']);
  const referenceVoices = [];
  for (const entry of extra) {
    const {id, name, sha256, language} = entry ?? {};
    if(language!==undefined&&language!=='ja'&&language!=='zh'){
      return {error:'referenceVoices 的 language 只能是 ja 或 zh，也可省略'};
    }
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,30}$/.test(id) || ids.has(id) ||
        /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id) ||
        typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ·_-]{0,15}$/u.test(name) || names.has(name) ||
        typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
      return {error:'请检查 referenceVoices 中的声线标识、名称和 SHA-256'};
    }
    ids.add(id);names.add(name);
    try{
      referenceVoices.push({id,name,sha256:sha256.toLowerCase(),...(language?{language}:{}),...ttsSettings(entry,language)});
    }catch{return {error:'请检查 referenceVoices 中的 TTS 模型、可用语言与 Breeze 参考音逐字稿'};}
  }
  return {
    ttsHome: resolve(root, config.ttsHome ?? 'tts'),
    ...(config.breezeHome?{breezeHome:resolve(root,config.breezeHome)}:{}),
    ...(config.breezeInt4Home?{breezeInt4Home:resolve(root,config.breezeInt4Home)}:{}),
    breezeStreaming: config.breezeStreaming === undefined || config.breezeStreaming === true,
    ...(config.breezeEmotion===true?{breezeEmotion:true}:{}),
    rvcHome: resolve(root, config.rvcHome ?? 'rvc'),
    referenceSha256: sha.toLowerCase(),
    ...(referenceVoices.length ? {referenceVoices} : {}),
    rvcWeights: weights,
    ...('rvcIndex' in config ? {rvcIndex:config.rvcIndex} : {}),
    ...('rvcIndexRate' in config ? {rvcIndexRate:config.rvcIndexRate} : {})
  };
}
export const voicePaths = Object.freeze(readVoicePaths());
let library;
export function installReferenceLibrary(next){
  if(library)throw Error('library already active');
  library=next;
}

export function hasIrodoriFiles(home){
  return !!home&&['Irodori-TTS/.venv/Scripts/python.exe','Irodori-TTS/irodori_tts',
    'cache/hf/hub/models--Aratako--Irodori-TTS-v5-Small'].every(name=>existsSync(join(home,name)));
}

// Share the exact same installation checks between the catalog and playback.
// A separate test or portable library does not inherit this user's global TTS.
const entries=Object.fromEntries(['voxcpm','irodori','breeze'].map(model=>
  [model,fileURLToPath(new URL('../../voice/live-'+model+'.py',import.meta.url))]));
entries['breeze-int4']=entries.breeze;
export function modelAvailability(paths=voicePaths){
  return Object.fromEntries(Object.keys(entries).map(name=>[name,hasEngine(name,paths)]));
}

function breezeFolder(paths,local,folder){
  const project=join(paths.ttsHome||'',folder);
  return paths.ttsHome&&existsSync(project)?project:local?join(local,'Programs',folder):project;
}
export function breezeHome(paths=voicePaths,local=paths.ttsHome===voicePaths.ttsHome?process.env.LOCALAPPDATA:undefined){
  return paths.breezeHome??breezeFolder(paths,local,'BreezeTTS-2');
}
export function breezeInt4Home(paths=voicePaths,local=paths.ttsHome===voicePaths.ttsHome?process.env.LOCALAPPDATA:undefined){
  return paths.breezeInt4Home??breezeFolder(paths,local,'BreezeTTS-2-INT4');
}
const python=project=>join(project,'.venv','Scripts','python.exe');
export function speechRunner(model,paths){
  if(isBreeze(model)){
    // Both engines use the same Python packages. Keep the model code and
    // weights separate, and support an existing standalone INT4 install.
    const original=breezeHome(paths);
    const home=model==='breeze-int4'?breezeInt4Home(paths):original;
    // Managed INT4 installs should run with the interpreter verified by setup.
    // External installs may rely on the original venv for their dependencies.
    const shared=python(original);
    const managed=home!==original&&existsSync(join(home,'.dragonbot-setup'));
    return {entry:entries[model],exe:managed||!existsSync(shared)?python(home):shared,home};
  }
  const home=paths.ttsHome;
  const project=join(home,model==='irodori'?'Irodori-TTS':'VoxCPM');
  return {entry:entries[model],exe:python(project),home};
}
function hasData(path){
  try{
    const file=statSync(path);
    return file.isFile()&&file.size>0;
  }catch{return false;}
}
export function hasEngine(model,paths=voicePaths){
  if(!paths.ttsHome||!Object.hasOwn(entries,model))return false;
  const {entry,exe,home}=speechRunner(model,paths);
  if(!existsSync(entry)||!existsSync(exe))return false;
  if(model==='irodori')return hasIrodoriFiles(home);
  if(model==='voxcpm'){
    // An interrupted legacy install may only contain config.json. Support both
    // checkpoint formats accepted by the original VoxCPM 2 loader.
    const present=name=>hasData(join(home,'models','VoxCPM2',name));
    return existsSync(join(home,'VoxCPM/src/voxcpm'))&&present('config.json')&&
      (present('model.safetensors')||present('pytorch_model.bin'))&&
      (present('audiovae.pth')||present('audiovae.safetensors'));
  }
  const int4=model==='breeze-int4';
  const weights=join(home,'models',int4?'breeze-tts-2-int4':'Breeze-TTS-2');
  const engine=['breeze_infer/runtime.py','breeze_infer/templates.py','models/fast_streaming.py'];
  const files=['config.json','tokenizer.json','audio_tokenizer/model.safetensors','audio_tokenizer/config.json'];
  if(int4){
    engine.push('models/quantized_checkpoint.py','models/int4_linear.py','models/int8_linear.py','models/offload.py',
      'models/breeze.py','models/breeze_config.py','models/stream_runtime/__init__.py','models/stream_runtime/inference/__init__.py');
    files.push('quant_manifest.json','quantized.safetensors','tokenizer_config.json','generation_config.json',
      'audio_tokenizer/preprocessor_config.json');
  }else files.push('model.safetensors.index.json','model-00001-of-00002.safetensors','model-00002-of-00002.safetensors');
  // Empty INT4 checkpoints must not displace a working original installation.
  const check=int4?hasData:existsSync;
  return engine.every(p=>existsSync(join(home,'engine',p)))&&files.every(p=>check(join(weights,p)));
}

// Bundled defaults and configured local WAVs are pinned separately.
// A selected ID is never interpreted as a filename from a caller.
function configuredReference(id,paths) {
  if (!paths.ttsHome) return null;
  let entry=paths.referenceVoices?.find(item=>item.id===id),preset;
  if(id==='iro'){
    if(!paths.referenceSha256){
      if(!hasIrodoriFiles(paths.ttsHome))return null;
      preset=silverDragon;
    }
    entry={id,name:'Iro',sha256:preset?.sha256??paths.referenceSha256};
  }else if(id==='whale'&&!entry){
    const model=['breeze-int4','breeze','voxcpm'].find(name=>hasEngine(name,paths));
    if(!model)return null;
    preset=blueWhale;
    entry={id,name:'大肥鱼',sha256:preset.sha256,language:'zh',ttsModels:{zh:model},
      suggestedText:preset.refText,...(isBreeze(model)?{refText:preset.refText}:{})};
  }
  if (!entry?.sha256) return null;
  const file=preset?join(projectRoot,preset.asset):join(paths.ttsHome,'references',entry.id+'.wav');
  try {
    const stat=lstatSync(file);
    const expected=preset?join(realpathSync(projectRoot),preset.asset):
      join(realpathSync(paths.ttsHome),'references',entry.id+'.wav');
    if (!stat.isFile() || stat.size>32*1024*1024 || stat.size<44 ||
        realpathSync(file)!==expected) return null;
    const bytes=readFileSync(file);
    if(bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||
        createHash('sha256').update(bytes).digest('hex')!==entry.sha256)return null;
    // Older installations registered this exact recording as a local "iro".
    // An unrelated clip with the same filename keeps its previous settings.
    if(id==='iro'&&entry.sha256===silverDragon.sha256)
      entry={...entry,name:'银龙',language:'ja'};
    return {...entry,file,...(preset?{bundled:true}:{})};
  }catch{return null;}
}

export function referenceFor(id='iro',paths=voicePaths){
  const entry=configuredReference(id,paths);
  if(!library||paths!==voicePaths)return entry;
  if(!entry&&(id==='iro'||paths.referenceVoices?.some(v=>v.id===id)))return null;
  return library.resolve(id,entry);
}
export function configuredReferences(paths=voicePaths){
  return [...new Set(['iro','whale',...(paths.referenceVoices??[]).map(v=>v.id)])]
    .map(id=>configuredReference(id,paths)).filter(Boolean);
}
export function referenceCatalog(paths=voicePaths) {
  const shared=configuredReferences(paths);
  return library&&paths===voicePaths?library.menu(shared).voices:shared;
}
