import {createHash} from 'node:crypto';
import {createReadStream, existsSync} from 'node:fs';
import {delimiter,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {blueWhale, ffmpegSha256, modelRoot, localRoot, projectRoot, portableRoot, tunnelExe, tunnelSha256} from '../src/paths.mjs';
import {voicePaths, referenceCatalog} from '../src/calls/voice-paths.mjs';
import {canSpeak,hasModel,hasEngine} from '../src/calls/live-speech.mjs';
import {asrAvailable,qwenAsr} from '../src/calls/local-asr.mjs';
import {canConvert} from '../src/calls/live-vc-worker.mjs';
import {loadAvatar,avatarRuntimes} from '../src/calls/avatar.mjs';

const compact=process.argv.includes('--compact');
function report(label, ok, help, required = false) {
  if(compact&&(ok||!required))return;
  const state = ok ? '通过' : required ? '缺少' : '可选';
  console.log('[' + state + '] ' + label + (ok ? '' : ' · ' + help));
  if (required && !ok) process.exitCode = 1;
}
async function matches(file, expected) {
  if (!expected) return false;
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex') === expected;
  } catch {
    return false;
  }
}
console.log('只检查本机文件和运行环境。不会登录账号、打开摄像头或调用外部 API。');
report('Windows x64 桌面环境', process.platform === 'win32' && process.arch === 'x64', '桌面程序依赖 Windows PowerShell 和 WPF', true);
report('Node.js ' + process.version, Number(process.versions.node.split('.')[0]) >= 22, '请使用 Node.js 22 或更新版本', true);
for (const name of ['@tencent-connect/qqbot-nodejs', '@tencent-connect/qqbot-connector', 'qrcode-terminal/vendor/QRCode/index.js', 'ws', 'fflate', 'silk-wasm']) {
  let ok = false;
  try { ok = existsSync(new URL(import.meta.resolve(name))); } catch {}
  report(name, ok, '请运行 npm ci --ignore-scripts', true);
}
// Importing the agents also catches incomplete transitive dependencies.
for (const [name, agent] of [['undici', 'ProxyAgent'], ['https-proxy-agent', 'HttpsProxyAgent']]) {
  let ok = false;
  try { ok = typeof (await import(name))[agent] === 'function'; } catch {}
  report(name, ok, '请重新运行安装环境.cmd，选 0 补齐基础依赖', true);
}
for (const name of ['desktop/shortcuts.ps1', 'desktop/panel.ps1', 'desktop/panel.xaml', 'desktop/memory-editor.ps1',
                    'desktop/subscription-proxy.ps1', 'src/subscription/proxy.mjs', 'src/subscription/proxy-settings.mjs', 'src/subscription/proxy-check.mjs', 'src/subscription/network.mjs',
                    'desktop/companions.ps1', 'desktop/companion-editor.ps1', 'desktop/imports.ps1', 'desktop/call-center.ps1', 'src/companion-tools.mjs', 'src/companion.mjs', 'src/chat/provider.mjs',
                    'desktop/native-voice.ps1', 'src/calls/native-preview.mjs', 'src/calls/native-studio.mjs', 'src/calls/native-voice.mjs',
                    'scripts/update.ps1', 'scripts/update.mjs', 'scripts/update/archive.mjs', 'scripts/update/git.mjs', 'scripts/update/github.mjs',
                    'src/bridge.mjs', 'src/desktop-import.mjs', 'src/memory/import.mjs', 'src/calls/voice-import.mjs',
                    'src/speech-host.mjs', 'src/calls/speech-ipc.mjs', 'src/calls/speech-pool.mjs',
                    'src/calls/voice-styles.mjs', 'voice/style-presets.json',
                    'src/memory/editor.mjs', 'src/memory/export.mjs', 'web/call/live.html',
                    'web/studio/preview.html', 'web/studio/preview.css', 'web/studio/preview.js',
                    'prompts/人格设定.md', 'prompts/语音人格.md', 'prompts/大肥鱼.md', 'prompts/大肥鱼语音.md',
                    'skills/astra-call/SKILL.md', 'assets/astra.ico']) {
  report(name, existsSync(join(projectRoot, name)), '请检查源码是否完整', true);
}

