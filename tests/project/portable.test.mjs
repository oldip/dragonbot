import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {projectRoot} from '../../src/paths.mjs';
import {shippedFile} from '../../scripts/portable/verify.mjs';

function fixture(t){
  const base=mkdtempSync(join(tmpdir(),'DragonBot 新目录 & '));
  t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
  return base;
}

test('A moved portable app resolves its own user data without changing a normal installation',async t=>{
  const base=fixture(t);
  const profile=join(base,'ordinary');
  mkdirSync(profile);
  for(const edition of ['source','lite','full']){
    const root=join(base,edition,'app');
    mkdirSync(join(root,'src'),{recursive:true});
    copyFileSync(join(projectRoot,'src/paths.mjs'),join(root,'src/paths.mjs'));
    if(edition!=='source'){
      mkdirSync(join(root,'runtime'));
      writeFileSync(join(root,'runtime/portable.json'),JSON.stringify({format:1,edition}));
    }
    const result=spawnSync(process.execPath,['--input-type=module','-e',
      'import {dataRoot,localRoot} from '+JSON.stringify(pathToFileURL(join(root,'src/paths.mjs')).href)+
      ';console.log(JSON.stringify([dataRoot(),localRoot,process.env.LOCALAPPDATA]))'],{
      env:{SystemRoot:process.env.SystemRoot??'',LOCALAPPDATA:profile},cwd:base,windowsHide:true,encoding:'utf8'
    });
    assert.equal(result.status,0,result.stderr);
    const data=edition==='source'?join(profile,'AstraQQ'):join(base,edition,'用户数据');
    assert.deepEqual(JSON.parse(result.stdout),[data,join(root,'local'),profile]);
  }
  assert.deepEqual(readdirSync(profile),[]);
});

test('Portable integrity checks never accept a user data path or alternate stream',()=>{
  const base=projectRoot.replace(/[\\/]$/,'');
  for(const name of ['app/runtime/node.exe','启动 DragonBot.cmd','先读我.txt','工具/检查文件.cmd'])
    assert.equal(shippedFile(base,name),join(base,name));
  for(const name of ['用户数据/a.dpapi','app/../用户数据/a','app//a','app/X:secret','app/..\\secret',
    'app/./secret','app/\0','C:\\absolute','/app/anything','app/','../private'])
    assert.throws(()=>shippedFile(base,name));
});

test('Windows portable defaults use bundled Node and never opt in to an existing API credential',
  {skip:process.platform!=='win32'},t=>{
    const base=fixture(t);
    const check=[
      "$ErrorActionPreference='Stop'",
      '$repo=$env:PORTABLE_TEST',
      "[Console]::Error.WriteLine('parsing desktop scripts')",
      "foreach($part in 'portable','panel','companions','call-center'){",
      "  $tokens=$null;$errors=$null",
      "  $path=(Resolve-Path ('desktop/'+$part+'.ps1')).Path",
      "  $ast=[System.Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)",
      "  if($errors){throw $errors[0]}",
      "  foreach($f in $ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in 'Find-Runtime','New-CompanionRecord'},$true)){",
      "    . ([scriptblock]::Create($f.Extent.Text))",
      '  }',
      '}',
      "[Console]::Error.WriteLine('checking bundled Node')",
      '$script:isPortable=$true',
      "if(Find-Runtime){throw 'leaked system Node'}",
      "$runtime=Join-Path $repo 'runtime\\node.exe'",
      "[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($runtime))",
      "[IO.File]::WriteAllText($runtime,'placeholder')",
      "if((Find-Runtime) -ne $runtime){throw 'missed portable runtime'}",
      "$profile=New-CompanionRecord 'astra' 'Astra'",
      "if($profile.useEnv -or $profile.useDeepLocal){throw 'implicit credential'}",
      "[Console]::Error.WriteLine('checking source defaults')",
      '$script:isPortable=$false',
      "$profile=New-CompanionRecord 'astra' 'Astra'",
      "if(!$profile.useEnv -or !$profile.useDeepLocal){throw 'regular defaults changed'}"
    ].join('\n');
    const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',check],{
      cwd:projectRoot,env:{SystemRoot:process.env.SystemRoot,windir:process.env.SystemRoot,
        PATH:process.env.PATH,ProgramFiles:process.env.ProgramFiles,PSModulePath:process.env.PSModulePath,
        TEMP:base,TMP:base,APPDATA:base,LOCALAPPDATA:base,PORTABLE_TEST:base},
      windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:20000,encoding:'utf8'
    });
    assert.equal(result.status,0,[result.error?.message,result.signal,result.stderr].filter(Boolean).join('\n'));
});

