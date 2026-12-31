import {copyFileSync,existsSync,lstatSync,mkdtempSync,readFileSync,renameSync,rmSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {capture,ensureDir,regular,save} from './files.mjs';
import {withProgress} from './progress.mjs';
import {depot,offlineHint,registries,sourceMode} from './sources.mjs';

// Only the temporary installation lock references local tarballs. Verify
// against the project lock, never against hashes from the local cache.
export function localPackage(integrity,root=depot){
  if(!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity))throw Error('离线 npm 依赖缺少 SHA-512');
  const digest=Buffer.from(integrity.slice(7),'base64').toString('hex');
  const file=join(root,'npm',digest+'.tgz');
  if(!regular(file)||createHash('sha512').update(readFileSync(file)).digest('hex')!==digest)
    throw Error('npm · '+offlineHint);
  return file;
}

export function localLock(lock,stage,root=depot){
  const copy=structuredClone(lock);
  for(const [name,pkg] of Object.entries(copy.packages)){
    if(!name)continue;
    if(pkg.os&&!pkg.os.includes('win32')||pkg.cpu&&!pkg.cpu.includes('x64'))continue;
    // npm treats percent-encoded Chinese path segments in file: specs
    // literally. Relative paths also keep private absolute paths out.
    pkg.resolved='file:'+relative(stage,localPackage(pkg.integrity,root)).replaceAll('\\','/');
  }
  return copy;
}

function ready(root,lock){
  try{
    const modules=join(root,'node_modules');
    if(!lstatSync(modules).isDirectory())return false;
    const installed=JSON.parse(readFileSync(join(modules,'.package-lock.json'),'utf8')).packages;
    return Object.entries(lock.packages).every(([key,pin])=>{
      if(!key||pin.os&&!pin.os.includes(process.platform)||pin.cpu&&!pin.cpu.includes(process.arch))return true;
      if(!key.startsWith('node_modules/')||key.split('/').includes('..'))return false;
      const dir=join(root,key);
      if(!lstatSync(dir).isDirectory()||!pin.integrity||installed[key]?.integrity!==pin.integrity)return false;
      const pkg=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
      if(pkg.version!==pin.version)return false;
      if(pkg.main&&!['','.js','.cjs','.json','/index.js'].some(ext=>existsSync(join(dir,pkg.main+ext))))return false;
      return true;
    });
  }catch{return false;}
}

function packageStatus(cwd,lock){
  const packages=Object.entries(lock?.packages??{}).filter(([name,pkg])=>name&&
    (!pkg.os||pkg.os.includes(process.platform))&&(!pkg.cpu||pkg.cpu.includes(process.arch)))
    .map(([name])=>({path:join(cwd,name,'package.json'),name:name.split('node_modules/').at(-1)}));
  // A package.json may be written before the rest of the package. Do not
  // report a completed install until npm and the lock validation both pass.
  return done=>{
    const missing=packages.filter(pkg=>!existsSync(pkg.path));
    const found=packages.length-missing.length;
    const waiting=missing.length===1?' · 等待 '+missing[0].name:'';
    if(done)return packages.length?'npm 已检测到 '+found+'/'+packages.length+' 个包':'npm 依赖处理';
    return found?'npm 解包中 · 已检测到 '+found+'/'+packages.length+' 个包'+waiting:'npm 正在准备依赖';
  };
}

// npm can exit with just "Exit handler never called!" after repeated network
// failures. In that case the HTTP log still identifies the failed request.
export function npmFailure(err,status){
  const code=err.match(/npm (?:error|ERR!) code ([A-Z][A-Z0-9_]{0,47})\b/)?.[1]??
    err.match(/failed with ([A-Z][A-Z0-9_]{0,47})\b/)?.[1];
  const message={
    ECONNREFUSED:'连接被拒绝',ECONNRESET:'连接中断',ETIMEDOUT:'连接超时',ENOTFOUND:'域名解析失败',
    EAI_AGAIN:'域名解析超时',EINTEGRITY:'依赖校验失败',ENOSPC:'磁盘空间不足',EPERM:'文件被占用或无写入权限',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE:'证书校验失败',CERT_HAS_EXPIRED:'证书已过期'
  }[code];
  return message?message+' '+code:code??(status===null?'已中断':'退出码 '+status);
}