if (existsSync(modelRoot)) {
  const result = spawnSync(process.execPath, [join(projectRoot, 'scripts', 'setup-memory.mjs'), '--check'],
    {windowsHide: true, timeout: 60000});
  report('BGE 向量检索', result.status === 0, '请运行 node scripts/setup-memory.mjs --check 诊断');
} else {
  report('BGE 向量检索', false, '当前使用关键词，可运行 npm run setup:memory');
}
report('手机隧道 · 按需启动', await matches(tunnelExe, tunnelSha256), '按需启动需要指定版本的 local/bin/cloudflared.exe，已有连接器和电脑直连不受影响');
report('FFmpeg',(process.env.PATH??'').split(delimiter).some(dir=>dir&&existsSync(join(dir,'ffmpeg.exe')))||
  await matches(join(localRoot,'bin','ffmpeg.exe'),ffmpegSha256),
  '可运行安装环境.cmd 选 FFmpeg，未安装时本机语音可使用 WAV');
report('个人插画', existsSync(join(localRoot, 'assets', 'astra-ns.jpg')), '未配置时使用默认界面');
const previewDir=join(portableRoot?localRoot:join(process.env.LOCALAPPDATA??'','AstraQQ'),'components','webview2','1.0.4443.33');
const previewFiles=['Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.Wpf.dll','WebView2Loader.dll'];
report('通话中心动态预览组件',!!(portableRoot||process.env.LOCALAPPDATA)&&previewFiles.every(name=>existsSync(join(previewDir,name))),
  '可运行 npm run setup:preview，未安装时显示静态头像');
const dragon=loadAvatar();
const renderers=avatarRuntimes();
report('LangCore 渲染组件',renderers.has('/dragon-runtime.js'),'安装方式见 docs/可选组件.md');
report('Cubism Web 渲染组件',renderers.has('/cubism-core.js'),'可用官方 5 R6 压缩包安装');
report((dragon?.custom?'自选动态形象':'银龙动态形象')+(dragon?.decisions?' · 已允许 Decisions 表情':''),!!dragon,'使用静态头像，安装方式见 docs/可选组件.md');
report('大肥鱼 · 蓝鲸女仆',!!loadAvatar(undefined,'whale'),'运行安装环境.cmd 选择 11，不安装也能使用大肥鱼人格');
report('本地识别 · SenseVoice',asrAvailable(),'运行安装环境.cmd 选择 10，或选 4 使用 Qwen3-ASR');
report('本地识别 · Qwen3-ASR 0.6B INT8',asrAvailable(undefined,qwenAsr),'运行安装环境.cmd 选择 4，使用 CPU，和 SenseVoice 可任选其一');
if (voicePaths.error) {
  report('本机语音配置', false, voicePaths.error, true);
} else {
  const clips = referenceCatalog();
  const builtIn=hasEngine('irodori')&&!voicePaths.referenceSha256;
  if(builtIn)report('内置银龙声线 · 仅日语',clips.some(v=>v.id==='iro'&&v.bundled&&v.language==='ja'),
    '请从完整源码恢复 assets/voices/iro.wav',true);
  if(hasModel('zh')&&!voicePaths.referenceVoices?.some(v=>v.id==='whale')){
    const whale=clips.find(v=>v.id==='whale'&&v.bundled&&v.language==='zh');
    report('内置大肥鱼声线 · 仅中文',!!whale&&canSpeak('zh',whale.id),
      '请从完整源码恢复 '+blueWhale.asset+'，并检查中文配音引擎',true);
  }
  const configured=clips.filter(v=>!v.bundled);
  const expected = Number(!!voicePaths.referenceSha256) + (voicePaths.referenceVoices?.length ?? 0);
  if(hasEngine('voxcpm'))report('VoxCPM 2 引擎文件（旧版兼容）',true);
  report('Breeze TTS 2 INT4 引擎文件（中文）',hasEngine('breeze-int4'),'运行安装环境.cmd 选择 1 自动安装，或选 I 连接已有目录');
  report('Breeze TTS 2 原版引擎文件（中文）',hasEngine('breeze'),'运行安装环境.cmd 选择 2 自动安装，或选 B 连接已有目录');
  report('Irodori 引擎文件（仅日语）',hasEngine('irodori'),'运行安装环境.cmd 选择 3 安装 Irodori');
  for(const [lang,name] of [['zh','中文'],['ja','日语']]){
    if(hasModel(lang))report(name+' 可用参考音',clips.some(clip=>canSpeak(lang,clip.id)),
      '可在通话中心导入对应语言的声线，已导入的个人声线请在面板查看');
  }
  if(expected)report('配置文件中的参考声线 '+configured.length+' / '+expected,configured.length===expected,'请核对 references 下的 WAV 文件和 SHA-256');
  if(!compact&&(hasModel('zh')||hasModel('ja')))console.log('面板导入的声线请在「通话中心 → 编辑声线」查看，此处不读取私人声线库。');
  report('RVC 变声文件', canConvert(), '请检查独立的 RVC 运行环境和音色权重');
}
console.log('语音检查不加载 GPU 模型。账号权限与密钥由启动后的面板检查。');
