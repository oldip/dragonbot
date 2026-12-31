import {createHash,randomBytes} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {readSelected,checkImport,fingerprint,importFailure} from '../desktop-import.mjs';
import {isBreeze,ttsSettings,retainTts} from './tts-models.mjs';
import {presetFor} from './voice-styles.mjs';
import {looksSecret} from '../memory/guards.mjs';

const limit=32*1024*1024;
const sha=buf=>createHash('sha256').update(buf).digest('hex');
const idOf=digest=>'u'+digest.slice(0,24);
const label=name=>typeof name==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} _·.\-()（）]{0,39}$/u.test(name)&&
  !/[. ]$/.test(name)&&!looksSecret(name);
const key=name=>name.normalize('NFKC').toLowerCase();
const languages=['both','zh','ja'];
function savedTts(row){
  // Other source checkouts can share this library. Keep their known model
  // name on disk, and expand the precision only for a validated Breeze route.
  if(row.breezePrecision==='int4'&&row.ttsModels?.zh==='breeze')
    row={...row,ttsModels:{...row.ttsModels,zh:'breeze-int4'}};
  try{return ttsSettings(row,row.language);}
  catch{checkImport(false,'library');}
}
function saveRows(file,rows){
  const stored=rows.map(row=>row.ttsModels?.zh==='breeze-int4'
    ?{...row,ttsModels:{...row.ttsModels,zh:'breeze'},breezePrecision:'int4'}:row);
  atomic(file,JSON.stringify(stored));
}
const check=ok=>checkImport(ok,'wav');

// Validate actual audio frames rather than trusting the extension or byte rate.
// Rebuild the wrapper to drop incidental metadata, e.g. a recorder's GPS tags.
export function parseWav(bytes){
  check(bytes.length>=44&&bytes.length<=limit&&bytes.toString('latin1',0,4)==='RIFF'&&
    bytes.toString('latin1',8,12)==='WAVE'&&bytes.readUInt32LE(4)===bytes.length-8);
  let fmt,audio,offset=12;
  while(offset<bytes.length){
    check(offset+8<=bytes.length);
    const tag=bytes.toString('latin1',offset,offset+4),size=bytes.readUInt32LE(offset+4);
    offset+=8;
    check(size<=bytes.length-offset);
    if(tag==='fmt '){
      check(!fmt&&size>=16);
      const codec=bytes.readUInt16LE(offset),channels=bytes.readUInt16LE(offset+2),rate=bytes.readUInt32LE(offset+4);
      const frame=bytes.readUInt16LE(offset+12),bits=bytes.readUInt16LE(offset+14);
      check((codec===1&&[8,16,24,32].includes(bits)||codec===3&&bits===32)&&
        [1,2].includes(channels)&&rate>=8000&&rate<=96000&&frame===channels*bits/8&&bytes.readUInt32LE(offset+8)===frame*rate);
      fmt={rate,channels,frame,bits,codec,header:bytes.subarray(offset,offset+16)};
    }else if(tag==='data'){
      check(fmt&&!audio&&size>0&&size%fmt.frame===0);
      audio=bytes.subarray(offset,offset+size);
    }
    offset+=size+(size%2);
  }
  check(fmt&&audio&&offset===bytes.length);
  const {rate,frame,channels,codec,bits}=fmt;
  const seconds=audio.length/(rate*frame);
  check(seconds>=1&&seconds<=60);
  if(codec===3){
    for(let i=0;i<audio.length;i+=4)check(Number.isFinite(audio.readFloatLE(i)));
  }
  const wav=Buffer.alloc(44+audio.length+audio.length%2);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);fmt.header.copy(wav,20);
  wav.write('data',36);wav.writeUInt32LE(audio.length,40);audio.copy(wav,44);
  return {wav,info:{seconds,rate,channels,bits}};
}
// A local Breeze installation may ship a short presets.json alongside its
// WAVs. Only suggest the transcript of an exact recording (also accepting a
// metadata-stripped copy). Never infer a match from a filename or voice name.
export function breezeTranscripts(home){
  const hints=new Map();
  if(!home)return hints;
  const dir=join(home,'references');
  try{
    if(!lstatSync(dir).isDirectory()||realpathSync(dir)!==join(realpathSync(home),'references'))return hints;
    const data=readSelected(join(dir,'presets.json'),['.json'],128*1024);
    const presets=JSON.parse(data.toString('utf8').replace(/^\uFEFF/,''));
    if(!Array.isArray(presets))return hints;
    let budget=64*1024*1024;
    for(const preset of presets.slice(0,64)){
      try{
        const {id,text}=preset;
        if(typeof id!=='string'||!/^[a-z][a-z0-9_-]{0,30}$/.test(id)||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id))continue;
        const {refText}=ttsSettings({ttsModels:{zh:'breeze'},refText:text});
        const bytes=readSelected(join(dir,id+'.wav'),['.wav'],Math.min(limit,budget));
        budget-=bytes.length;
        const {wav}=parseWav(bytes);
        hints.set(sha(bytes),refText);
        hints.set(sha(wav),refText);
      }catch{/* A stale preset must not block importing a WAV. */}
    }
  }catch{/* Presets are optional. */}
  return hints;
}

