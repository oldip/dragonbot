import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {projectRoot} from '../src/paths.mjs';
import {components,installComponent} from './setup/components.mjs';
import {installDeps,npmRunner,pinRuntime} from './setup/npm.mjs';
import {run} from './setup/files.mjs';
import {bundleType,candidates,sourceMode,sourceNames,ttsModels} from './setup/sources.mjs';

// Explicit opt-in list for the default plan. A new engine must never start
// downloading weights just because it was added to the component catalog.
const defaults=['memory','preview','phone','ffmpeg','silver','asr','whale'];
const withDefaults=selected=>new Map([...defaults.map(key=>[key,[]]),...selected]);
const optional=['breeze-int4','breeze','ja','qwen-asr'];
const numbered=[...optional,...defaults];
const manual={r:'rvc',l:'cubism',i:'breeze-int4',b:'breeze',s:'silver'};

const help=[
  '双击 安装环境.cmd 进入菜单，或运行 npm run setup -- 加以下参数。',
  '  --default                基础环境、向量记忆、面板预览、手机隧道、FFmpeg、银龙、SenseVoice 和大肥鱼',
  '                           可叠加其他选项，如 --default --breeze-int4 --ja',
  '  --basic                  仅安装基础环境',
  '  --check                  仅检查，不安装',
  '  --repair                 重新安装所选 npm 依赖',
  '  --source cn              源码包默认国内镜像优先，可换 auto、official 或 offline',
  '  --memory --preview --phone --ffmpeg     可按需组合',
  '  --asr                    本地识别 SenseVoice（约 240 MB）',
  '  --qwen-asr               本地语音识别 Qwen3-ASR 0.6B INT8（非必需，约 987 MB）',
  '                           识别准确率可能比 SenseVoice 更高',
  '                           两者使用 CPU，可单独安装，另选中文或日语配音',
  '  --breeze-int4 [已有目录]  自动安装中文 Breeze TTS 2 INT4（大肥鱼默认，显存 8 GB 及以下推荐 INT4）',
  '  --breeze [已有目录]       自动安装中文 Breeze TTS 2 原版（BF16）',
  '                           以上两项指定路径时只连接已有环境',
  '  --ja                     自动安装 Irodori（日语「银龙」）',
  '  --rvc 已有目录            连接本机 RVC',
  '  --silver [角色目录 Studio目录]  下载银龙形象，或从已有的两个目录安装',
  '  --whale                  下载大肥鱼形象 · 蓝鲸女仆（CC BY-NC-SA 4.0）',
  '  --cubism SDK压缩包        使用已取得授权的官方 Web 5 R6 原包',
  '  --memory-from 目录 或 --preview-from 安装包    复用本地文件',
  '  --asr-from 目录            复用所选识别模型和词表，未选时默认 SenseVoice',
  '  --qwen-asr-from 目录       从本地目录安装 Qwen3-ASR'
].join('\n');
const prompts={
  breeze:['可信的 Breeze TTS 2 根目录（包含 .venv、engine 和 models）'],
  'breeze-int4':['可信的 Breeze TTS 2 INT4 根目录（包含量化版 engine 和 models，需原版或量化版 Python 环境）'],
  rvc:['可信的 RVC 根目录（包含 runtime、infer 和 assets）'],
  silver:['角色目录 characters/astra','LangCore Studio 源码目录'],
  cubism:['已阅读并同意 Live2D 许可后，指定官方 CubismSdkForWeb-5-r.6.zip']
};
const clean=value=>value.trim().replace(/^"(.*)"$/,'$1').replace(/^'(.*)'$/,'$1').trim();