test('Portable entrypoint checks extraction before using the panel or initializing a profile',()=>{
  const source=readFileSync(join(projectRoot,'desktop/portable.ps1'),'utf8');
  assert.ok(source.indexOf('!$file.Exists')<source.indexOf('CreateDirectory($dataDir)'));
  assert.ok(source.indexOf('CreateDirectory($dataDir)')<source.indexOf("'panel.ps1'"));
  assert.doesNotMatch(source,/npm|setup\.mjs|Invoke-WebRequest|SetEnvironmentVariable|Start-BitsTransfer/i);
});

test('Portable assembly rejects stale offline dependencies before writing the release',t=>{
  const base=fixture(t);
  const modules=join(base,'DragonBot','node_modules');
  mkdirSync(modules,{recursive:true});
  const python=process.env.PYTHON||(process.platform==='win32'?'py':'python3');
  const result=spawnSync(python,['-I','-B','-c',`
import json, sys
from pathlib import Path
repo, build = map(Path, sys.argv[1:])
sys.path.insert(0, str(repo / 'scripts/portable'))
from assemble import runtime_packages
lock = json.loads((repo / 'package-lock.json').read_text('utf-8'))
installed = build / 'DragonBot/node_modules/.package-lock.json'
installed.write_text(json.dumps(lock), 'utf-8')
index = {'app/' + k + '/package.json' for k in lock['packages'] if k}
assert runtime_packages(repo, build, index) == index
def reject(files):
    try:
        runtime_packages(repo, build, files)
    except ValueError as exc:
        assert 'undici' in str(exc)
    else:
        raise AssertionError('accepted stale runtime')
reject(index - {'app/node_modules/undici/package.json'})
for key in ('version', 'integrity'):
    stale = json.loads(json.dumps(lock))
    stale['packages']['node_modules/undici'][key] = 'stale'
    installed.write_text(json.dumps(stale), 'utf-8')
    reject(index)
`,projectRoot,base],{encoding:'utf8',windowsHide:true,timeout:10000});
  if(result.error?.code==='ENOENT')return t.skip('Python is needed for portable builds');
  assert.equal(result.status,0,result.stderr);
});

