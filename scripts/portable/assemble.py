"""Add the audited application and its user-facing files to the Windows distribution."""
from pathlib import Path
import json
import shutil
import subprocess
import zipfile

from archive import FULL, LITE, ROOT, add, check_voices, json_bytes, windows_text
from guide import intro, notice
from payload import checked, NODE, NODE_HASH, digest


def cmd(text):
    return (text.strip().replace('\r\n', '\n').replace('\n', '\r\n') + '\r\n').encode('ascii')


def launcher(repo):
    # Keep the source distribution's launch flags, quoting and tray handling.
    source = (repo/'启动 DragonBot.cmd').read_text('ascii')
    if source.count('%~dp0desktop') != 1 or source.count("'panel.ps1'") != 1:
        raise ValueError('启动入口有变化，请检查绿色版入口')
    return cmd(source.replace('%~dp0desktop', '%~dp0app\\desktop').replace("'panel.ps1'", "'portable.ps1'"))


CHECK = r'''@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
set "APP=%~dp0..\app"
"%APP%\runtime\node.exe" "%APP%\scripts\portable\verify.mjs"
set "rc=%ERRORLEVEL%"
pause
exit /b %rc%'''


def public_files(repo, build, full):
    # source.mjs audits the explicit manifest, approved reference recordings
    # and the complete Git-visible file list. Never walk an installed app here.
    node = checked(build, 'DragonBot/local/tools/'+NODE+'/node.exe')
    if digest(node) != NODE_HASH:
        raise ValueError('Node.js 校验失败')
    subprocess.run([node, 'scripts/source.mjs'], cwd=repo, check=True,
                   creationflags=subprocess.CREATE_NO_WINDOW)
    names = json.loads((repo/'scripts/source-files.json').read_text('utf-8'))
    result = {
        '启动 DragonBot.cmd': launcher(repo), '工具/检查文件.cmd': cmd(CHECK),
        '先读我.txt': windows_text(intro(full)),
        'app/NOTICE.txt': windows_text(notice(build/'DragonBot', full))
    }
    if full:
        result['app/local/tts/BreezeTTS-2/models/Breeze-TTS-2/NOTICE'] = checked(
            build, 'DragonBot/offline/licenses/Breeze-TTS-2/NOTICE')
    for name in names:
        if name.endswith('.cmd') or (name.startswith(('tests/', '.git', 'scripts/portable/')) and
                                     name != 'scripts/portable/verify.mjs'):
            continue
        path = checked(repo, name)
        if name == 'docs/使用说明.md':
            manual = path.read_text('utf-8')
            manual = manual.replace('%LOCALAPPDATA%\\AstraQQ', '用户数据')
            manual = manual.replace('第一次安装请看[项目首页](../README.md#第一次启动)。',
                '本绿色版双击根目录的 **启动 DragonBot.cmd** 即可使用。文件位置及版本差异见[先读我](../../先读我.txt)。')
            result['app/'+name] = manual.encode('utf-8')
        elif name == 'README.md':
            result['app/'+name] = (
                '# DragonBot 绿色版\n\n[开始使用](../先读我.txt) · [功能说明](docs/使用说明.md)\n\n'
                '[MIT 许可证](LICENSE) · [授权范围与第三方声明](docs/THIRD_PARTY_NOTICES.md) · [随包声明](NOTICE.txt)\n'
            ).encode()
        else:
            result['app/'+name] = path.read_bytes()
    return result


def runtime_packages(repo, build, index):
    # The staged dependencies may be older than the application source.
    pins = json.loads(checked(repo, 'package-lock.json').read_text('utf-8'))['packages']
    installed = json.loads(checked(build, 'DragonBot/node_modules/.package-lock.json').read_text('utf-8'))['packages']
    required = set()
    for name, pin in pins.items():
        if not name or 'win32' not in pin.get('os', ['win32']) or 'x64' not in pin.get('cpu', ['x64']):
            continue
        manifest = 'app/' + name + '/package.json'
        package = installed.get(name, {})
        if (manifest not in index or package.get('version') != pin['version'] or
                not pin.get('integrity') or package.get('integrity') != pin['integrity']):
            raise ValueError(f'运行包依赖与源码锁文件不匹配，请更新构建依赖后重试 {name}')
        required.add(manifest)
    return required


def finish(repo, build, out, runtime, runtime_index, full):
    name = FULL if full else LITE
    folder = out.resolve()
    folder.mkdir(exist_ok=True, parents=True)
    target, draft = folder/name, folder/(name+'.building')
    if target.exists() or draft.exists():
        raise FileExistsError('已存在同名成品或构建文件，未覆盖 '+str(target))
    index = runtime_index.copy()
    for path, expected in check_voices(build/'DragonBot', index, full).items():
        if tuple(index[path]) != expected:
            raise ValueError('运行包模型校验不符 '+path)
    files = public_files(repo, build, full)
    packages = runtime_packages(repo, build, index)
    with runtime.open('rb') as src, draft.open('xb') as dst:
        shutil.copyfileobj(src, dst, 4*1024**2)
    with zipfile.ZipFile(draft, 'a', allowZip64=True) as z:
        if {ROOT+p: v[0] for p,v in index.items()} != {i.filename:i.file_size for i in z.infolist()}:
            raise ValueError('运行文件清单不符')
        add(z, files, index)
        required = {key: val[0] for key, val in index.items() if key.startswith('app/') and
                    (val[0] >= 5_000_000 or key.endswith(('/python.exe', '/python312._pth', '.node', '/runtime.js')) or
                     key in packages or key in ('app/desktop/panel.ps1', 'app/desktop/panel.xaml',
                                                'app/src/bridge.mjs', 'app/src/subscription/network.mjs'))}
        marker = {'format':1, 'edition':'full' if full else 'lite', 'required':required}
        add(z, {'app/runtime/portable.json':json_bytes(marker)}, index)
        add(z, {'app/runtime/checksums.json':json_bytes(index)}, index)
        if len(index) != len(z.infolist()):
            raise ValueError('ZIP 文件数不符')
    if not full and draft.stat().st_size >= 2**31:
        raise ValueError('轻量版超过单个 Release 附件限制')
    draft.rename(target)
    print(name, target.stat().st_size, 'bytes, unpacked', sum(v[0] for v in index.values()), 'bytes,',len(index),'files', flush=True)
    return target
