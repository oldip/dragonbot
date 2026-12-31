import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {join,dirname,resolve,relative} from 'node:path';
import {tmpdir} from 'node:os';
import {applyOptions,menu,menuChoice,parseArgs} from '../../scripts/setup.mjs';
import {installAsrFiles,installComponent} from '../../scripts/setup/components.mjs';
import {contained,download,save,sha256} from '../../scripts/setup/files.mjs';
import {installDeps} from '../../scripts/setup/npm.mjs';
import {linkRvc} from '../../scripts/setup/rvc.mjs';
import {chineseVoiceStatus,installTts,modelFiles} from '../../scripts/setup/tts.mjs';
import {readVoicePaths,referenceFor} from '../../src/calls/voice-paths.mjs';
import {rvcCatalog,rvcSelection} from '../../src/calls/rvc-settings.mjs';
import {asrFiles,qwenAsrFiles} from '../../src/calls/local-asr.mjs';

function scratch(t){
  const root=mkdtempSync(join(tmpdir(),'dragonbot 安装 [test] '));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}
const put=(file,bytes='data')=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,bytes);};
const answers=(...lines)=>menu(async()=>lines.shift()??null);

test('直接回车和 --default 无需路径，自动安装两位形象及 SenseVoice，跳过 TTS 和 Qwen',async()=>{
  const keys=['memory','preview','phone','ffmpeg','silver','asr','whale'];
  for(const plan of [await answers(''),await answers('D'),parseArgs(['--default'])]){
    assert.deepEqual([...plan.selected],keys.map(key=>[key,[]]));
  }
  const calls=[];
  await applyOptions((await answers('')).selected,{},async key=>calls.push(key));
  assert.deepEqual(calls,keys);
  assert.deepEqual([...(await answers('D 1 2 3 4','')).selected.keys()],[...keys,'qwen-asr']);
  assert.deepEqual([...(await answers('d 3 2 4','Y')).selected.keys()],[...keys,'ja','breeze','qwen-asr']);
  assert.deepEqual([...parseArgs(['--breeze','--default','--qwen-asr']).selected.keys()],[...keys,'breeze','qwen-asr']);
  const custom=parseArgs(['--default','--memory-from','BGE','--silver','角色','Studio','--asr-from','识别']);
  assert.deepEqual(custom.selected.get('memory'),[resolve('BGE')]);
  assert.deepEqual(custom.selected.get('silver'),[resolve('角色'),resolve('Studio')]);
  assert.deepEqual(custom.selected.get('asr'),[resolve('识别')]);
  assert.deepEqual([...custom.selected.keys()],keys);
});
test('基础安装、检查与退出均不选组件，单选或多选仍可按需补装',async()=>{
  assert.equal(menuChoice('0').selected.size,0);
  assert.equal(parseArgs(['--basic']).selected.size,0);
  assert.deepEqual(await answers('C'),{check:true});
  assert.deepEqual(await answers('q'),{cancel:true});
  assert.deepEqual(await answers(),{cancel:true});
  assert.deepEqual([...menuChoice('5，6 7、8 8').selected.keys()],['memory','preview','phone','ffmpeg']);
  assert.deepEqual([...menuChoice('10').selected.keys()],['asr']);
  assert.deepEqual([...parseArgs(['--asr']).selected.keys()],['asr']);
  assert.deepEqual([...menuChoice('11').selected.keys()],['whale']);
  assert.deepEqual([...parseArgs(['--whale','--asr','--ja']).selected.keys()],['whale','asr','ja']);
  assert.deepEqual([...menuChoice('1').selected.keys()],['breeze-int4']);
  assert.deepEqual([...menuChoice('2').selected.keys()],['breeze']);
  assert.deepEqual([...menuChoice('10 11 2').selected.keys()],['asr','whale','breeze']);
  assert.deepEqual([...menuChoice('4').selected.keys()],['qwen-asr']);
  assert.deepEqual([...menuChoice('10 4').selected.keys()],['asr','qwen-asr']);
  for(const n of ['12','13','14'])assert.throws(()=>menuChoice(n));
  assert.deepEqual([...parseArgs(['--breeze','--silver']).selected],[['breeze',[]],['silver',[]]]);
  assert.deepEqual([...(await answers('9 2','y')).selected],[['silver',[]],['breeze',[]]]);
  assert.deepEqual([...(await answers('B S','安装目录','角色','Studio')).selected],[
    ['breeze',[resolve('安装目录')]],['silver',[resolve('角色'),resolve('Studio')]]]);
  assert.throws(()=>menuChoice('2 b'));
  assert.throws(()=>menuChoice('9 S'));
  assert.deepEqual(parseArgs(['--breeze','安装目录']).selected.get('breeze'),[resolve('安装目录')]);
  assert.throws(()=>menuChoice('1 I'));
  assert.deepEqual([...parseArgs(['--breeze-int4']).selected],[['breeze-int4',[]]]);
  const int4=[['breeze-int4',[resolve('量化目录')]]];
  assert.deepEqual([...parseArgs(['--breeze-int4','量化目录']).selected],int4);
  assert.deepEqual([...(await answers('I','量化目录')).selected],int4);
});
test('菜单 1–4 与 1234 选择相同的四个模型，5–11 对应默认组件',async()=>{
  const models=['breeze-int4','breeze','ja','qwen-asr'];
  const standard=[...menuChoice('').selected.keys()];
  assert.deepEqual([...menuChoice('5 6 7 8 9 10 11').selected.keys()],standard);
  assert.deepEqual([...(await answers('1 2 3 4','Y')).selected.keys()],models);
  assert.deepEqual([...(await answers('1234','Y')).selected.keys()],models);
  assert.deepEqual([...(await answers('1234','')).selected.keys()],['qwen-asr']);
  assert.deepEqual([...(await answers('D 1234','Y')).selected.keys()],[...standard,...models]);
});
test('旧版参数提示迁移，菜单和命令行都不会误装其他引擎',async t=>{
  for(const args of [['--zh'],['--default','--zh','--ja'],['--source','offline','--zh']])
    assert.throws(()=>parseArgs(args),/--zh 已停用.*--breeze.*--ja/);
  assert.throws(()=>menuChoice('D 123'),/编号已调整/);
  const lines=[];
  t.mock.method(console,'log',(...args)=>lines.push(args.join(' ')));
  const plan=await answers('D 1234','Y');
  assert.equal(plan.selected.has('zh'),false);
  const int4Line=lines.findIndex(s=>/1 +中文配音.*INT4.*8 GB 及以下推荐 INT4/.test(s));
  assert.ok(int4Line>=0&&lines.findIndex(s=>/2 +中文配音.*原版/.test(s))>int4Line);
  assert.doesNotMatch(lines.join('\n'),/VoxCPM/i);
});
test('本地识别可选单个引擎或共用旧目录，单独指定 --asr-from 仍安装 SenseVoice',()=>{
  const dir=resolve('识别 模型'),plans=(...args)=>[...parseArgs(args).selected];
  assert.deepEqual(plans('--asr-from',dir),[['asr',[dir]]]);
  assert.deepEqual(plans('--qwen-asr'),[['qwen-asr',[]]]);
  assert.deepEqual(plans('--qwen-asr-from',dir),[['qwen-asr',[dir]]]);
  for(const args of [['--asr-from',dir,'--qwen-asr'],['--qwen-asr','--asr-from',dir]])
    assert.deepEqual(plans(...args),[['qwen-asr',[dir]]]);
  assert.deepEqual(plans('--asr','--qwen-asr','--asr-from',dir),[['asr',[dir]],['qwen-asr',[dir]]]);
  assert.deepEqual(plans('--asr-from',dir,'--qwen-asr-from','模型'),[['qwen-asr',[resolve('模型')]],['asr',[dir]]]);
  assert.throws(()=>plans('--qwen-asr-from'));
  assert.throws(()=>plans('--asr-from',dir,'--asr-from',dir));
  assert.throws(()=>plans('--qwen-asr','--qwen-asr-from',dir));
});
test('Qwen3-ASR 只共用检测器，接受模型原目录和已安装目录，校验失败不写入目标',async t=>{
  const work=scratch(t),prefix='qwen3-asr-0.6b-int8/';
  const detector='silero_vad.onnx';
  assert.deepEqual(qwenAsrFiles[detector],asrFiles[detector]);
  const assets=Object.keys(qwenAsrFiles).filter(key=>key!==detector);
  assert.equal(assets.length,6);
  for(const file of assets){
    assert.ok(file.startsWith(prefix)&&!asrFiles[file]);
    const meta=qwenAsrFiles[file];
    assert.match(meta.url,/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[a-f0-9]{40}\//);
    assert.match(meta.hash,/^[a-f0-9]{64}$/);
    assert.ok(meta.size>0);
  }
  const from=join(work,'模型'),root=join(work,'首装'),next=join(work,'迁移');
  const files={};
  for(const file of Object.keys(qwenAsrFiles)){
    files[file]={url:'https://example.invalid/'+file,size:file.length,hash:sha256(file)};
    put(join(from,file.replace(prefix,'')),file);
  }
  put(join(root,'model.int8.onnx'),'原模型');
  await installAsrFiles(root,from,files);
  assert.equal(readFileSync(join(root,'model.int8.onnx'),'utf8'),'原模型');
  await installAsrFiles(next,root,files);
  for(const file of Object.keys(files))assert.equal(readFileSync(join(next,file),'utf8'),file);
  assert.equal(existsSync(join(next,'model.int8.onnx')),false);
  const bad=join(work,'校验失败'),name=assets[0];
  put(join(from,name.replace(prefix,'')),'broken');
  await assert.rejects(installAsrFiles(bad,from,{[name]:files[name]}),/校验失败/);
  assert.equal(existsSync(join(bad,name)),false);
});
test('安装本地语音必须明确确认，拒绝只跳过语音，取消拖入路径只跳过该项',async()=>{
  assert.deepEqual([...(await answers('5 1 2 3 R','','')).selected.keys()],['memory']);
  assert.deepEqual([...(await answers('2 3','y')).selected.keys()],['breeze','ja']);
  assert.deepEqual([...(await answers('1','yes')).selected.keys()],['breeze-int4']);
  assert.deepEqual(await answers('2'),{cancel:true});
  const plan=await answers('S L R','角色','','"SDK 包.zip"','"已有 RVC"');
  assert.deepEqual([...plan.selected],[['cubism',[resolve('SDK 包.zip')]],['rvc',[resolve('已有 RVC')]]]);
});
test('命令行拒绝不完整或未知选项，不把路径当命令',()=>{
  const plan=parseArgs(['--memory-from','bge','--preview-from','a.nupkg','--rvc','RVC & 目录','--ja','--repair']);
  assert.equal(plan.repair,true);
  assert.deepEqual([...plan.selected],[['memory',[resolve('bge')]],['preview',[resolve('a.nupkg')]],['rvc',[resolve('RVC & 目录')]],['ja',[]]]);
  assert.deepEqual(parseArgs(['--check']),{check:true});
  for(const args of [['--check','--zh'],['--basic','--ja'],['--rvc'],['--silver','a'],['--rvc','--ja'],['--all'],['--ja','--ja'],['--default','--default']])
    assert.throws(()=>parseArgs(args));
});
test('一项安装失败不会吞掉错误或阻止后一项',async()=>{
  const results=await applyOptions(menuChoice('5 6').selected,{},async key=>{
    if(key==='memory')throw Error('网络中断');
    return '预览可用';
  });
  assert.deepEqual(results.map(r=>[r.key,r.ok,r.detail]),[['memory',false,'网络中断'],['preview',true,'预览可用']]);
});
test('下载中断只留临时文件，重试续传，成功后校验复用',async t=>{
  const file=join(scratch(t),'cache','weights.bin');
  const item={url:'https://example.invalid/x',file,hash:sha256('abcdef'),size:6};
  await assert.rejects(download(item,(_,part)=>{put(part,'abc');throw Error('中断');}),/中断/);
  assert.equal(existsSync(file),false);
  await download(item,(_,part)=>{
    assert.equal(readFileSync(part,'utf8'),'abc');
    writeFileSync(part,'def',{flag:'a'});
  });
  assert.equal(existsSync(file+'.part'),false);
  await download(item,()=>assert.fail('不应重复下载'));
  assert.equal(readFileSync(file,'utf8'),'abcdef');
});
test('错误散列、非 HTTPS、目录越界和已存在的不同文件均不能被安装',async t=>{
  const root=scratch(t),file=join(root,'tool.exe');
  const item={file,url:'https://example.invalid/x',hash:sha256('right')};
  await assert.rejects(download({...item,url:'http://example.invalid/x'},()=>assert.fail()),/清单/);
  await assert.rejects(download(item,(_,part)=>put(part,'wrong')),/校验/);
  assert.deepEqual(readdirSync(root),[]);
  put(file,'custom');
  await assert.rejects(download(item,()=>assert.fail()),/未覆盖/);
  assert.equal(readFileSync(file,'utf8'),'custom');
  for(const name of ['../a','foo/../a','dir\\foo','c:/x','a:b','/absolute'])assert.throws(()=>contained(root,name));
});
test('不会写入多重硬链接，也不会把合法空的 Python 包文件判为损坏',async t=>{
  const root=scratch(t),init=join(root,'__init__.py'),other=join(root,'private.dat');
  assert.equal(save(init,''),true);
  assert.equal(save(init,''),false);
  put(other,'private');
  linkSync(other,join(root,'model.part'));
  await assert.rejects(download({file:join(root,'model'),url:'https://example.invalid/y',hash:sha256('new')},()=>assert.fail()),/临时下载路径/);
  assert.equal(readFileSync(other,'utf8'),'private');
});
test('npm 失败时保留原依赖，清理临时目录',async t=>{
  const root=scratch(t),local=join(root,'local'),original=join(root,'node_modules','existing.js');
  put(original,'still working');
  put(join(root,'package.json'),'{}');
  put(join(root,'package-lock.json'),'{"packages":{}}');
  await assert.rejects(installDeps(root,{async exec(args,cwd){
    assert.notEqual(cwd,root);
    assert.equal(args[0],'ci');
    throw Error('npm unavailable');
  }},local,true),/unavailable/);
  assert.equal(readFileSync(original,'utf8'),'still working');
  assert.deepEqual(readdirSync(join(local,'setup')),[]);
});

function fakeRvc(root){
  const home=join(root,'RVC with 中文');
  for(const key of ['runtime/python.exe','infer/rtrvc.py','infer/hubert.py','infer/rmvpe.py','tools/cuda_graph.py',
    'assets/hubert_base/config.json','assets/hubert_base/pytorch_model.bin','assets/rmvpe/rmvpe.pt',
    'assets/weights/Voice A.pth','assets/indices/Voice A.index'])put(join(home,key));
  return home;
}
test('RVC 只连接已有目录，保留声线与自定义字段，默认不套用上一套索引强度',t=>{
  const root=scratch(t),home=fakeRvc(root),local=join(root,'local');
  const config=join(local,'config.json');
  const old=JSON.stringify({ttsHome:'custom',rvcIndex:'old.index',rvcIndexRate:48,
    referenceVoices:[{id:'test',language:'zh',name:'原有',sha256:'a'.repeat(64)}],extra:{keep:true}});
  put(config,old);
  const files=readdirSync(home,{recursive:true});
  linkRvc(local,home);
  const after=readVoicePaths(local),selection=rvcSelection(null,rvcCatalog(after));
  assert.equal(after.rvcHome,home);
  assert.equal(after.ttsHome,join(local,'custom'));
  assert.equal(after.referenceVoices[0].name,'原有');
  assert.equal(selection.weights,'Voice A.pth');
  assert.equal(selection.rate,0);
  const change=JSON.parse(readFileSync(config));
  assert.equal(change.extra.keep,true);
  const original=join(local,'backups',readdirSync(join(local,'backups'))[0]);
  assert.equal(readFileSync(original,'utf8'),old);
  const tuned=JSON.stringify({...change,rvcIndex:'Voice A.index',rvcIndexRate:48});
  put(config,tuned);
  linkRvc(local,home);
  assert.equal(readFileSync(config,'utf8'),tuned);
  assert.equal(readdirSync(join(local,'backups')).length,1);
  assert.deepEqual(readdirSync(home,{recursive:true}),files);
});
test('RVC 目录不全、无模型、已有配置损坏时不改动配置',t=>{
  const root=scratch(t),home=fakeRvc(root),local=join(root,'local'),config=join(local,'config.json');
  put(config,'{');
  assert.throws(()=>linkRvc(local,home),/格式无效/);
  assert.equal(readFileSync(config,'utf8'),'{');
  put(config,'{}');
  assert.throws(()=>linkRvc(local,root),/runtime/);
  writeFileSync(join(home,'assets','weights','Voice A.pth'),'');
  assert.throws(()=>linkRvc(local,home),/pth/);
  assert.equal(readFileSync(config,'utf8'),'{}');
  assert.deepEqual(readdirSync(local),['config.json']);
});
test('中日语模型互不串用，锁文件没有本机路径，所有文件都有固定来源和摘要',t=>{
  const root=scratch(t);
  for(const lang of ['zh','ja','breeze','breeze-int4']){
    const list=modelFiles(root,lang);
    assert.equal(list.length,{zh:7,ja:13,breeze:14,'breeze-int4':13}[lang]);
    assert.equal(new Set(list.map(f=>f.file)).size,list.length);
    assert.equal(new Set(list.filter(f=>f.ref).map(f=>f.ref)).size,lang==='ja'?3:0);
    if(lang==='breeze-int4'){
      assert.ok(list.every(f=>f.url.includes('/alimpfard/breeze-tts-2-int4/resolve/')));
      assert.ok(list.some(f=>f.file===join(root,'BreezeTTS-2-INT4','models','breeze-tts-2-int4','quantized.safetensors')));
      assert.equal(list.reduce((sum,f)=>sum+f.size,0),4233593874);
    }
    if(lang==='breeze'){
      assert.ok(list.some(f=>f.file===join(root,'BreezeTTS-2','models','Breeze-TTS-2','audio_tokenizer','model.safetensors')));
      assert.equal(list.reduce((sum,f)=>sum+f.size,0),7683546524);
    }
    for(const record of list){
      assert.match(record.url,/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[a-f0-9]{40}\//);
      assert.match(record.hash,/^[a-f0-9]{64}$/);
      assert(record.size>0);
      assert.equal(record.url.includes('BreezeBlue/Breeze-TTS-2'),lang==='breeze');
      assert(relative(root,record.file).startsWith({zh:'models',ja:'cache',breeze:'BreezeTTS-2','breeze-int4':'BreezeTTS-2-INT4'}[lang]));
    }
    const lock=readFileSync(new URL('../../scripts/setup/requirements-'+(lang==='breeze-int4'?'breeze':lang)+'.txt',import.meta.url),'utf8').trim().split(/\r?\n/);
    for(const pin of lock)assert.match(pin,/^[\w.-]+(?:==[\w.+-]+| @ https:\/\/download-r2\.pytorch\.org\/whl\/cu130\/[^ ]+) --hash=sha256:[a-f0-9]{64}$/);
    assert(lock.some(l=>l.startsWith('torch @ '))&&lock.some(l=>l.startsWith('transformers==')));
  }
});
test('中文安装检查识别内置大肥鱼，同名 ID 的用户声线优先且保持原样',t=>{
  const local=scratch(t),home=join(local,'tts'),config=join(local,'config.json');
  for(const name of ['VoxCPM/.venv/Scripts/python.exe','VoxCPM/src/voxcpm/__init__.py','models/VoxCPM2/config.json',
    'models/VoxCPM2/model.safetensors','models/VoxCPM2/audiovae.pth'])
    put(join(home,name));
  assert.match(chineseVoiceStatus(readVoicePaths(local)),/大肥鱼.*中文/);
  assert.equal(referenceFor('whale',readVoicePaths(local)).ttsModels.zh,'voxcpm');
  assert.equal(existsSync(config),false);
  const customized=JSON.stringify({referenceVoices:[{id:'whale',name:'用户声线',language:'ja',sha256:'a'.repeat(64)}]});
  put(config,customized);
  assert.match(chineseVoiceStatus(readVoicePaths(local)),/保留自定义/);
  assert.equal(readFileSync(config,'utf8'),customized);
});
test('只连已有 Breeze 时可以直接选择大肥鱼，配置中不写入参考音和逐字稿',async t=>{
  const local=scratch(t),home=join(local,'外部 Breeze');
  for(const name of ['.venv/Scripts/python.exe','engine/breeze_infer/runtime.py',
    'engine/breeze_infer/templates.py','engine/models/fast_streaming.py'])put(join(home,name));
  for(const name of ['config.json','tokenizer.json','model.safetensors.index.json',
    'model-00001-of-00002.safetensors','model-00002-of-00002.safetensors','audio_tokenizer/config.json',
    'audio_tokenizer/model.safetensors'])put(join(home,'models','Breeze-TTS-2',name));
  assert.match(await installComponent('breeze',[home],{local}),/已连接.*大肥鱼/);
  const voice=referenceFor('whale',readVoicePaths(local));
  assert.ok(voice.bundled&&voice.refText);
  assert.equal(voice.language,'zh');
  assert.equal(voice.ttsModels.zh,'breeze');
  assert.match(await installComponent('breeze',[],{local}),/复用现有.*大肥鱼/);
  assert.equal(existsSync(join(local,'tts')),false);
  assert.deepEqual(JSON.parse(readFileSync(join(local,'config.json'))),{breezeHome:home});
});
test('自动安装 Breeze 遇到不完整的指定目录或手动环境，不改配置也不创建第二份',async t=>{
  const local=scratch(t),config=join(local,'config.json');
  put(config,JSON.stringify({breezeHome:'旧环境'}));
  await assert.rejects(installTts(local,'breeze'),/不完整/);
  assert.deepEqual(readdirSync(local),['config.json']);
  assert.deepEqual(JSON.parse(readFileSync(config)),{breezeHome:'旧环境'});
  put(config,'{}');
  const project=join(local,'tts','BreezeTTS-2');
  put(join(project,'custom.txt'));
  await assert.rejects(installTts(local,'breeze'),/已保留/);
  assert.deepEqual(readdirSync(project),['custom.txt']);
});
test('已安装的自定义 TTS 不被接管，不执行自定义 Python',async t=>{
  const root=scratch(t),home=join(root,'outside'),local=join(root,'local');
  put(join(local,'config.json'),JSON.stringify({ttsHome:home}));
  put(join(home,'VoxCPM','.venv','Scripts','python.exe'),'existing');
  put(join(home,'VoxCPM','src','voxcpm','__init__.py'),'');
  const before=readdirSync(home,{recursive:true});
  await assert.rejects(installTts(local,'zh'),/未覆盖/);
  await assert.rejects(installTts(local,'ja'),/已保留/);
  assert.deepEqual(readdirSync(home,{recursive:true}),before);
  assert.deepEqual(readdirSync(local),['config.json']);
});
