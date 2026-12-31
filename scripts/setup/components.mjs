import {copyFileSync,existsSync,readFileSync} from 'node:fs';
import {asrFiles,qwenAsr,qwenAsrFiles} from '../../src/calls/local-asr.mjs';
import {join} from 'node:path';
import {ffmpegSha256,projectRoot,tunnelSha256} from '../../src/paths.mjs';
import {download,ensureDir,matches,run,save,unpack} from './files.mjs';
import {installDeps,localPackage} from './npm.mjs';
import {sourceMode} from './sources.mjs';
import {linkBreeze} from './breeze.mjs';
import {linkRvc} from './rvc.mjs';
import {installTts} from './tts.mjs';

export const components={
  memory:'向量记忆 · BGE，使用 CPU',
  preview:'电脑面板动态预览 · WebView2 组件',
  phone:'手机通话 · Cloudflare 隧道程序',
  ffmpeg:'FFmpeg · 处理动图、视频和音频',
  ja:'日语语音 · Irodori v5 Small，内置「银龙」，约 5.2 GB 权重',
  rvc:'连接已有 RVC 目录',
  silver:'银龙形象 · 约 19 MB，仅限个人非商业使用',
  cubism:'标准 Live2D · 指定官方 Cubism Web 5 R6 压缩包',
  asr:'本地识别 · 文字模型通话，SenseVoice 约 240 MB，另需中文或日语配音',
  whale:'大肥鱼形象 · 蓝鲸女仆，约 16 MB，非商业使用（CC BY-NC-SA 4.0）',
  'breeze-int4':'中文配音 · Breeze TTS 2 INT4（大肥鱼默认），约 4.23 GB，显存 8 GB 及以下推荐 INT4',
  breeze:'中文配音 · Breeze TTS 2 原版（BF16），约 7.7 GB',
  'qwen-asr':'Qwen3-ASR 0.6B INT8 · 本地语音识别（非必需，约 987 MB），准确率可能比 SenseVoice 更高'
};
const esbuildHash='c7bee37877d0aa6a046e52783fa0a2cf1a9ce5579d68bb3083bda99d4bff18ef';
const esbuildPackage='sha512-5ebpxr3nWMzrL/rnUI755Jkuee0bHL/Gq0WTF9lvcpv73wAp5eu8MfBUgWK9bhWvZjj7yX8etf/8tI8Ney695g==';

async function compiler(local,npm){
  const dir=join(local,'avatar-build');
  ensureDir(dir);
  const file=join(dir,'node_modules','@esbuild','win32-x64','esbuild.exe');
  if(!existsSync(file)){
    const target=sourceMode()==='offline'?localPackage(esbuildPackage):'@esbuild/win32-x64@0.28.2';
    await npm.exec(['install','--no-save','--no-package-lock','--prefix',dir,target],dir);
  }
  if(!await matches(file,esbuildHash))throw Error('esbuild 版本或文件校验不符，未运行。请检查 local/avatar-build');
  return file;
}

export async function portableFfmpeg(local,path=process.env.PATH??''){
  if(path.split(';').some(folder=>folder&&existsSync(join(folder,'ffmpeg.exe'))))return '使用 PATH 内的 FFmpeg';
  const bin=join(local,'bin'),exe=join(bin,'ffmpeg.exe');
  if(await matches(exe,ffmpegSha256))return '已校验便携版';
  if(existsSync(exe))throw Error('local/bin/ffmpeg.exe 与安装清单不符，未覆盖');
  const name='ffmpeg-9.1-essentials_build';
  const zip=await download({file:join(local,'downloads',name+'.zip'),
    url:'https://github.com/GyanD/codexffmpeg/releases/download/9.1/'+name+'.zip',
    hash:'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',size:119467219});
  const files=new Map([[name+'/bin/ffmpeg.exe',exe],[name+'/LICENSE',join(bin,'ffmpeg-LICENSE.txt')]]);
  await unpack(zip,entry=>files.get(entry));
  if(!await matches(exe,ffmpegSha256))throw Error('FFmpeg 校验失败');
  return '便携版已就绪';
}

export async function installAsrFiles(root,from,files){
  for(const [file,meta] of Object.entries(files)){
    // Accept both a DragonBot asr/ tree and the original Qwen model directory.
    let source=from&&join(from,file);
    if(source&&!existsSync(source)&&file.startsWith(qwenAsr+'/'))
      source=join(from,file.slice(qwenAsr.length+1));
    const copy=source&&existsSync(source)?(_url,tmp)=>copyFileSync(source,tmp):undefined;
    await download({...meta,file:join(root,file)},copy);
  }
}

export async function installComponent(name,values,{local,npm,repair}){
  function script(file,...args){
    run(process.execPath,[join(projectRoot,'scripts',file+'.mjs'),...args],
      {env:{...process.env,ASTRA_QQ_LOCAL:local},label:components[name],
        failurePrefix:name==='memory'?'向量检索未就绪。':undefined});
  }
  switch(name){
    case 'asr':case 'qwen-asr': {
      const root=join(local,'asr');
      ensureDir(root);
      const lock=readFileSync(new URL('./asr-lock.json',import.meta.url));
      save(join(root,'package-lock.json'),lock,{replace:true});
      save(join(root,'package.json'),JSON.stringify(JSON.parse(lock).packages[''],null,2),{replace:true});
      await installDeps(root,npm,local,repair);
      await installAsrFiles(root,values[0],name==='asr'?asrFiles:qwenAsrFiles);
      if(name==='qwen-asr')return '已就绪，可在通话中心的通话设置中选择 Qwen3-ASR';
      return '本地识别已就绪，通话请选中文或日语配音';
    }
    case 'memory':
      console.log('  1/3  安装向量引擎 · npm 依赖（含 ONNX 运行库）');
      try{await installDeps(join(projectRoot,'src','memory','engine'),npm,local,repair);}
      catch(error){throw Error('向量引擎 · '+error.message);}
      script('setup-memory',...(values.length?['--from',values[0]]:[]));
      break;
    case 'preview': {
      const file=values[0]??await download({
        file:join(local,'downloads','microsoft.web.webview2.1.0.4443.33.nupkg'),
        url:'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4443.33/microsoft.web.webview2.1.0.4443.33.nupkg',
        hash:'a570cb0767db31c525040c4f889aa32cedbd71ff92d5fc2e0e98b85f9530d44b',size:9863386});
      script('setup-preview','--package',file);
      break;
    }
    case 'phone':
      await download({file:join(local,'bin','cloudflared.exe'),hash:tunnelSha256,size:56006800,
        url:'https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/cloudflared-windows-amd64.exe'});
      return '已安装，未开启隧道';
    case 'ffmpeg':return portableFfmpeg(local);
    case 'ja':return installTts(local,name);
    case 'breeze':case 'breeze-int4':return values.length?linkBreeze(local,values[0],name):installTts(local,name);
    case 'rvc': {
      const {models,indices}=linkRvc(local,values[0]);
      return models.length+' 个模型、'+indices.length+' 个索引。可在通话设置里切换';
    }
    case 'silver':script('install-avatar',...(values.length?values:['--silver']),await compiler(local,npm),local);break;
    case 'whale':script('install-avatar','--whale',await compiler(local,npm),local);break;
    case 'cubism':script('install-cubism',values[0],await compiler(local,npm),local);break;
    default:throw Error('没有这个安装选项');
  }
  return '已就绪';
}
