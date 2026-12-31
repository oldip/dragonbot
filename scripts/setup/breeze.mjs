import {existsSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {hasEngine,readVoicePaths,speechRunner} from '../../src/calls/voice-paths.mjs';
import {isBreeze} from '../../src/calls/tts-models.mjs';
import {regular,save} from './files.mjs';
import {chineseVoiceStatus} from './tts.mjs';

// The user's local installation owns its venv, source and weights. Only the
// trusted install path goes in local/config.json. No downloaded code runs here.
export function linkBreeze(local,folder,model='breeze'){
  if(!isBreeze(model))throw Error('未知的 Breeze 模型');
  const int4=model==='breeze-int4';
  const key=int4?'breezeInt4Home':'breezeHome';
  if(!folder?.trim()||/^[\\/]{2}/.test(folder))throw Error('请指定本机已有的 Breeze TTS 2 目录');
  const home=resolve(folder),paths=readVoicePaths(local);
  if(paths.error)throw Error(paths.error);
  const next={...paths,[key]:home};
  if(!hasEngine(model,next)){
    if(int4)throw Error('Breeze TTS 2 INT4 文件不完整，请检查量化版 engine、models/breeze-tts-2-int4 和原版或量化版的 .venv');
    throw Error('Breeze TTS 2 文件不完整，请选择含 .venv、engine 和 models/Breeze-TTS-2 的根目录');
  }
  const shared=int4&&speechRunner(model,next).exe===speechRunner('breeze',next).exe;
  const status='已连接，'+(shared?'与原版共用 Python 环境，':'')+chineseVoiceStatus(next);
  const file=join(local,'config.json');
  if(existsSync(file)&&!regular(file))throw Error('配置路径异常，未修改');
  const old=existsSync(file)?readFileSync(file):null;
  const config=old?JSON.parse(old.toString('utf8').replace(/^\uFEFF/,'')):{};
  if(config[key]&&paths[key].toLowerCase()===home.toLowerCase())return status;
  if(old){
    save(join(local,'backups','config-before-'+model+'-'+Date.now()+'.json'),old);
    if(!readFileSync(file).equals(old))throw Error('配置刚被其他程序修改，请重试');
  }
  save(file,JSON.stringify({...config,[key]:home},null,2)+'\n',{replace:!!old});
  return status;
}
