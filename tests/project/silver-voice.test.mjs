import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkPath,collect} from '../../scripts/source.mjs';
import {projectRoot,silverDragon,blueWhale} from '../../src/paths.mjs';
import {readVoicePaths,referenceFor,referenceCatalog} from '../../src/calls/voice-paths.mjs';
import {openReferenceLibrary} from '../../src/calls/voice-import.mjs';
import {acceptsCallOption,callOptions,replaceRemovedVoices} from '../../src/calls/call-options.mjs';

const asset=join(projectRoot,silverDragon.asset);
function sandbox(t){
  const dir=mkdtempSync(join(tmpdir(),'dragonbot 日语声线 '));
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  return dir;
}
function installFiles(root){
  const {ttsHome}=readVoicePaths(root);
  for(const name of ['Irodori-TTS/.venv/Scripts','Irodori-TTS/irodori_tts','cache/hf/hub/models--Aratako--Irodori-TTS-v5-Small'])
    mkdirSync(join(ttsHome,name),{recursive:true});
  writeFileSync(join(ttsHome,'Irodori-TTS/.venv/Scripts/python.exe'),'test only');
}

test('未装日语引擎时不列出内置声线，安装后无需 config.json 和参考录音',t=>{
  const root=sandbox(t),paths=readVoicePaths(root);
  assert.deepEqual(referenceCatalog(paths),[]);
  installFiles(root);
  const voices=referenceCatalog(paths);
  assert.deepEqual(voices.map(({id,name,language,bundled})=>({id,name,language,bundled})),
    [{id:'iro',name:'银龙',language:'ja',bundled:true}]);
  assert.equal(voices[0].file,asset);
  assert.equal(existsSync(join(root,'config.json')),false);
  assert.equal(existsSync(join(paths.ttsHome,'references')),false);
  const prefs=callOptions({},voices);
  assert.equal(prefs.ttsJa,'iro');
  assert.equal(prefs.ttsZh,'');
  assert(acceptsCallOption('ttsJa','iro',voices));
  assert(!acceptsCallOption('ttsZh','iro',voices));
  assert.equal(callOptions({ttsZh:'iro'},[...voices,{id:'yun',language:'zh'}]).ttsZh,'yun');
});
test('旧版银龙按实际音频识别，保留其他声线选择，中文通话和 QQ 独立回退',t=>{
  const root=sandbox(t),paths=readVoicePaths(root),dir=join(paths.ttsHome,'references');
  mkdirSync(dir,{recursive:true});
  copyFileSync(asset,join(dir,'iro.wav'));
  writeFileSync(join(root,'config.json'),JSON.stringify({referenceSha256:silverDragon.sha256}));
  const clip=referenceFor('iro',readVoicePaths(root));
  assert.equal(clip.name,'银龙');
  assert.equal(clip.language,'ja');
  assert.equal(clip.bundled,undefined);
  assert.equal(clip.file,join(dir,'iro.wav'));
  const voices=[clip,{id:'yun',language:'zh'},{id:'nagi',language:'ja'}];
  const saved={ttsJa:'nagi',ttsZh:'iro',qqTtsJa:'iro',qqTtsZh:'iro'};
  assert.deepEqual(replaceRemovedVoices(saved,voices),{ttsZh:'yun',qqTtsZh:'yun'});
  assert.deepEqual(replaceRemovedVoices({ttsJa:'iro',ttsZh:'yun',qqTtsZh:'@call'},voices),{});
});
test('同名但不同的自定义参考音保留原语言，校验失败不会悄悄切换到银龙',t=>{
  const root=sandbox(t),dir=join(root,'tts','references');
  installFiles(root);
  mkdirSync(dir,{recursive:true});
  const bytes=Buffer.from('RIFF----WAVE'+'custom'.repeat(12));
  const sha=createHash('sha256').update(bytes).digest('hex');
  const file=join(dir,'iro.wav');
  writeFileSync(file,bytes);
  writeFileSync(join(root,'config.json'),JSON.stringify({referenceSha256:sha}));
  const paths=readVoicePaths(root);
  const clip=referenceFor('iro',paths);
  assert.equal(clip.file,file);
  assert.equal(clip.name,'Iro');
  assert.equal(clip.language,undefined);
  writeFileSync(file,'broken');
  assert.equal(referenceFor('iro',paths),null);
});
test('移出、重新安装和恢复内置声线不会修改项目的参考音',t=>{
  const root=sandbox(t);
  installFiles(root);
  const paths=readVoicePaths(root),shared=referenceCatalog(paths);
  const lib=openReferenceLibrary(root),before=lib.menu(shared);
  assert.equal(lib.edit({voiceId:'iro',operation:'remove',action:'apply',revision:before.voiceRevision},shared).result,'ok');
  const reopened=openReferenceLibrary(root);
  const hidden=reopened.menu(referenceCatalog(paths));
  assert.equal(hidden.voices.length,0);
  assert.equal(hidden.hiddenVoices[0].language,'ja');
  assert.equal(reopened.resolve('iro',shared[0]),null);
  assert.equal(reopened.edit({voiceId:'iro',operation:'restore',action:'apply',revision:hidden.voiceRevision},shared).result,'ok');
  assert.equal(reopened.menu(shared).voices[0].language,'ja');
  assert.equal(createHash('sha256').update(readFileSync(asset)).digest('hex'),silverDragon.sha256);
});
test('默认使用中文大肥鱼和日语银龙，已选声线保持独立',t=>{
  const root=sandbox(t);
  installFiles(root);
  const paths=readVoicePaths(root);
  for(const rel of ['VoxCPM/.venv/Scripts','VoxCPM/src/voxcpm','models/VoxCPM2'])
    mkdirSync(join(paths.ttsHome,rel),{recursive:true});
  for(const rel of ['VoxCPM/.venv/Scripts/python.exe','VoxCPM/src/voxcpm/__init__.py','models/VoxCPM2/config.json',
    'models/VoxCPM2/model.safetensors','models/VoxCPM2/audiovae.pth'])
    writeFileSync(join(paths.ttsHome,rel),'stub');
  const shared=referenceCatalog(paths),lib=openReferenceLibrary(root);
  const menu=lib.menu(shared),whale=menu.voices.find(v=>v.id==='whale');
  assert.equal(whale.name,'大肥鱼');
  assert.equal(whale.language,'zh');
  const other={id:'custom',language:'zh'},voices=[other,...menu.voices];
  assert.equal(callOptions({},voices).ttsZh,'whale');
  assert.equal(callOptions({},voices).ttsJa,'iro');
  assert.equal(callOptions({ttsZh:other.id},voices).ttsZh,other.id);
  assert.deepEqual(replaceRemovedVoices({ttsZh:'offline'},voices),{});
  assert.deepEqual(replaceRemovedVoices({},[other]),{ttsZh:'custom'});
  assert.equal(lib.edit({voiceId:'whale',operation:'remove',action:'apply',revision:menu.voiceRevision},shared).result,'ok');
  const hidden=lib.menu(shared);
  assert.equal(hidden.voices.some(v=>v.id==='whale'),false);
  assert.equal(callOptions({},hidden.voices).ttsZh,'');
  assert.equal(lib.edit({voiceId:'whale',operation:'restore',action:'apply',revision:hidden.voiceRevision},shared).result,'ok');
  assert.equal(callOptions({},lib.menu(shared).voices).ttsZh,'whale');
});
test('仅允许导出已核准的银龙和大肥鱼原音，拒绝额外音频和同尺寸替换',t=>{
  const root=sandbox(t),manifest='scripts/source-files.json';
  for(const name of ['assets/voices/other.wav','assets/voices/iro.mp3','assets/iro.wav','assets/voices/IRO.WAV'])
    assert.throws(()=>checkPath(name));
  mkdirSync(join(root,'assets/voices'),{recursive:true});
  mkdirSync(join(root,'scripts'));
  for(const preset of [silverDragon,blueWhale]){
    writeFileSync(join(root,manifest),JSON.stringify([manifest,preset.asset]));
    const bytes=readFileSync(join(projectRoot,preset.asset));
    assert.equal(bytes.length,preset.size);
    const target=join(root,preset.asset);
    writeFileSync(target,bytes);
    assert(collect(root).get(preset.asset).equals(bytes));
    bytes[bytes.length-2]^=1;
    writeFileSync(target,bytes);
    assert.throws(()=>collect(root),/改动后的资源/);
  }
});