export function npmRunner(local){
  const pin=join(local,'npm-path.txt');
  const cli=[process.env.npm_execpath,join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'),
    existsSync(pin)&&readFileSync(pin,'utf8').trim()].find(s=>s&&isAbsolute(s)&&/[\\/]npm-cli\.js$/i.test(s)&&existsSync(s));
  if(!cli)throw Error('没有找到 npm，请双击安装环境.cmd 配置便携版。');
  return {cli,async exec(args,cwd,lock){
    const mode=sourceMode(),offline=mode==='offline';
    const targets=offline?['']:registries('npm',mode);
    const status=packageStatus(cwd,lock);
    const failures=[];
    for(const [i,registry] of targets.entries()){
      let host=offline?'离线文件':registry?new URL(registry).host:'本机配置的 npm 源';
      if(!offline&&!registry){
        const {out}=await capture(process.execPath,[cli,'config','get','registry','--no-update-notifier'],{cwd});
        if(URL.canParse(out.trim()))host=new URL(out.trim()).host||host;
      }
      console.log('  npm · '+(i?'换用 ':'')+host);
      const options=offline?['--offline']:['--fetch-retries=1','--fetch-retry-mintimeout=500','--fetch-timeout=30000',
        ...(registry?['--registry='+registry,'--replace-registry-host=npmjs']:[])];
      const {code,err}=await withProgress({},status,()=>capture(process.execPath,
        [cli,...args,...options,'--ignore-scripts','--no-audit','--no-fund','--no-update-notifier','--loglevel=http'],{cwd}));
      // Show only host names and error codes. npm diagnostic lines can
      // contain private registry URLs, log paths or credentials.
      const urls=[...err.matchAll(/http fetch GET \d+ (https?:\/\/\S+)/gi)].map(m=>m[1]);
      const origins=new Set(urls.filter(url=>URL.canParse(url)).map(url=>new URL(url).host));
      if(origins.size)console.log('  npm 实际来源 · '+[...origins].join('、'));
      if(code===0)return;
      const reason=npmFailure(err,code);
      failures.push(host+'（'+reason+'）');
      console.log('  npm 安装失败 · '+failures.at(-1));
    }
    throw Error('npm 安装失败 · '+failures.join(' / '));
  }};
}

// npm ci first removes node_modules. Build beside the destination to leave the
// last working tree intact if the registry, disk or integrity checks fail.
export async function installDeps(root,npm,local,repair=false){
  const lock=JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8'));
  if(!repair&&ready(root,lock)){console.log('  npm 依赖与锁文件一致，已跳过。');return;}
  const area=join(local,'setup');
  ensureDir(area);
  const stage=mkdtempSync(join(area,'npm-'));
  const modules=join(root,'node_modules');
  const backup=join(area,'previous-'+randomUUID());
  try{
    copyFileSync(join(root,'package.json'),join(stage,'package.json'));
    if(sourceMode()==='offline')save(join(stage,'package-lock.json'),JSON.stringify(localLock(lock,stage)));
    else copyFileSync(join(root,'package-lock.json'),join(stage,'package-lock.json'));
    await npm.exec(['ci','--include=dev','--prefix',stage],stage,lock);
    if(!ready(stage,lock))throw Error('npm 没有装齐锁文件中要求的依赖，已保留原环境');
    if(existsSync(modules)){
      if(!lstatSync(modules).isDirectory())throw Error('node_modules 不是普通目录，未替换。');
      renameSync(modules,backup);
    }
    try{renameSync(join(stage,'node_modules'),modules);}
    catch(error){
      if(existsSync(backup)&&!existsSync(modules))renameSync(backup,modules);
      throw error;
    }
    if(existsSync(backup))console.log('  旧依赖保留在 '+backup+'，确认正常后可移除。');
  }finally{
    if(dirname(stage)===resolve(area)&&lstatSync(stage).isDirectory())rmSync(stage,{recursive:true,force:true,maxRetries:2});
  }
}
export function pinRuntime(local,npm){
  for(const [name,value] of [['node',process.execPath],['npm',npm.cli]]){
    const file=join(local,name+'-path.txt');
    if(regular(file)&&readFileSync(file,'utf8').trim().toLowerCase()===value.toLowerCase())continue;
    save(file,value+'\n',{replace:true});
  }
}