test('Full portable builds ship only Breeze and Irodori from a legacy three-engine installer',t=>{
  const base=fixture(t);
  const python=process.env.PYTHON||(process.platform==='win32'?'py':'python3');
  const result=spawnSync(python,['-I','-B','-c',`
import sys
from pathlib import Path
repo, local = map(Path, sys.argv[1:])
sys.path.insert(0, str(repo / 'scripts/portable'))
from archive import check_voices, model_hashes
from guide import intro
from payload import PYTHON, python_payload
home = local / 'tts'
def put(name):
    target = home / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b'test')
for part in ['Lib/os.py', 'DLLs/_ssl.pyd', 'LICENSE.txt', 'python.exe', 'python312.dll',
             'python3.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']:
    put('python/' + PYTHON + '/' + part)
for engine in ['Irodori-TTS', 'BreezeTTS-2', 'VoxCPM']:
    put(engine + '/.venv/Lib/site-packages/torch/__init__.py')
    put(engine + '/worker.py')
prefix = 'app/local/tts/'
put('models/VoxCPM2/model.safetensors')
put('cache/hf/hub/models--openbmb--VoxCPM2/refs/main')
for path in model_hashes(repo):
    put(path.removeprefix(prefix))
files = {}
python_payload(local,files)
assert 'VoxCPM' not in intro(True)
assert not any('voxcpm' in name.lower() for name in files)
for name, key in [('Irodori-TTS','i'), ('BreezeTTS-2','b')]:
    assert prefix+'lib/'+key+'/torch/__init__.py' in files
    config = files[prefix+name+'/.venv/Scripts/python312._pth']
    assert config.decode().splitlines()[-1].replace(chr(92),'/').endswith('lib/'+key)
expected = check_voices(repo,files,True)
assert expected and not any('voxcpm' in name.lower() for name in expected)
assert not check_voices(repo,{},False)
for other, full in [(files, False), ({}, True), (set(files)-{next(iter(expected))},True)] + [
        (set(files) | {prefix + extra},True) for extra in ['VoxCPM/.venv/Scripts/python.exe',
        'models/VoxCPM2/model.safetensors','lib/vi/torch/__init__.py','lib/v/extra.py']]:
    try:
        check_voices(repo,other,full)
    except ValueError:
        continue
    raise AssertionError('invalid runtime accepted')
`,projectRoot,base],{encoding:'utf8',windowsHide:true,timeout:10000});
  if(result.error?.code==='ENOENT')return t.skip('Python is needed for portable builds');
  assert.equal(result.status,0,result.stderr);
});

test('Portable Breeze can initialize the Windows torch cache without inheriting the login',t=>{
  const base=fixture(t);
  const root=join(base,'app'),calls=join(root,'src','calls');
  mkdirSync(calls,{recursive:true});
  mkdirSync(join(root,'runtime'));
  writeFileSync(join(root,'runtime','portable.json'),'{"format":1,"edition":"full"}');
  for(const path of ['src/paths.mjs','src/calls/live-speech.mjs','src/calls/tts-models.mjs',
    'src/calls/voice-styles.mjs','src/desktop-import.mjs','src/memory/guards.mjs','voice/style-presets.json']){
    mkdirSync(dirname(join(root,path)),{recursive:true});
    copyFileSync(join(projectRoot,path),join(root,path));
  }
  writeFileSync(join(calls,'call-options.mjs'),"export const defaults={ttsZh:'whale'};");
  writeFileSync(join(calls,'voice-paths.mjs'),[
    'export const voicePaths={},hasEngine=()=>true,breezeHome=null,modelAvailability=null;',
    "export const referenceFor=id=>({id,refText:'你好',ttsModels:{zh:id==='whale'?'breeze':'breeze-int4'}});",
    "export const speechRunner=model=>({home:model});"
  ].join('\n'));
  // Intercept only the fixture's child launch. Neither Python nor a GPU is needed.
  const probe=[
    "import cp from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module';",
    "import assert from 'node:assert/strict';",
    "cp.spawn=(_exe,_args,{env})=>{assert.equal(env.USERNAME,'DragonBot');",
    "assert.ok(!env.USER&&!env.OPENAI_API_KEY);",
    "assert.equal(env.ASTRA_BREEZE_HOME,env.ASTRA_REFERENCE_ID==='whale'?'breeze':'breeze-int4');",
    "assert.equal(env.ASTRA_BREEZE_INT4,env.ASTRA_REFERENCE_ID==='whale'?undefined:'1');throw Error('checked')};",
    'syncBuiltinESMExports();',
    "const {openSpeech}=await import('./live-speech.mjs');",
    "assert.throws(()=>openSpeech({language:'zh'}),/^Error: checked$/);",
    "assert.throws(()=>openSpeech({language:'zh',voiceId:'imported'}),/^Error: checked$/);"
  ].join('\n');
  const result=spawnSync(process.execPath,['--input-type=module','-e',probe],{
    cwd:calls,windowsHide:true,encoding:'utf8',timeout:15000,
    env:{SystemRoot:process.env.SystemRoot??'',USERNAME:'Private',USER:'Private',OPENAI_API_KEY:'dummy',ASTRA_BREEZE_INT4:'1'}
  });
  assert.equal(result.status,0,result.stderr);
});
