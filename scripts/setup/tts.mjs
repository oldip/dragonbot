import {existsSync,lstatSync,readFileSync,readdirSync,statfsSync,unlinkSync} from 'node:fs';
import {delimiter,dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {breezeHome,breezeInt4Home,hasEngine,readVoicePaths,referenceFor} from '../../src/calls/voice-paths.mjs';
import {isBreeze} from '../../src/calls/tts-models.mjs';
import {blueWhale,projectRoot,silverDragon} from '../../src/paths.mjs';
import {contained,download,ensureDir,matches,regular,run,save,sha256,unpack} from './files.mjs';
import {depot,offlineHint,sourceMode,ttsModels} from './sources.mjs';
import {preparePackages} from './pypi.mjs';

const versions={
  zh:{folder:'VoxCPM',name:'中文 VoxCPM2',sources:[
    ['OpenBMB/VoxCPM','300e4260b509066151d623dc9c0aa922cf82232b','16c9072d1142eb813a23adba3a4191cd14469bf52f28e30a790b4dd0ab2a6345','src/voxcpm']
  ]},
  ja:{folder:'Irodori-TTS',name:'日语 Irodori v5 Small',sources:[
    ['Aratako/Irodori-TTS','aeff5930839bd729b293b651b2371aa4e4c669bf','b72e0da53f24cd18fd1d1ecf930f36efd490e1db7f9c592fc326654cd3d2c70e','irodori_tts'],
    ['facebookresearch/dacvae','414c20785fc3a28373073ea8ef7a1316eeeaca6e','f8ca32de462acc6405d2b07e07f284c56ebddb79e2501b1bb3dd408ac34072b3','dacvae'],
    ['SesameAILabs/silentcipher','d46d7d0893a583d8968ab3a6626e2289faec9152','c9e47951a01cd05c8cbf1c5bd9e0b5e7990f0f7bd7ebcf6c39c00aa18bc2f18c','src/silentcipher']
  ]},
  'breeze-int4':{folder:'BreezeTTS-2-INT4',name:'中文 Breeze TTS 2 INT4',sources:[
    ['alimpfard/breeze-tts-2','26d42f53dbad35074f8acf41f29c122bb4235c48','32ec1a95b585d09c87995c45eeebe5c86ce91a739822ed883c79cb7432cab2e3',['breeze_infer','models','configs']]
  ]},
  breeze:{folder:'BreezeTTS-2',name:'中文 Breeze TTS 2',sources:[
    ['breezeblue-ai/breeze-tts','a43d19e718b322e1cb3b2aa66f6d37d7945f4b21','7499519de8a5f563087032134958c5772ff7f58e9be7da7b9415f37200051c7b',['breeze_infer','models','configs']]
  ]}
};
const modelRepos={
  zh:['openbmb/VoxCPM2'],
  ja:['Aratako/Irodori-TTS-v5-Small','Aratako/Semantic-DACVAE-Japanese-32dim','Sony/SilentCipher'],
  'breeze-int4':['alimpfard/breeze-tts-2-int4'],
  breeze:['BreezeBlue/Breeze-TTS-2']
};
const uvHash='6f6a56ca3972fb9cee588969bb47ae8578c8a19e484eb3cb6bea3aeaca8f4646';
const uvVersion='0.14.0',pythonVersion='3.12.14';
const pythonBuild='20260929',pythonName='cpython-'+pythonVersion+'+'+pythonBuild+'-x86_64-pc-windows-msvc-install_only_stripped.tar.gz';
const pythonHash='f38e68f4d612ade6dd50c894fc80b14c0be0c3b5201145d6fff5f20b9323204d';
const wheel='wheel==0.45.1 --hash=sha256:708e7481cc80179af0e556bbf0cc00b8444c7321e2700b8d8580231d13017248';
// Keep partially downloaded CUDA wheels resumable, including across hosts.
const cudaSizes={
  '224649fa0ab181ec483cc368e3303dda1760e4ba31bea806b88979f855436aaa':1867405006,
  '267c6724da81b9f0773c4707079f8e92b31fc95bf543845fb06ef9b5fdce99b0':2008471,
  'cd3232a562ad2a2699d48130255e1b24c07dfe694a40dcd24fad683c752de121':1862081240,
  '7533a17bed21e5b86b8c49fd79656779779f2c991aef2804af6f318d2022ea6a':2284785
};

export function modelFiles(home,lang){
  if(!Object.hasOwn(versions,lang))throw Error('未知语音语言');
  const records=ttsModels.filter(item=>modelRepos[lang].includes(item.repo));
  if(records.length!==modelRepos[lang].length)throw Error('语音模型清单不完整');
  return records.flatMap(({repo,revision,files})=>{
    const id=repo==='Sony/SilentCipher'?repo.toLowerCase():repo;
    const dir=join(home,'cache','hf','hub','models--'+id.replace('/','--'));
    const folder=lang==='zh'?join(home,'models','VoxCPM2'):
      isBreeze(lang)?join(home,versions[lang].folder,'models',repo.split('/')[1]):join(dir,'snapshots',revision);
    return files.map(item=>({
      url:'https://huggingface.co/'+repo+'/resolve/'+revision+'/'+item.file,
      name:repo.split('/')[1]+' · '+item.file,
      file:contained(folder,item.file),size:item.bytes,hash:item.sha256,
      ...(lang==='ja'?{ref:join(dir,'refs','main'),revision}:{})
    }));
  });
}
async function weights(home,lang,readOnly=false){
  const files=modelFiles(home,lang);
  const refs=new Map();
  for(const item of files){
    if(readOnly){
      if(!await matches(item.file,item.hash,item.size))throw Error('已有语音目录缺少文件或版本不同，未覆盖 '+item.file);
    }else await download(item);
    if(item.ref)refs.set(item.ref,item.revision);
  }
  for(const [ref,commit] of refs){
    if(readOnly){
      if(!regular(ref)||readFileSync(ref,'utf8').trim()!==commit)throw Error('已有模型版本不同，未改动 '+ref);
    }else save(ref,commit);
  }
}
async function setupUv(home,cache){
  const exe=join(home,'bin','uv.exe');
  if(await matches(exe,uvHash))return exe;
  const file='uv-'+uvVersion+'-py3-none-win_amd64.whl';
  const wheel=await download({file:join(cache,file),
    url:'https://files.pythonhosted.org/packages/bf/58/06a44d31faa6c149eb8ff52b5f8788a1a7ab49a99600d648c49c96d0f53d/'+file,
    hash:'bf2aa77b0798ddc74520593c4a89f37deca603761eec08a792587a934f42ecb3'});
  await unpack(wheel,name=>name==='uv-'+uvVersion+'.data/scripts/uv.exe'&&exe);
  if(!await matches(exe,uvHash))throw Error('uv 程序校验失败');
  return exe;
}

async function pythonRuntime(uv,options,cache){
  // Use the same pinned python-build-standalone release with or without
  // internet. uv also checks its own embedded digest before extracting.
  const offline=sourceMode()==='offline';
  const base=join(offline?depot:cache,'python');
  const file=join(base,pythonBuild,pythonName);
  if(!existsSync(join(options.env.UV_PYTHON_INSTALL_DIR,'cpython-'+pythonVersion+'-windows-x86_64-none','python.exe'))){
    if(offline){
      if(!await matches(file,pythonHash))throw Error('Python · '+offlineHint);
    }else{
      const url='https://releases.astral.sh/github/python-build-standalone/releases/download/'+pythonBuild+'/'+encodeURIComponent(pythonName);
      await download({url,file,hash:pythonHash,size:21992568});
    }
  }
  run(uv,['python','install',pythonVersion,'--offline','--mirror',pathToFileURL(base).href,'--no-bin','--no-registry'],options);
}

// Stage only the two pinned CUDA wheels as local URLs. Keep the checked-in
// requirements unchanged. Local-only mode never resolves a registry URL.
export async function pythonRequirements(text,packages,offline){
  const lines=text.trim().split(/\r?\n/);
  for(const [index,line] of lines.entries()){
    if(!line.includes(' @ '))continue;
    const m=/^(torch|torchaudio) @ (https:\/\/download-r2\.pytorch\.org\/whl\/cu130\/([\w.%-]+\.whl)) --hash=sha256:([a-f0-9]{64})$/.exec(line);
    if(!m)throw Error('未知的 Python 依赖来源');
    const [,name,url,encoded,hash]=m;
    const file=contained(packages,decodeURIComponent(encoded));
    if(offline){
      if(!await matches(file,hash))throw Error(name+' · '+offlineHint);
    }else await download({url,file,hash,size:cudaSizes[hash]});
    lines[index]=name+' @ '+pathToFileURL(file).href+' --hash=sha256:'+hash;
  }
  const build=lines.filter(s=>/^(?:setuptools|packaging)==/.test(s));
  // Each source distribution builds in its own tree. Keep the staging
  // folder short: setuptools' default build/bdist.win-amd64/wheel can
  // put both package metadata and the word lists over Windows MAX_PATH.
  const buildOptions=['argbind','julius','randomname']
    .filter(pkg=>lines.some(line=>line.startsWith(pkg+'==')))
    .flatMap(pkg=>['--config-settings-package',pkg+':--build-option=--bdist-dir=b']);
  return {build:[...build,wheel].join('\n'),buildOptions,main:lines.join('\n')};
}

export async function pythonPackages(uv,exe,requirements,cache,options){
  const mode=sourceMode(),offline=mode==='offline';
  const packages=join(offline?depot:cache,'python','packages');
  const plan=await pythonRequirements(readFileSync(requirements,'utf8'),packages,offline);
  const {build,buildOptions,main}=plan;
  const temp=join(cache,randomUUID());
  const prep=temp+'-build.txt',all=temp+'-install.txt';
  const args=['pip','install','--python',exe,'--no-deps','--require-hashes','--no-python-downloads',
    '--offline','--no-index','--find-links',packages];
  function install(){
    if(buildOptions.length)run(uv,[...args,'--only-binary',':all:','-r',prep],options);
    run(uv,[...args,'--no-build-isolation',...buildOptions,'-r',all],options);
  }
  try{
    save(prep,build);save(all,main);
    if(!offline){
      // Older installers populated the venv but did not keep a wheel folder.
      // Let uv reuse a complete installation before requesting any files.
      if(existsSync(join(dirname(dirname(exe)),'Lib','site-packages','torch'))){
        try{install();return;}
        catch{console.log('  现有 Python 环境需要补齐依赖，正在检查缓存…');}
      }
      await preparePackages(plan,packages);
    }
    console.log('  正在从本地文件安装 Python 依赖…');
    install();
  }finally{for(const file of [prep,all])if(regular(file))unlinkSync(file);}
}
async function sources(spec,project,cache){
  for(const [repo,revision,hash,subtree] of spec.sources){
    const base=repo.split('/')[1];
    const zip=await download({url:'https://codeload.github.com/'+repo+'/zip/'+revision,
      file:join(cache,base+'-'+revision+'.zip'),hash});
    const prefix=base+'-'+revision+'/';
    await unpack(zip,name=>{
      if(!name.startsWith(prefix))return false;
      const rel=name.slice(prefix.length);
      if(rel==='LICENSE')return join(project,'licenses',base+'.txt');
      if(Array.isArray(subtree)){
        if(!subtree.some(dir=>rel.startsWith(dir+'/'))||!/\.(?:py|json)$/.test(rel))return false;
        return contained(join(project,'engine'),rel);
      }
      if(!rel.startsWith(subtree+'/'))return false;
      // Auxiliary inference packages are pure Python. Keep them next to
      // irodori_tts, so neither Git nor a global editable install is needed.
      return contained(project,base==='silentcipher'?rel.slice(4):rel);
    });
  }
}
function environment(home){
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(?:windir|systemroot|systemdrive|comspec|path|pathext|userprofile|homedrive|homepath|temp|tmp|localappdata|appdata|programdata|programfiles(\(x86\))?|commonprogramfiles|processor_architecture|number_of_processors|cuda_path|cuda_visible_devices|https?_proxy|no_proxy|ssl_cert_file)$/i.test(key)));
  const pathKey=Object.keys(env).find(k=>k.toUpperCase()==='PATH')??'PATH';
  env[pathKey]=[join(dirname(home),'bin'),env[pathKey]].filter(Boolean).join(delimiter);
  return {...env,UV_PYTHON_INSTALL_DIR:join(home,'python'),UV_CACHE_DIR:join(home,'cache','uv'),
    UV_NO_CONFIG:'1',UV_PYTHON_NO_REGISTRY:'1',UV_HTTP_TIMEOUT:'60',UV_HTTP_RETRIES:'1',UV_SYSTEM_CERTS:'true',
    ...(sourceMode()==='offline'?{UV_OFFLINE:'1'}:{}),
    HF_HOME:join(home,'cache','hf'),HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',
    GRADIO_ANALYTICS_ENABLED:'False',DO_NOT_TRACK:'1',
    NUMBA_CACHE_DIR:join(home,'cache','numba'),MPLCONFIGDIR:join(home,'cache','mpl'),PYTHONUTF8:'1'};
}
function verifyPython(exe,env,project,lang){
  const breeze=isBreeze(lang);
  const imports={
    zh:['from voxcpm import VoxCPM','import voxcpm.model.voxcpm2'],
    ja:['from irodori_tts.inference_runtime import InferenceRuntime','from dacvae import DACVAE','import silentcipher'],
    breeze:[
      'if not torch.cuda.is_bf16_supported(): raise RuntimeError("Breeze TTS 2 requires BF16 support.")',
      'from breeze_infer.runtime import load_runtime, set_all_seeds, update_generation_config_for_breeze',
      'from breeze_infer import templates',
      'from models.fast_streaming import FastBreezeStreamingRuntime, FastStreamingConfig',
      'from qwen_tts import Qwen3TTSTokenizer'
    ]
  };
  const probe=[
    'import sys, os, torch, torchaudio, soundfile, numpy',
    'if not torch.cuda.is_available(): raise RuntimeError("CUDA unavailable. Check the NVIDIA driver for CUDA 13.")',
    'torch.zeros(1, device="cuda").add_(1).cpu()',
    'sys.path.insert(0, sys.argv[1])',
    ...imports[breeze?'breeze':lang],
    ...(lang==='breeze-int4'?['from models.int4_linear import Int4Linear',
      'from models.quantized_checkpoint import load_quantized_runtime, read_manifest']:[]),
    'print("  PyTorch",torch.__version__,"·",torch.cuda.get_device_name(0))'
  ].join('\n');
  const modules=lang==='zh'?join(project,'src'):breeze?join(project,'engine'):project;
  // The tokenizer imports optional SoX and flash-attn paths we don't use.
  // Show the device on success, keep the Python traceback on failure.
  const output=run(exe,['-I','-B','-X','utf8','-W','ignore:invalid escape sequence:SyntaxWarning','-c',probe,modules],
    {env,cwd:project,quiet:breeze,label:'语音模块或 CUDA 检查，请确认 NVIDIA 驱动支持 CUDA 13'+(breeze?' 且显卡支持 BF16':'')});
  if(output)console.log('  '+output.split(/\r?\n/).at(-1).trim());
}