export function parseArgs(args){
  const source=args.indexOf('--source');
  if(source>=0){
    if(!args[source+1]?.trim()||args.lastIndexOf('--source')!==source)throw Error('--source 需要一个下载源');
    const mode=sourceMode(args[source+1]);
    return {...parseArgs([...args.slice(0,source),...args.slice(source+2)]),source:mode};
  }
  if(!args.length)return {menu:true};
  if(args.length===1&&['--menu','--check','--help'].includes(args[0]))return {[args[0].slice(2)]:true};
  const selected=new Map();
  let repair=false,standard=false,asrFrom;
  for(let i=0;i<args.length;i++){
    const flag=args[i];
    if(flag==='--zh')throw Error('--zh 已停用，已安装的 VoxCPM 2 可继续使用。请移除此参数，或改用 --breeze-int4 或 --breeze 安装中文配音、--ja 安装日语配音。');
    if(flag==='--repair'){repair=true;continue;}
    if(flag==='--default'){
      if(standard)throw Error('--default 重复');
      standard=true;continue;
    }
    if(flag==='--basic'){if(args.length!==1)throw Error('--basic 需单独使用');continue;}
    const from=['--memory-from','--preview-from','--asr-from','--qwen-asr-from'].includes(flag);
    const key=flag.slice(2,from?-5:undefined);
    const duplicate=flag==='--asr-from'?asrFrom:selected.has(key);
    if(!flag.startsWith('--')||!Object.hasOwn(components,key)||duplicate)throw Error('安装参数未知或重复，请用 --help 查看。');
    const paths=[];
    const auto=numbered.includes(key)&&(args[i+1]===undefined||args[i+1].startsWith('--'));
    const count=from?1:auto?0:prompts[key]?.length??0;
    for(let n=0;n<count;n++){
      const input=clean(args[++i]??'');
      if(!input||input.startsWith('--'))throw Error(flag+' 缺少本地路径');
      paths.push(resolve(input));
    }
    if(flag==='--asr-from')asrFrom=paths;
    else selected.set(key,paths);
  }
  if(asrFrom){
    const reuseQwen=selected.get('qwen-asr')?.length===0;
    if(reuseQwen)selected.set('qwen-asr',asrFrom);
    if(!reuseQwen||standard||selected.has('asr'))selected.set('asr',asrFrom);
  }
  return {selected:standard?withDefaults(selected):selected,repair};
}

export function menuChoice(line){
  const text=line.trim().toLowerCase();
  if(text==='q')return {cancel:true};
  if(text==='c')return {check:true};
  if(!text)return parseArgs(['--default']);
  if(text==='0')return parseArgs(['--basic']);
  const entries=text.split(/[\s,，、]+/).filter(Boolean).flatMap(k=>k==='1234'?[...k]:[k]);
  const selected=new Map(),localPaths=new Set();
  for(const k of new Set(entries)){
    if(k==='d')continue;
    if(k==='123')throw Error('可选模型编号已调整，请输入 1234 全选，或按新菜单选择。');
    const path=Object.hasOwn(manual,k);
    const key=path?manual[k]:/^[1-9]\d*$/.test(k)&&numbered[Number(k)-1];
    if(!key)throw Error('请填写菜单中的编号或字母，多项用空格分隔。');
    if(selected.has(key))throw Error('同一组件请只选自动安装或手动接入其中一种。');
    selected.set(key,[]);
    if(path)localPaths.add(key);
  }
  if(!entries.length)throw Error('请填写选项，或直接回车。');
  return {selected:entries.includes('d')?withDefaults(selected):selected,localPaths};
}