function atomic(file,bytes){
  const tmp=file+'.'+randomBytes(10).toString('hex')+'.tmp';
  try{
    writeFileSync(tmp,bytes,{flag:'wx',mode:0o600,flush:true});
    renameSync(tmp,file);
  }finally{try{unlinkSync(tmp);}catch{}}
}

// New imports go to the Windows user's shared library. Earlier per-profile
// libraries are mounted read-only, without touching a profile's private data.
function legacyLibraries(folder){
  const parent=join(folder,'companions');
  if(!existsSync(parent)||!lstatSync(parent).isDirectory()||
     realpathSync(parent)!==join(realpathSync(folder),'companions'))return [];
  return readdirSync(parent,{withFileTypes:true})
    .filter(d=>d.isDirectory()&&/^[0-9a-f]{32}$/.test(d.name))
    .map(d=>join(parent,d.name)).sort()
    .filter(path=>realpathSync(path)===join(realpathSync(parent),basename(path))&&existsSync(join(path,'references','voices.json')))
    .map(path=>openReferenceLibrary(path));
}
// The same WAV may have been registered for different languages by different
// companions. Keep both uses and never delete one copy only to expose another.
function mergeLegacy(prior,clip){
  if(prior&&prior.sha256!==clip.sha256)return prior;
  const merged={...(prior??clip),imported:false,legacy:true};
  if(prior&&prior.language!==clip.language)delete merged.language;
  return merged;
}