// All Mandarin engines share the same recording. A pre-existing local
// reference with this ID takes precedence and must not be rewritten.
export function chineseVoiceStatus(paths){
  if(paths.referenceVoices?.some(v=>v.id==='whale'))return '已保留自定义参考音';
  const voice=referenceFor('whale',paths);
  if(!voice?.bundled||voice.language!=='zh'||voice.sha256!==blueWhale.sha256)
    throw Error('内置声线「大肥鱼」校验失败，请从完整源码恢复 '+blueWhale.asset);
  return '默认声线「大肥鱼」仅用于中文';
}

export async function installTts(local,lang){
  if(!Object.hasOwn(versions,lang))throw Error('未知语音语言');
  const paths=readVoicePaths(local);
  if(paths.error)throw Error(paths.error);
  if(lang==='ja'&&!paths.referenceSha256&&
      !await matches(join(projectRoot,silverDragon.asset),silverDragon.sha256,silverDragon.size))
    throw Error('内置声线「银龙」校验失败，请从完整源码恢复 '+silverDragon.asset);
  if(lang!=='ja'&&!paths.referenceVoices?.some(v=>v.id==='whale')&&
      !await matches(join(projectRoot,blueWhale.asset),blueWhale.sha256,blueWhale.size))
    throw Error('内置声线「大肥鱼」校验失败，请从完整源码恢复 '+blueWhale.asset);
  function complete(status){
    if(lang!=='ja')return status+'，'+chineseVoiceStatus(paths);
    const voice=referenceFor('iro',paths);
    if(!voice)throw Error('日语引擎已安装，但默认参考音不可用。请检查参考文件和 local/config.json。');
    return status+(voice.sha256===silverDragon.sha256?'，默认声线「银龙」仅用于日语':'，已保留自定义参考音');
  }
  const home=paths.ttsHome,spec=versions[lang],project=join(home,spec.folder);
  const venv=join(project,'.venv'),exe=join(venv,'Scripts','python.exe');
  const marker=join(project,'.dragonbot-setup');
  const breeze=isBreeze(lang),int4=lang==='breeze-int4';
  const requirements=join(import.meta.dirname,'requirements-'+(breeze?'breeze':lang)+'.txt');
  const identity=sha256(JSON.stringify(spec)+pythonVersion+uvVersion+readFileSync(requirements,'utf8').replaceAll('\r',''));
  const managed=regular(marker)&&readFileSync(marker,'utf8')===identity;
  if(breeze){
    // Playback prefers an explicit location, then the portable environment,
    // then an existing per-user installation. Don't shadow a working one.
    const chosen=int4?breezeInt4Home(paths):breezeHome(paths);
    const key=int4?'breezeInt4Home':'breezeHome';
    const different=chosen.toLowerCase()!==project.toLowerCase();
    if((!managed||different)&&hasEngine(lang,paths))
      return complete('已复用现有 '+spec.name+'，保留原环境');
    if(paths[key]&&different)
      throw Error('已配置的 '+spec.name+' 目录不完整，未覆盖。请检查 local/config.json 的 '+key+'，或选 '+(int4?'I':'B')+' 重新连接。');
    if(int4&&sourceMode()==='offline'&&!existsSync(join(depot,'files',spec.sources[0][2]))&&!managed)
      throw Error('本机缺少 Breeze INT4 安装文件，请在安装菜单按 M 切换到在线源，再选 1。');
  }
  // Respect a pre-existing, possibly hand-tuned environment. In particular
  // never install into or run code from a configured third-party directory.
  if(resolve(home).toLowerCase()!==resolve(local,'tts').toLowerCase()||
     (!managed&&existsSync(project)&&readdirSync(project).length)){
    if(breeze||!regular(exe)||!existsSync(join(project,spec.sources[0][3],'__init__.py')))
      throw Error('检测到自定义或未完成的语音环境，已保留。请检查 local/config.json 的 ttsHome 和 '+spec.folder);
    console.log('  复用现有目录，只核对模型文件，不修改 Python 环境。');
    await weights(home,lang,true);
    return complete('已核对现有模型，保留原环境');
  }
  const gpu=join(process.env.SystemRoot,'System32','nvidia-smi.exe');
  if(!existsSync(gpu)&&!process.env.PATH?.split(delimiter).some(folder=>folder&&existsSync(join(folder,'nvidia-smi.exe'))))
    throw Error('未找到 NVIDIA 驱动，已跳过大文件下载。原生通话不需要本地显卡。');
  ensureDir(home);
  const cache=join(local,'downloads');
  const space=statfsSync(home);
  const missing=modelFiles(home,lang).filter(item=>!existsSync(item.file)).reduce((sum,item)=>sum+item.size,0);
  if(space.bavail*space.bsize<missing+(existsSync(exe)?0:sourceMode()==='offline'?8e9:10e9))
    throw Error('磁盘空间不足，建议为这套 TTS 预留 '+(lang==='breeze'?20:15)+' GB');
  ensureDir(project);
  save(marker,identity);
  const env=environment(home);
  const uv=await setupUv(home,cache);
  const options={env,cwd:home,label:'本地 Python 环境安装'};
  console.log('  准备独立 Python '+pythonVersion+' 和 '+spec.name+' 依赖');
  await pythonRuntime(uv,options,cache);
  if(!existsSync(exe)){
    if(existsSync(venv)&&!lstatSync(venv).isDirectory())throw Error('虚拟环境目录无效');
    run(uv,['venv','--no-project','--managed-python','--python',pythonVersion,venv],options);
  }
  await pythonPackages(uv,exe,requirements,cache,options);
  run(uv,['pip','check','--python',exe],options);
  await sources(spec,project,cache);
  console.log('  检查显卡和推理模块，随后准备模型权重');
  verifyPython(exe,env,project,lang);
  await weights(home,lang);
  if(breeze&&!hasEngine(lang,paths))throw Error(spec.name+' 安装不完整，请重试');
  return complete('依赖、CUDA 和权重校验通过');
}