export async function menu(ask,initial=sourceMode()){
  let mode=initial;
  console.log('\n下载源 · '+sourceNames[mode]+'    输入 M 更换，仅本次安装生效。');
  if(mode==='offline'){
    const type=bundleType();
    console.log(type==='full'?'输入 D 2 3 4 可安装默认组件、原版中文配音、日语配音和 Qwen3-ASR。下载 INT4 请先按 M 切换下载源。':
      type==='base'?'按回车安装默认组件。下载第 1–4 项可选模型，请先按 M 切换下载源。':
        '只读取本机文件，不联网下载。缺少组件时请按 M 切换下载源。');
  }
  else if(mode!=='official')console.log('可从第三方镜像下载公开组件，按项目清单校验。仅使用原站请选「仅官方源」。');
  console.log('\n回车或 D  默认安装（基础环境和第 5–11 项）');
  const show=keys=>keys.forEach(key=>console.log('  '+String(numbered.indexOf(key)+1).padStart(2)+'  '+components[key]));
  console.log('\n可选模型（默认跳过，中文配音通常二选一，输入 1234 全选四项）');
  show(optional);
  console.log('\n默认组件（可按编号单独补装）');
  show(defaults);
  console.log('\n使用已有文件');
  const labels={'breeze-int4':'连接已有 Breeze TTS 2 INT4 目录',breeze:'连接已有 Breeze TTS 2 原版目录',silver:'从已有角色和 Studio 目录安装银龙'};
  for(const [letter,key] of Object.entries(manual))console.log('   '+letter.toUpperCase()+'  '+(labels[key]??components[key]));
  console.log('\n   0  只装基础环境      C  只检查      Q  退出');
  console.log('本地识别使用 CPU。自动安装本地配音需要 NVIDIA 显卡和支持 CUDA 13 的驱动。');
  console.log('安装器不收集密钥，不绑定 QQ，不启动通话。');
  console.log('输入 D 1 3 可在默认安装上加 INT4 中文和日语配音。只填编号会安装基础环境和指定组件。');
  let plan;
  while(!plan){
    const line=await ask('请选择，直接回车默认安装 > ');
    if(line===null)return {cancel:true};
    if(line.trim().toLowerCase()==='m'){
      const option=await ask('下载源  1 自动选源  2 国内镜像优先  3 仅官方源  4 仅离线文件（回车保留）> ');
      if(option===null)return {cancel:true};
      const key=option.trim();
      if(key&&!/^[1-4]$/.test(key)){console.log('请输入 1–4，原下载源未变。');continue;}
      if(key)mode=['auto','cn','official','offline'][Number(key)-1];
      console.log('本次下载源 · '+sourceNames[mode]+'。请继续选择组件。');
      continue;
    }
    try{plan=menuChoice(line);}catch(error){console.log(error.message);}
  }
  if(!plan.selected)return plan;
  if(mode!==initial)plan.source=mode;
  const voices=['breeze-int4','breeze','ja'].filter(k=>plan.selected.has(k)&&!plan.localPaths?.has(k));
  if(voices.length){
    console.log('\n已选 '+voices.map(k=>components[k]).join('、')+'。');
    console.log((mode==='offline'?'将使用本机已有的 Python、PyTorch 安装文件。':'另需下载 Python、PyTorch 等。')+'建议预留 '+(15*voices.length+(voices.includes('breeze')?5:0))+' GB。');
    if(voices.includes('breeze')||voices.includes('breeze-int4')){
      console.log('两版 Breeze 均需显卡支持 BF16。INT4 可单独安装，已有完整环境将优先复用。');
      if(voices.includes('breeze-int4'))console.log('INT4 量化版 · https://huggingface.co/alimpfard/breeze-tts-2-int4');
      const model=ttsModels.find(m=>m.repo==='BreezeBlue/Breeze-TTS-2');
      const license='https://huggingface.co/'+model.repo+'/resolve/'+model.revision+'/LICENSE';
      const [domestic]=candidates(license,'cn');
      if(mode==='cn'||mode==='auto')console.log('模型许可（魔搭） '+domestic);
      console.log('模型许可（原站） https://huggingface.co/'+model.repo+'/blob/'+model.revision+'/LICENSE');
    }
    if(voices.includes('ja'))console.log('日语自带「银龙」声线，无需另备参考音。');
    const confirm=await ask('确定安装以上本地语音？输入 Y 继续，回车跳过语音 > ');
    if(confirm===null)return {cancel:true};
    if(!/^y(es)?$/i.test(confirm.trim()))for(const key of voices)plan.selected.delete(key);
  }
  for(const [key,paths] of plan.selected){
    if(!plan.localPaths?.has(key))continue;
    console.log('\n可拖入文件或文件夹，直接回车跳过该项。');
    for(const question of prompts[key]){
      const answer=await ask(question+' > ');
      if(answer===null)return {cancel:true};
      if(!clean(answer)){plan.selected.delete(key);break;}
      paths.push(resolve(clean(answer)));
    }
  }
  return plan;
}
async function promptPlan(initial){
  const terminal=createInterface({input:process.stdin,output:process.stdout,crlfDelay:Infinity});
  const rows=terminal[Symbol.asyncIterator]();
  try{return await menu(async message=>{
    process.stdout.write(message);
    const next=await rows.next();
    return next.done?null:next.value;
  },initial);}finally{terminal.close();}
}