// IDs and names only, never caller-provided paths. The WAV is checked again
// on every preview, worker start and destructive operation.
export function openReferenceLibrary(folder,transcripts=new Map(),{breezeEmotion=false}={}){
  function suggest(clip){
    const suggestion=!clip.refText&&transcripts.get(clip.sha256);
    return suggestion?{...clip,suggestedText:suggestion}:clip;
  }
  const dir=join(folder,'references'),index=join(dir,'voices.json');
  const display=join(dir,'display.json');
  const session=randomBytes(16);
  function safeDir(){
    checkImport(lstatSync(dir).isDirectory()&&realpathSync(dir)===join(realpathSync(folder),'references'),'library');
  }
  function readRows(file,max){
    if(!existsSync(file))return [];
    safeDir();
    const st=lstatSync(file);
    // A full bilingual style and a 1,000-character WAV transcript can span
    // over 9 KiB in UTF-8. Retain a bounded size for the shared catalogs.
    checkImport(st.isFile()&&st.size<=max*16384,'library');
    let rows;
    try{rows=JSON.parse(readFileSync(file,'utf8'));}catch{checkImport(false,'library');}
    checkImport(Array.isArray(rows)&&rows.length<=max,'library');
    return rows;
  }
  function list(){
    const seen=new Set();
    return readRows(index,64).map(row=>{
      const {id,name,sha256,language}=row??{};
      checkImport(typeof sha256==='string'&&/^[0-9a-f]{64}$/.test(sha256)&&id===idOf(sha256)&&
        !seen.has(id)&&label(name)&&[undefined,'zh','ja'].includes(language),'library');
      seen.add(id);
      return {id,name,sha256,...(language?{language}:{}),...savedTts(row)};
    });
  }
  function reference(id,entries){
    try{
      const row=(entries??list()).find(r=>r.id===id);
      if(!row)return null;
      safeDir();
      const file=join(dir,id+'.wav'),st=lstatSync(file);
      if(!st.isFile()||st.size<44||st.size>limit||realpathSync(file)!==join(realpathSync(dir),id+'.wav'))return null;
      const bytes=readFileSync(file);
      if(sha(bytes)!==row.sha256)return null;
      return {...row,file,imported:true};
    }catch{return null;}
  }
  function catalog(entries){
    try{
      const rows=entries??list();
      return rows.map(r=>reference(r.id,rows)).filter(Boolean);
    }catch{return [];}
  }
  function overrides(){
    const seen=new Set();
    return readRows(display,2048).map(row=>{
      const {id,sha256,name,hidden,language}=row??{};
      checkImport(typeof id==='string'&&/^[a-z][a-z0-9_-]{0,30}$/.test(id)&&
        typeof sha256==='string'&&/^[0-9a-f]{64}$/.test(sha256)&&!seen.has(id)&&
        label(name)&&typeof hidden==='boolean'&&(language===undefined||languages.includes(language)),'library');
      seen.add(id);
      return {id,sha256,name,hidden,...(language?{language}:{}),...savedTts(row)};
    });
  }
  function decorate(voice,edits){
    const edit=edits.find(v=>v.id===voice.id&&v.sha256===voice.sha256);
    // No override inherits the source. Explicit "both" can broaden a
    // single-language source without modifying config.json or legacy files.
    const originalLanguage=voice.language??'both';
    const language=edit?.language??originalLanguage;
    const clip={...voice,originalName:voice.name,originalLanguage,name:edit?.name??voice.name,hidden:edit?.hidden??false};
    delete clip.ttsModels;
    delete clip.refText;
    delete clip.breezeStreaming;
    delete clip.voiceStyles;
    Object.assign(clip,retainTts(edit?.ttsModels||edit?.voiceStyles?edit:voice,language));
    if(language==='both')delete clip.language;
    else clip.language=language;
    return clip;
  }
  function resolve(id,configured){
    try{
      let entry=configured??reference(id);
      if(!configured)for(const lib of legacyLibraries(folder)){
        const clip=lib.reference(id);
        if(clip)entry=mergeLegacy(entry,clip);
      }
      if(!entry||entry.imported)return entry??null;
      const clip=decorate(entry,overrides());
      return clip.hidden?null:clip;
    }catch{return null;}
  }
  function snapshot(shared){
    const rows=list(),edits=overrides(),outside=new Map(shared.map(v=>[v.id,v]));
    for(const lib of legacyLibraries(folder)){
      for(const clip of lib.catalog()){
        const prior=outside.get(clip.id);
        if(prior&&!prior.legacy)continue;
        outside.set(clip.id,mergeLegacy(prior??reference(clip.id,rows),clip));
      }
    }
    const sources=[...outside.values()].map(v=>decorate(v,edits));
    const revision=fingerprint(session,rows,edits,sources);
    return {rows,edits,sources,revision};
  }
  function menu(shared=[]){
    try{
      const {rows,sources,revision}=snapshot(shared);
      const voices=[...sources,...catalog(rows).filter(r=>!sources.some(v=>v.id===r.id))];
      return {voices:voices.filter(v=>!v.hidden).map(suggest),hiddenVoices:voices.filter(v=>v.hidden),voiceRevision:revision};
    }catch{
      // A broken index must never be silently replaced by an empty one.
      return {voices:shared,hiddenVoices:[],voiceRevision:''};
    }
  }
  function edit(req,shared=[]){
    try{
      const {rows,edits,sources,revision}=snapshot(shared);
      const {voiceId:id,operation}=req;
      checkImport(req.action==='apply'&&req.revision===revision,'conflict');
      const external=sources.find(v=>v.id===id);
      const clip=external??reference(id,rows);
      const updating=operation==='update'||operation==='rename';
      checkImport(clip&&(updating||operation==='remove'||operation==='restore')&&
        !!clip.hidden===(operation==='restore'),'conflict');
      const name=updating?req.name:clip.name;
      const language=operation==='update'?req.language:(clip.language??'both');
      checkImport(languages.includes(language),'language');
      let settings=retainTts(clip,language);
      if(operation==='update'){
        // Older editors send the model and transcript without a playback preference.
        if(req.ttsModels!==undefined||req.refText!==undefined){
          const prior=isBreeze(req.ttsModels?.zh)?clip.breezeStreaming:undefined;
          settings=ttsSettings({breezeStreaming:prior,voiceStyles:clip.voiceStyles,...req},language,
            {retain:req.voiceStyles===undefined});
        }else if(req.breezeStreaming!==undefined||req.voiceStyles!==undefined){
          settings=ttsSettings({...settings,...req},language);
        }
        // The desktop sends the whole form, including inherited values. A
        // rename must not freeze a legacy preset or restart its warm worker.
        if(settings.voiceStyles){
          for(const [lang,style] of Object.entries(settings.voiceStyles)){
            if(!clip.voiceStyles?.[lang]&&isDeepStrictEqual(style,presetFor(clip,lang,breezeEmotion)))
              delete settings.voiceStyles[lang];
          }
          if(!Object.keys(settings.voiceStyles).length)delete settings.voiceStyles;
        }
      }
      if(updating&&name!==clip.name){
        checkImport(label(name),'name');
        checkImport(![...rows,...sources].some(v=>v.id!==id&&key(v.name)===key(name)),'sameName');
      }
      if(external){
        const next=edits.filter(e=>e.id!==id);
        const hidden=operation==='remove';
        const languageChanged=language!==clip.originalLanguage;
        if(hidden||name!==clip.originalName||languageChanged||settings.ttsModels||settings.voiceStyles){
          next.push({id,name,sha256:clip.sha256,hidden,...(languageChanged?{language}:{}),...settings});
        }
        checkImport(next.length<=2048,'full');
        mkdirSync(dir,{recursive:true});
        safeDir();
        saveRows(display,next);
      }else if(updating){
        const row={id,name,sha256:clip.sha256,...(language==='both'?{}:{language}),...settings};
        saveRows(index,rows.map(v=>v.id===id?row:v));
      }else{
        // Delete only the verified library copy. Restore the index if another
        // process (for example a WAV player on Windows) holds the file open.
        saveRows(index,rows.filter(v=>v.id!==id));
        try{unlinkSync(clip.file);}
        catch(err){saveRows(index,rows);throw err;}
      }
      return {result:'ok',id,name,operation};
    }catch(err){return importFailure(err);}
  }
  function ingest(req,shared=[]){
    try{
      const bytes=readSelected(req.file,['.wav'],limit);
      const {rows,sources,revision:version}=snapshot(shared);
      const revision=fingerprint(session,bytes,version);
      if(req.action==='apply'&&revision!==req.revision)return {result:'conflict'};
      const {wav,info}=parseWav(bytes);
      const sha256=sha(wav),id=idOf(sha256),original=sha(bytes);
      const prior=sources.find(v=>v.id===id||v.sha256===sha256||v.sha256===original)??reference(id,rows);
      if(prior)return {result:prior.hidden?'hidden':'duplicate',name:prior.name};
      const others=rows.filter(r=>r.id!==id);
      checkImport(others.length<64,'full');
      if(req.action==='preview'){
        const suggestedText=transcripts.get(sha256);
        return {result:'preview',info,revision,...(suggestedText?{suggestedText}:{})};
      }
      checkImport(req.action==='apply'&&label(req.name)&&languages.includes(req.language),'name');
      checkImport(![...sources,...others].some(v=>key(v.name)===key(req.name)),'sameName');
      const row={id,name:req.name,sha256,...(req.language==='both'?{}:{language:req.language}),...ttsSettings(req,req.language,{adding:true})};
      mkdirSync(dir,{recursive:true});
      safeDir();
      const dest=join(dir,id+'.wav');
      atomic(dest,wav);
      try{saveRows(index,[...others,row]);}
      catch(err){try{unlinkSync(dest);}catch{}throw err;}
      return {result:'ok',name:row.name,id};
    }catch(err){return importFailure(err);}
  }
  return {catalog,reference,ingest,menu,resolve,edit};
}
