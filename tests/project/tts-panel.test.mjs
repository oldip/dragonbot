import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {projectRoot} from '../../src/paths.mjs';

// Only the explicit command may move a real pointer. The default suite
// still asks the operating system to hit-test an off-screen WPF window.
const mouse=process.argv.includes('--mouse');
if(mouse&&process.platform!=='win32')throw Error('test:mouse requires a Windows desktop');

function runPanel(file,expected,args=''){
  const command="[Console]::OutputEncoding=[Text.Encoding]::UTF8; "+
    "& ([scriptblock]::Create([IO.File]::ReadAllText((Resolve-Path 'tests/support/"+file+"').Path)))"+args;
  const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',command],
    {cwd:projectRoot,windowsHide:true,timeout:30000,encoding:'utf8'});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stdout,expected);
}

if(mouse){
  test('WPF 鼠标点击导入声线后发起 WAV 预览',()=>runPanel('voice-input.ps1',/mouse-preview-ok/,' -Click'));
}else{
  const windows={skip:process.platform!=='win32'};
  test('WPF 标题栏与声线弹窗在不同窗口尺寸下正确接收鼠标事件',windows,()=>
    runPanel('voice-input.ps1',/native-hit-ok/));
  test('WPF 导入优先选已安装的 INT4，切换 Breeze 版本保留风格和逐字稿',windows,()=>
    runPanel('tts-panel.ps1',/tts-ui-ok/));
}
