// Only public, pinned installation artifacts go through this router.
// It never changes package manager preferences or runtime API endpoints.
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {asrFiles,qwenAsrFiles} from '../../src/calls/local-asr.mjs';
import {projectRoot} from '../../src/paths.mjs';

export const depot=join(projectRoot,'offline');
export const sourceNames=Object.freeze({auto:'自动选源',cn:'国内镜像优先',official:'仅官方源',offline:'仅离线文件'});
export function sourceMode(value=process.env.DRAGONBOT_SOURCE){
  const mode=value?.trim().toLowerCase()||(existsSync(join(depot,'bundle.json'))?'offline':'cn');
  if(!Object.hasOwn(sourceNames,mode))throw Error('下载源请选择 auto、cn、official 或 offline');
  return mode;
}
// A bundle marker selects offline mode even if unreadable. Never use
// its contents to choose file paths, digests or remote destinations.
export function bundleType(root=depot){
  try{
    const {type}=JSON.parse(readFileSync(join(root,'bundle.json'),'utf8'));
    if(type==='base'||type==='full')return type;
  }catch{}
  return '';
}
export const offlineHint='离线文件缺失或损坏，请检查本机文件，或在安装菜单输入 M 切换下载源。';

const github=url=>['https://gh-proxy.com/'+url,'https://gh-proxy.org/'+url];
// ModelScope has its own namespaces and commit IDs. Pair only the files in
// the installer manifests, keeping the original digests and local cache keys.
const hf='https://huggingface.co/',ms='https://modelscope.cn/models/';
const mirrors=new Map();
function pin(origin,repo,revision,paths){
  const base=ms+repo+'/resolve/'+revision+'/';
  for(const path of paths)mirrors.set(origin+path,{url:base+path,family:origin});
}
export const bgeOrigin=hf+'Xenova/bge-small-zh-v1.5/resolve/75c43b069aac4d136ba6bc1122f995fedcfd2781/';
pin(bgeOrigin,'Xenova/bge-small-zh-v1.5','08d7186b7de51be7c12444137221ad96825593d6',
  ['tokenizer.json','tokenizer_config.json','onnx/model_quantized.onnx']);