export async function applyOptions(selected,context,install=installComponent){
  const results=[];
  for(const [key,values] of selected){
    const name=components[key].split(' · ')[0];
    console.log('\n['+(results.length+1)+'/'+selected.size+'] 安装 '+name);
    try{
      const detail=await install(key,values,context);
      results.push({key,name,ok:true,detail});
    }catch(error){
      results.push({key,name,ok:false,detail:error.message});
      console.error('  '+name+' 未完成 · '+error.message);
    }
  }
  return results;
}
async function main(){
  let plan=parseArgs(process.argv.slice(2));
  if(plan.help){console.log(help);return;}
  if(process.platform!=='win32'||process.arch!=='x64'||Number(process.versions.node.split('.')[0])<22)
    throw Error('需要 Windows x64 和 64 位 Node.js 22+（含 npm）。');
  const mode=plan.source??sourceMode();
  if(plan.menu)plan=await promptPlan(mode);
  if(plan.cancel){console.log('已退出。');return;}
  const local=join(projectRoot,'local');
  const doctor=()=>run(process.execPath,[join(projectRoot,'scripts','doctor.mjs'),...(plan.check?[]:['--compact'])],
    {env:{...process.env,ASTRA_QQ_LOCAL:local},label:'环境检查，请根据上面的缺少项处理'});
  if(plan.check){doctor();return;}
  process.env.DRAGONBOT_SOURCE=plan.source??mode;
  console.log('本次下载源 · '+sourceNames[process.env.DRAGONBOT_SOURCE]);
  console.log('\n配置基础环境 · Node.js '+process.version);
  if(!existsSync(join(projectRoot,'package-lock.json')))throw Error('缺少 package-lock.json，请完整解压源码。');
  const npm=npmRunner(local);
  await installDeps(projectRoot,npm,local,plan.repair);
  pinRuntime(local,npm);
  const results=await applyOptions(plan.selected,{local,npm,repair:plan.repair});
  console.log('\n检查安装结果');
  let healthy=true;
  try{doctor();}catch{healthy=false;}
  console.log('\n'+(healthy?'基础环境已就绪。双击「启动 DragonBot.cmd」打开面板。':'基础检查未通过，请先处理上面的缺少项。'));
  for(const {name,ok,detail} of results)console.log('  '+(ok?'✓ ':'× ')+name+'  '+detail);
  if(results.some(r=>r.ok&&r.key==='ja'))
    console.log('到「通话中心」选「日语」，点「合成试听」听一句问候。已有声线选择会保留。');
  if(results.some(r=>r.ok&&['breeze','breeze-int4'].includes(r.key)))
    console.log('到「通话中心」选「中文」，点「合成试听」。在「编辑声线」里切换模型。已有声线选择会保留。');
  if(results.some(r=>!r.ok)){
    console.log('部分组件未完成。可重新运行安装器，只选需要重试的项目。');
    if(results.some(r=>!r.ok&&r.key==='memory'))
      console.log('单独重试向量记忆请选 5。要更换下载源，请先输入 M。');
    process.exitCode=1;
  }
  if(!healthy)process.exitCode=1;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  main().catch(error=>{console.error('配置未完成。'+error.message);process.exitCode=1;});
