import {existsSync,lstatSync,readFileSync,renameSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {unzipSync} from 'fflate';
import {contained,sha256} from '../setup/files.mjs';
import {ciWorkflow} from '../source.mjs';

const sourceList='scripts/source-files.json',receipt='app/release.json';
const marker='local/github-source.json';
const required=['package.json','package-lock.json','desktop/panel.ps1','src/bridge.mjs',
  'scripts/update.mjs','scripts/update.ps1'];
const sourceRoot=new Set(['.gitattributes','.gitignore','README.md','LICENSE','config.example.json',
  'package.json','package-lock.json','安装环境.cmd','启动 DragonBot.cmd','更新 DragonBot.cmd']);
const portableRoot=new Set(['先读我.txt','启动 DragonBot.cmd','安装可选组件.cmd','更新 DragonBot.cmd']);
const validHash=/^[a-f0-9]{64}$/;
const badPath=()=>{throw Error('更新包内有无效、冲突或受保护的路径。');};
function validateName(name){
  if(typeof name!=='string'||!name||name.length>350||/[\\:\x00-\x1f*?"<>|]/.test(name)||
    name.split('/').some(p=>!p||p==='.'||/[ .]$/.test(p)||p.toLowerCase()==='.git'||
      /^(?:con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))badPath();
}
function owned(name,portable){
  validateName(name);
  if(portable){
    if(portableRoot.has(name))return;
    if(!name.startsWith('app/'))badPath();
    name=name.slice(4);
    if(['runtime/LICENSE','runtime/node.exe','runtime/npm.zip','第三方说明.txt'].includes(name))return;
    if(/^node_modules\/(?:@tencent-connect\/qqbot-nodejs|qrcode-terminal|ws|fflate|silk-wasm|undici|https-proxy-agent|agent-base|debug|ms)\//.test(name))return;
  }
  if(sourceRoot.has(name))return;
  if(!/^(assets|desktop|docs|prompts|scripts|skills|src|tests|voice|web)\//.test(name)||
    /(^|\/)(?:local|node_modules|recordings|\.env|credentials|__pycache__)(\/|$)/i.test(name))badPath();
}
function list(names,portable){
  if(!Array.isArray(names)||names.length>8000)badPath();
  const used=new Set();
  for(const name of names){
    owned(name,portable);
    if(used.has(name.toLowerCase()))badPath();
    used.add(name.toLowerCase());
  }
  const base=portable?'app/':'';
  if(!names.includes('启动 DragonBot.cmd')||!names.includes('更新 DragonBot.cmd')||
     !required.every(f=>names.includes(base+f))||
     !names.includes(portable?'app/runtime/node.exe':sourceList))throw Error('应用文件清单不完整。');
  return names;
}
function hashes(value,portable){
  if(!value||typeof value!=='object'||Array.isArray(value))badPath();
  const names=list(Object.keys(value),portable);
  for(const name of names)if(!validHash.test(value[name]))throw Error('文件校验清单损坏。');
  return new Map(Object.entries(value));
}
function json(bytes){
  try{return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));}
  catch{throw Error('版本清单无法读取，请重新完整解压。');}
}

// Do not extract into the application directory. Reject Windows aliases,
// duplicate entries and unreasonable sizes before inflating a single file.
export function unpack(bytes,portable){
  let prefix,total=0,count=0;
  const seen=new Set();
  const zip=unzipSync(bytes,{filter(entry){
    const directory=entry.name.endsWith('/');
    const name=directory?entry.name.slice(0,-1):entry.name;
    validateName(name);
    const [root,...parts]=name.split('/');
    prefix??=root;
    if(root!==prefix||portable&&root!=='DragonBot'||seen.has(name.toLowerCase()))badPath();
    seen.add(name.toLowerCase());
    if(++count>10000||entry.originalSize>128*1024*1024||(total+=entry.originalSize)>384*1024*1024)
      throw Error('更新包超出大小限制。');
    if(directory)return false;
    const path=parts.join('/');
    // GitHub zipballs can contain the repository's CI file. Count and
    // validate it above, but never inflate, install or track it as source.
    if(!portable&&path===ciWorkflow)return false;
    if(!(portable&&path===receipt))owned(path,portable);
    return true;
  }});
  return new Map(Object.entries(zip).map(([full,bytes])=>[full.slice(prefix.length+1),Buffer.from(bytes)]));
}

// Check each parent, including junctions and hard links. Any unexpected local
// file or directory remains untouched even when the ZIP wants to reuse its name.
function inspect(root,name){
  const dest=contained(root,name);
  let p=root;
  for(const part of name.split('/')){
    p=join(p,part);
    const st=lstatSync(p,{throwIfNoEntry:false});
    if(!st)return null;
    if(st.isSymbolicLink()||(p===dest?!st.isFile()||st.nlink!==1:!st.isDirectory()))
      throw Error('发现链接或文件类型冲突，请检查 '+name);
  }
  return readFileSync(dest);
}
export function installation(root,portable){
  if(portable){
    const data=inspect(root,receipt),record=json(data);
    if(record.product!=='DragonBot'||record.target!=='win32-x64')throw Error('此目录不是 Windows x64 发行包。');
    const previous=hashes(record.sha256,true);
    previous.set(receipt,sha256(data));
    return {portable,version:record.version,previous};
  }
  const names=list(json(inspect(root,sourceList)),false);
  const state=inspect(root,marker);
  const previous=state?hashes(json(state).sha256,false):new Map(names.map(n=>[n,null]));
  if(state){
    if(previous.size!==names.length||names.some(n=>!previous.has(n)))throw Error('本地源码清单已修改，请先备份改动。');
    previous.set(marker,sha256(state));
  }
  return {portable,version:json(inspect(root,'package.json')).version,previous,first:!state};
}
export function planArchive(root,current,bytes,revision){
  const {portable,previous}=current;
  const files=unpack(bytes,portable);
  if(portable){
    const pkg=json(files.get(receipt));
    if(pkg.product!=='DragonBot'||pkg.version!==revision||pkg.target!=='win32-x64'||
       json(files.get('app/package.json')).version!==revision)throw Error('发行包版本或平台与 GitHub 不符。');
    const expected=hashes(pkg.sha256,true);
    if(files.size!==expected.size+1)throw Error('压缩包和文件清单数量不符。');
    for(const [name,sum] of expected)
      if(!files.has(name)||sha256(files.get(name))!==sum)throw Error('发行包文件校验失败 '+name);
  }else{
    const entries=list(json(files.get(sourceList)),false);
    if(entries.length!==files.size||entries.some(n=>!files.has(n)))throw Error('源码压缩包与清单不一致。');
    if(json(files.get('package.json')).name!=='astra-qq')throw Error('项目名称不符。');
  }
  const next=new Map([...files].map(([name,data])=>[name,sha256(data)]));
  const changes=[];
  const targets=new Map();
  for(const name of new Set([...previous.keys(),...files.keys()])){
    if(name===marker)continue;
    const key=name.toLowerCase();
    if(targets.has(key)&&targets.get(key)!==name)badPath();
    targets.set(key,name);
    const old=inspect(root,name);
    const actual=old===null?undefined:sha256(old);
    if(actual===next.get(name))continue;
    if(actual!==undefined&&(!previous.has(name)||previous.get(name)&&previous.get(name)!==actual))
      throw Error('本机文件有改动，未覆盖 '+name+'。请先另存并还原该文件。');
    changes.push({name,actual,data:files.get(name)});
  }
  if(!portable&&changes.length){
    const data=Buffer.from(JSON.stringify({revision,sha256:Object.fromEntries(next)})+'\n');
    changes.push({name:marker,actual:previous.get(marker),data});
  }
  return {files,changes,backup:!!current.first};
}

export function workspace(root){
  root=resolve(root);
  if(!lstatSync(root).isDirectory())badPath();
  const stage=mkdtempSync(join(root,'.dragonbot-update-'));
  let preserve=false;
  return {stage,retain(){preserve=true;},close(){
    if(!preserve&&dirname(stage)===root&&lstatSync(stage).isDirectory())
      rmSync(stage,{recursive:true,force:true,maxRetries:3});
  }};
}

export function applyArchive(root,plan,work,{move=renameSync,deps=[],finish}={}){
  const {stage}=work;
  const saved=join(stage,'previous'),pending=join(stage,'incoming');
  const operations=[];
  for(const {name,actual,data} of plan.changes){
    const path=contained(root,name);
    const incoming=data!==undefined?contained(pending,name):null;
    if(incoming){
      mkdirSync(dirname(incoming),{recursive:true});
      writeFileSync(incoming,data,{flag:'wx'});
    }
    operations.push({name,path,incoming,actual,backup:contained(saved,name)});
  }
  const undo=[];
  try{
    for(const {name,path,incoming,actual,backup} of [...operations,...deps]){
      if(name){
        const old=inspect(root,name);
        if((old===null?undefined:sha256(old))!==actual)throw Error('检查后有文件发生变化，请重新运行更新。');
      }
      if(existsSync(path)){
        mkdirSync(dirname(backup),{recursive:true});
        move(path,backup);undo.push(()=>renameSync(backup,path));
      }
      if(incoming){
        mkdirSync(dirname(path),{recursive:true});
        move(incoming,path);undo.push(()=>renameSync(path,incoming));
      }
    }
    if(finish)finish();
    // A first Code → Download ZIP install has no local baseline. Save just
    // the displaced files so any manual source edits are recoverable.
    if(plan.backup&&existsSync(saved)){
      const backup='local/update-backups/'+Date.now();
      if(inspect(root,backup))throw Error('备份路径已存在。');
      mkdirSync(dirname(join(root,backup)),{recursive:true});
      move(saved,join(root,backup));
      console.log('原有改动文件已备份到 '+backup);
    }
  }catch(error){
    let failed=false;
    for(const revert of undo.reverse())try{revert();}catch{failed=true;}
    if(failed){
      work.retain();
      throw Error('部分文件被占用，已保留恢复文件，请检查 '+stage);
    }
    throw Error('更新中止，已恢复原文件。'+(error.code||error.message));
  }
}