function pinAsr(files,repo,revision){
  const urls=Object.values(files).map(f=>f.url).filter(url=>url.startsWith(hf));
  const origin=urls[0].match(/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[a-f0-9]{40}\//)?.[0];
  if(!origin||!urls.every(url=>url.startsWith(origin)))throw Error('语音识别模型清单无效');
  pin(origin,repo,revision,urls.map(url=>url.slice(origin.length)));
}
pinAsr(asrFiles,'WEAAEW/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17','59ee0bceb05d61d4148341323e509db2899bd9a2');
pinAsr(qwenAsrFiles,'jkman2023/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25','fb4dfc8713d81f913e21042e4d66e5b5cc27dc8a');

export const ttsModels=JSON.parse(readFileSync(new URL('models.json',import.meta.url),'utf8'));
for(const {repo,revision,files,modelscope} of ttsModels){
  if(modelscope)pin(hf+repo+'/resolve/'+revision+'/',modelscope.repo,modelscope.revision,files.map(f=>f.file));
}
// The INT4 checkpoint has a different publisher. Only identical, pinned
// tokenizer and config files can be fetched from the BF16 mirror.
const original=ttsModels.find(m=>m.repo==='BreezeBlue/Breeze-TTS-2');
const int4=ttsModels.find(m=>m.repo==='alimpfard/breeze-tts-2-int4');
if(original?.modelscope&&int4&&!int4.modelscope){
  const same=int4.files.filter(f=>original.files.some(v=>v.file===f.file&&v.sha256===f.sha256&&v.bytes===f.bytes));
  pin(hf+int4.repo+'/resolve/'+int4.revision+'/',original.modelscope.repo,original.modelscope.revision,same.map(f=>f.file));
}
const familyOf=url=>mirrors.get(url)?.family??new URL(url).host;
const routes=[
  [hf,(p,url)=>[mirrors.get(url)?.url,'https://hf-mirror.com/'+p].filter(Boolean)],
  ['https://raw.githubusercontent.com/',p=>{
    const js=p.replace(/^([^/]+\/[^/]+)\/([0-9a-f]{40})\//,'$1@$2/');
    return ['https://cdn.jsdmirror.com/gh/'+js,'https://cdn.jsdelivr.net/gh/'+js,'https://gcore.jsdelivr.net/gh/'+js];
  }],
  ['https://github.com/',(p,url)=>p.includes('/releases/download/')?github(url):[]],
  ['https://codeload.github.com/',p=>github('https://github.com/'+p.replace('/zip/','/archive/')+'.zip')],
  ['https://releases.astral.sh/github/python-build-standalone/releases/download/',p=>
    [...github('https://github.com/astral-sh/python-build-standalone/releases/download/'+p),
      'https://github.com/astral-sh/python-build-standalone/releases/download/'+p]],
  ['https://api.nuget.org/v3-flatcontainer/',p=>['https://mirrors.huaweicloud.com/artifactory/api/nuget/v3/nuget-remote/'+p,
    'https://globalcdn.nuget.org/packages/'+p.split('/').at(-1)]],
  ['https://files.pythonhosted.org/packages/',p=>['https://mirrors.aliyun.com/pypi/packages/'+p,
    'https://mirrors.tuna.tsinghua.edu.cn/pypi/web/packages/'+p]],
  ['https://download-r2.pytorch.org/whl/',p=>['https://mirrors.aliyun.com/pytorch-wheels/'+p,
    'https://mirrors.nju.edu.cn/pytorch/whl/'+p,'https://download.pytorch.org/whl/'+p]]
];

export function candidates(url,mode=sourceMode()){
  if(mode==='offline')return [];
  if(mode==='official'||/[?#]/.test(url))return [url];
  const rule=routes.find(([prefix])=>url.startsWith(prefix));
  const extra=rule?rule[1](url.slice(rule[0].length),url):[];
  return mode==='cn'?[...extra,url]:[url,...extra];
}

// Probe an actual locked path once per family, with no auth or cookies.
// HEAD is a hint only. A 405, an HTML interstitial or a bad body must
// never prevent trying the other sources or bypass the digest check.
const preferred=new Map();
export async function downloadOrder(url,mode=sourceMode(),probe=fetch){
  const options=candidates(url,mode);
  if(options.length<2||mode!=='auto')return options;
  const family=familyOf(url);
  if(!preferred.has(family)){
    const abort=new AbortController(),signal=AbortSignal.any([abort.signal,AbortSignal.timeout(4000)]);
    preferred.set(family,Promise.any(options.map(async candidate=>{
      const r=await probe(candidate,{method:'HEAD',signal,redirect:'follow',credentials:'omit'});
      if(!r.ok||r.url?.startsWith('http:')||/text\/html/i.test(r.headers?.get('content-type')??''))throw Error('不可用');
      return new URL(candidate).host;
    })).catch(()=>'').finally(()=>abort.abort()));
  }
  const first=await preferred.get(family);
  // HF Mirror can redirect to the same CDN as the original URL. Try an
  // independent host next if that redirect stalls or the probe timed out.
  if(mirrors.has(url)&&(!first||first==='hf-mirror.com'))options.push(options.shift());
  const i=options.findIndex(u=>new URL(u).host===first);
  if(i>0)options.unshift(options.splice(i,1)[0]);
  return options;
}
export function preferWorking(url,chosen){
  if(sourceMode()==='auto')preferred.set(familyOf(url),Promise.resolve(new URL(chosen).host));
}

export function registries(kind,mode=sourceMode()){
  if(mode==='offline')return [];
  const alt=kind==='npm'?['https://registry.npmmirror.com/','https://mirrors.huaweicloud.com/repository/npm/']:
    ['https://mirrors.aliyun.com/pypi/simple/','https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple/'];
  const official=kind==='npm'?'https://registry.npmjs.org/':'https://pypi.org/simple/';
  if(mode==='official')return [official];
  // Respect an existing npm registry on the first automatic attempt.
  return mode==='cn'?[...alt,official]:[kind==='npm'?'':official,...alt];
}
