import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {menu, parseArgs} from '../../scripts/setup.mjs';
import {download, sha256} from '../../scripts/setup/files.mjs';
import {localLock} from '../../scripts/setup/npm.mjs';
import {bgeOrigin, bundleType, candidates, downloadOrder, registries, sourceMode} from '../../scripts/setup/sources.mjs';
import {modelFiles,pythonRequirements} from '../../scripts/setup/tts.mjs';
import {asrFiles,qwenAsrFiles} from '../../src/calls/local-asr.mjs';

function temp(t){
  const dir=mkdtempSync(join(tmpdir(),'离线 安装-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  return dir;
}
function setMode(t,value){
  const old=process.env.DRAGONBOT_SOURCE;
  process.env.DRAGONBOT_SOURCE=value;
  t.after(()=>{
    if(old===undefined)delete process.env.DRAGONBOT_SOURCE;
    else process.env.DRAGONBOT_SOURCE=old;
  });
}
const origin='https://huggingface.co/org/repo/resolve/abc/model.bin';
test('向量记忆的魔搭文件固定到对应提交，其他模型和仅官方、离线模式不受影响',async()=>{
  const base='https://modelscope.cn/models/Xenova/bge-small-zh-v1.5/resolve/08d7186b7de51be7c12444137221ad96825593d6/';
  for(const path of ['tokenizer.json','tokenizer_config.json','onnx/model_quantized.onnx']){
    const url=bgeOrigin+path;
    const mirror=url.replace('huggingface.co','hf-mirror.com');
    assert.deepEqual(candidates(url,'cn'),[base+path,mirror,url]);
    assert.deepEqual(candidates(url,'official'),[url]);
    assert.deepEqual(candidates(url,'offline'),[]);
    assert.deepEqual(candidates(url+'?private=1','cn'),[url+'?private=1']);
    const list=await downloadOrder(url,'auto',async address=>new Response(null,{status:address.startsWith(base)?200:503}));
    assert.equal(list[0],base+path);
  }
  const other=bgeOrigin.replace(/resolve\/\w+\//,'resolve/main/')+'tokenizer.json';
  assert.deepEqual(candidates(other,'cn'),[other.replace('huggingface.co','hf-mirror.com'),other]);
});
test('INT4 只复用与原版同名同摘要的魔搭文件，独立量化权重保留镜像和原站',t=>{
  const root=temp(t);
  const original=modelFiles(root,'breeze');
  const int4=modelFiles(root,'breeze-int4');
  let shared=0;
  for(const item of int4){
    const from=item.url.split(/\/resolve\/[a-f0-9]{40}\//)[1];
    const same=original.find(f=>f.url.endsWith('/'+from)&&f.hash===item.hash&&f.size===item.size);
    const sources=candidates(item.url,'cn');
    if(same){
      assert.equal(sources.shift(),candidates(same.url,'cn')[0]);
      shared++;
    }
    assert.deepEqual(sources,[item.url.replace('huggingface.co','hf-mirror.com'),item.url]);
    assert.deepEqual(candidates(item.url,'official'),[item.url]);
  }
  assert.equal(shared,9);
});
test('三套配音和两套识别的每份 HF 文件都有独立的魔搭版本，只改下载站点',t=>{
  const root=temp(t);
  const tts=['ja','zh','breeze'].flatMap(lang=>modelFiles(root,lang));
  const asr=Object.values({...asrFiles,...qwenAsrFiles});
  const urls=[...tts,...asr].map(f=>f.url).filter(url=>url.startsWith('https://huggingface.co/'));
  assert.equal(new Set(urls).size,42);
  const repositories=new Map();
  for(const url of urls){
    const [origin,path]=url.split(/\/resolve\/[a-f0-9]{40}\//);
    const [scope,...fallback]=candidates(url,'cn');
    const target=scope.match(/^https:\/\/modelscope\.cn\/models\/([\w.-]+\/[\w.-]+)\/resolve\/([a-f0-9]{40})\/(.+)$/);
    assert.ok(target,url);
    assert.equal(target[3],path);
    const repo=origin.slice('https://huggingface.co/'.length);
    const expected=repo.replace('Sony/','AI-ModelScope/').replace('csukuangfj/','WEAAEW/').replace('csukuangfj2/','jkman2023/');
    assert.equal(target[1],expected);
    if(!repositories.has(repo))repositories.set(repo,target[2]);
    assert.equal(target[2],repositories.get(repo));
    assert.deepEqual(fallback,[url.replace('huggingface.co','hf-mirror.com'),url]);
    assert.deepEqual(candidates(url,'official'),[url]);
    assert.deepEqual(candidates(url,'offline'),[]);
    assert.deepEqual(candidates(url+'?signed=1','cn'),[url+'?signed=1']);
    for(const other of [url+'.other',url.replace(/\/resolve\/\w+\//,'/resolve/main/')]){
      assert.ok(!candidates(other,'cn').some(x=>x.startsWith('https://modelscope.cn/')));
    }
  }
  assert.equal(repositories.size,7);
  const [a,b]=tts.filter(f=>f.url.endsWith('/dec_m_0.ckpt'));
  assert.notEqual(a.name,b.name);
  assert.notEqual(a.file,b.file);
  assert.notEqual(a.hash,b.hash);
  assert.ok(a.file.includes(join('models--sony--silentcipher','snapshots',a.revision)));
  assert.equal(new URL(candidates(asrFiles['silero_vad.onnx'].url,'cn')[0]).host,'gh-proxy.com');
});
test('自动选源按模型分别探测，HF Mirror 卡住或所有探测超时时优先尝试独立线路',async t=>{
  const root=temp(t);
  const [sense,next]=Object.values(asrFiles);
  const outcomes=async (item,host)=>downloadOrder(item.url,'auto',async url=>new Response(null,
    {status:new URL(url).host===host?200:503}));
  assert.deepEqual((await outcomes(sense,'hf-mirror.com')).map(url=>new URL(url).host),
    ['hf-mirror.com','modelscope.cn','huggingface.co']);
  assert.equal((await downloadOrder(next.url,'auto',()=>assert.fail('同一模型不重复探测')))[0],candidates(next.url,'cn')[1]);
  const qwen=Object.values(qwenAsrFiles).find(f=>f.url.endsWith('/encoder.int8.onnx'));
  assert.equal((await outcomes(qwen,'huggingface.co'))[0],qwen.url);
  const silent=modelFiles(root,'ja').find(f=>f.url.endsWith('/dec_m_0.ckpt'));
  assert.deepEqual(await outcomes(silent,''),candidates(silent.url,'cn'));
});
test('配音模型跨站续传，校验失败后丢弃坏文件，从下一站重新下载',async t=>{
  setMode(t,'cn');
  const item=modelFiles(temp(t),'ja').find(f=>f.url.endsWith('/dec_m_0.ckpt'));
  const file=join(temp(t),'test.ckpt'),seen=[];
  await download({...item,file,hash:sha256('pinned'),size:6},async(url,part)=>{
    seen.push(url);
    if(seen.length===1){
      writeFileSync(part,'pin');
      throw Object.assign(Error('连接中断'),{exitCode:18});
    }
    if(seen.length===2){
      assert.equal(readFileSync(part,'utf8'),'pin');
      writeFileSync(part,'bad',{flag:'a'});
      return;
    }
    assert.equal(existsSync(part),false);
    writeFileSync(part,url===item.url?'pinned':'broken');
  },url=>downloadOrder(url));
  // A corrupt prefix could have come from the first host. Retry the second
  // from zero before rejecting its output and falling back to the original.
  const [scope,mirror,official]=candidates(item.url,'cn');
  assert.deepEqual(seen,[scope,mirror,mirror,official]);
  assert.equal(readFileSync(file,'utf8'),'pinned');
  assert.equal(existsSync(file+'.part'),false);
});
test('所有来源均未连接时保留文件名、站点和失败原因，不误报安装完成',async t=>{
  setMode(t,'cn');
  const file=join(temp(t),'cache'),name='model_quantized.onnx',url=bgeOrigin+'onnx/'+name;
  await assert.rejects(download({file,name,url,hash:sha256('locked'),size:6},
    async()=>{throw Error('连接失败');},async()=>candidates(url,'cn')),error=>{
    assert.match(error.message,/model_quantized\.onnx.*modelscope\.cn.*连接失败.*hf-mirror\.com.*huggingface\.co/);
    return true;
  });
  assert.equal(existsSync(file),false);
});
test('M 只选本次来源，保留默认项、123 和本地配音确认',async()=>{
  const inputs=['m','invalid','M','2','D 1234','Y'];
  const plan=await menu(async()=>inputs.shift()??null,'offline');
  assert.equal(plan.source,'cn');
  assert.equal(plan.selected.size,11);
  assert.equal(parseArgs(['--source','official','--default']).selected.size,7);
  assert.equal(parseArgs(['--default','--source','CN']).source,'cn');
  assert.deepEqual(parseArgs(['--source','offline']),{menu:true,source:'offline'});
  for(const args of [['--source'],['--source',' '],['--source','x'],['--source','cn','--source','auto']])
    assert.throws(()=>parseArgs(args),/下载源/);
  assert.equal(sourceMode(' Official '),'official');
});
test('离线标记只决定提示，不接纳包里指定的地址',t=>{
  const root=temp(t),file=join(root,'bundle.json');
  assert.equal(bundleType(root),'');
  for(const type of ['base','full','https://example.invalid/pkg']){
    writeFileSync(file,JSON.stringify({type}));
    assert.equal(bundleType(root),type.startsWith('https:')?'':type);
  }
  writeFileSync(file,'{');
  assert.equal(bundleType(root),'');
});
test('镜像只用于列出的公开文件，下载地址保留版本和路径',()=>{
  const rev='a'.repeat(40);
  const cases=[
    [origin,'https://hf-mirror.com/org/repo/resolve/abc/model.bin'],
    ['https://codeload.github.com/org/prj/zip/'+rev,'https://gh-proxy.com/https://github.com/org/prj/archive/'+rev+'.zip'],
    ['https://raw.githubusercontent.com/org/prj/'+rev+'/textures/hair.png','https://cdn.jsdmirror.com/gh/org/prj@'+rev+'/textures/hair.png'],
    ['https://api.nuget.org/v3-flatcontainer/a/2/a.2.nupkg','https://mirrors.huaweicloud.com/artifactory/api/nuget/v3/nuget-remote/a/2/a.2.nupkg'],
    ['https://download-r2.pytorch.org/whl/cu130/a%2Bb.whl','https://mirrors.aliyun.com/pytorch-wheels/cu130/a%2Bb.whl']
  ];
  for(const [url,mirror] of cases){
    const list=candidates(url,'cn');
    assert.equal(list[0],mirror);
    assert.equal(list.at(-1),url);
    assert.deepEqual(candidates(url,'official'),[url]);
    assert.deepEqual(candidates(url,'offline'),[]);
  }
  for(const url of [origin+'?signed=1',origin+'#x','https://huggingface.co.example.invalid/abc','https://github.com/user/private']){
    assert.deepEqual(candidates(url,'cn'),[url]);
  }
  assert.match(registries('npm','cn')[0],/npmmirror/);
  assert.equal(registries('pypi','cn').at(-1),'https://pypi.org/simple/');
  for(const k of ['pypi','npm'])assert.deepEqual(registries(k,'offline'),[]);
});
test('自动选源忽略 HTML，缓存同类选择。只用官方源或离线时不发探测请求',async()=>{
  const calls=[];
  const probe=async(url,opts)=>{
    calls.push([url,opts.method,opts.credentials]);
    return new Response(null,{headers:{'Content-Type':url===origin?'text/html':'application/octet-stream'}});
  };
  assert.equal((await downloadOrder(origin,'auto',probe))[0],candidates(origin,'cn')[0]);
  assert.deepEqual((await downloadOrder(origin+'/next','auto',probe)),candidates(origin+'/next','cn'));
  assert.deepEqual(await downloadOrder(origin,'official',probe),[origin]);
  assert.deepEqual(await downloadOrder(origin,'offline',probe),[]);
  assert.deepEqual(calls,candidates(origin,'auto').map(url=>[url,'HEAD','omit']));
  const unsupported='https://files.pythonhosted.org/packages/ab/test.whl';
  assert.deepEqual(await downloadOrder(unsupported,'auto',async()=>new Response(null,{status:405})),candidates(unsupported,'auto'));
});
test('损坏的镜像文件不会装入目标，自动尝试下一站并验证内容',async t=>{
  setMode(t,'cn');
  const file=join(temp(t),'model.bin'),data='pinned';
  const urls=candidates(origin,'cn'),seen=[];
  await download({file,url:origin,size:data.length,hash:sha256(data)},(url,part)=>{
    assert.equal(existsSync(file),false);
    seen.push(url);
    writeFileSync(part,url===origin?data:'broken');
  },async()=>urls);
  assert.deepEqual(seen,urls);
  assert.equal(readFileSync(file,'utf8'),data);
  assert.equal(existsSync(file+'.part'),false);
});
test('源不支持续传时从零开始，离线缺件时不探测也不联网',async t=>{
  setMode(t,'cn');
  const file=join(temp(t),'model.bin'),item={file,url:origin,size:6,hash:sha256('pinned')};
  writeFileSync(file+'.part','pin');
  let attempts=0;
  await download(item,(_url,part)=>{
    if(!attempts++)throw Object.assign(Error('curl（33）'),{exitCode:33});
    assert.equal(existsSync(part),false);
    writeFileSync(part,'pinned');
  },async()=>[origin]);
  assert.equal(attempts,2);
  process.env.DRAGONBOT_SOURCE='offline';
  const network=()=>assert.fail('不允许联网');
  await assert.rejects(download({...item,file:file+'.missing'},network,network),/离线文件/);
  assert.equal(existsSync(file+'.missing'),false);
});
test('镜像暂时不可用时，下一站继续下载已有的部分',async t=>{
  setMode(t,'cn');
  const file=join(temp(t),'33.bin'),urls=candidates(origin,'cn');
  writeFileSync(file+'.part','pin');
  await download({file,url:origin,size:6,hash:sha256('pinned')},(url,part,limit)=>{
    assert.equal(limit,6);
    assert.equal(readFileSync(part,'utf8'),'pin');
    if(url===urls[0])throw Object.assign(Error('33.bin HTTP 错误'),{exitCode:22});
    writeFileSync(part,'ned',{flag:'a'});
  },async()=>urls);
  assert.equal(readFileSync(file,'utf8'),'pinned');
});
test('离线 npm 仅替换临时锁内适用于 Windows x64 的包，按原 SHA-512 拒收损坏文件',t=>{
  const dir=temp(t),depot=join(dir,'offline'),stage=join(dir,'本地','临时');
  const hash=createHash('sha512').update('pkg').digest();
  const path=join(depot,'npm',hash.toString('hex')+'.tgz');
  mkdirSync(join(depot,'npm'),{recursive:true});
  writeFileSync(path,'pkg');
  const lock={packages:{'':{},'node_modules/win':{os:['win32'],cpu:['x64'],resolved:origin,integrity:'sha512-'+hash.toString('base64')},
    'node_modules/linux':{os:['linux'],resolved:origin}}};
  const copy=localLock(lock,stage,depot);
  const spec=copy.packages['node_modules/win'].resolved;
  assert.equal(spec,'file:'+relative(stage,path).replaceAll('\\','/'));
  assert.equal(resolve(stage,spec.slice(5)),path);
  assert.equal(copy.packages['node_modules/linux'].resolved,origin);
  assert.equal(lock.packages['node_modules/win'].resolved,origin);
  writeFileSync(path,'bad');
  assert.throws(()=>localLock(lock,stage,depot),/离线文件/);
});
test('离线 PyTorch 只读锁定文件，保留散列且不会保留直连 URL',async t=>{
  const root=temp(t),file=join(root,'torch-2+cu130.whl');
  const hash=sha256('wheel');
  const line='torch @ https://download-r2.pytorch.org/whl/cu130/torch-2%2Bcu130.whl --hash=sha256:'+hash;
  await assert.rejects(pythonRequirements(line,root,true),/离线文件/);
  writeFileSync(file,'wheel');
  const req=await pythonRequirements(line,root,true);
  assert.equal(req.main,'torch @ '+pathToFileURL(file).href+' --hash=sha256:'+hash);
  assert.match(req.build,/wheel==.*--hash=sha256:/);
  await assert.rejects(pythonRequirements(line.replace('download-r2.pytorch.org','example.invalid'),root,true),/来源/);
});
test('只对三个源码依赖缩短 wheel 构建路径，在线和离线使用相同的版本与校验值',async()=>{
  for(const [engine,names] of [['zh',['argbind']],['ja',['argbind','julius','randomname']],['breeze',[]]]){
    const file=new URL('../../scripts/setup/requirements-'+engine+'.txt',import.meta.url);
    const pinned=readFileSync(file,'utf8').split(/\r?\n/).filter(line=>line.includes('==')).join('\n');
    for(const offline of [true,false]){
      const plan=await pythonRequirements(pinned,'',offline);
      assert.equal(plan.main,pinned);
      assert.deepEqual(plan.buildOptions,names.flatMap(name=>['--config-settings-package',name+':--build-option=--bdist-dir=b']));
    }
  }
});
