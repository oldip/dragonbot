"""Build both Windows portable editions from verified local dependencies."""
import argparse
from pathlib import Path
import os
import re
import subprocess
import sys
import zipfile

from archive import prepare, json_bytes
from assemble import finish
from payload import NODE, NODE_HASH, check_item, digest

REPO = Path(__file__).resolve().parents[2]


def install_env(profile):
    keep = 'SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC PATHEXT PROGRAMDATA ALLUSERSPROFILE OS PROCESSOR_ARCHITECTURE PROCESSOR_IDENTIFIER NUMBER_OF_PROCESSORS PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 COMMONPROGRAMFILES COMMONPROGRAMFILES(X86) COMMONPROGRAMW6432'.split()
    env = {k: v for k, v in os.environ.items() if k.upper() in keep}
    windows = Path(os.environ['SystemRoot'])
    for folder in ['Local', 'Roaming', 'Temp']:
        (profile/folder).mkdir(parents=True)
    # Never inherit the developer's personal runtime, shell, registry options
    # or package-manager cache. Only the pinned installer can supply binaries.
    env.update(PATH=os.pathsep.join(str(windows/p) for p in ['System32', '.', 'System32/WindowsPowerShell/v1.0']),
               USERPROFILE=str(profile), HOMEDRIVE=profile.drive, HOMEPATH=str(profile)[2:], HOME=str(profile),
               TEMP=str(profile/'Temp'), TMP=str(profile/'Temp'), APPDATA=str(profile/'Roaming'),
               LOCALAPPDATA=str(profile/'Local'), npm_config_cache=str(profile/'Local/npm-cache'),
               npm_config_userconfig=str(profile/'Local/empty.npmrc'), DRAGONBOT_SOURCE='offline',
               npm_config_offline='true', HF_HUB_OFFLINE='1', UV_OFFLINE='1', PYTHONUTF8='1',
               PYTHONDONTWRITEBYTECODE='1')
    return env


def provision(offline, expected, build):
    if not re.fullmatch('[a-fA-F0-9]{64}', expected) or digest(offline) != expected.lower():
        raise ValueError('构建依赖的 ZIP 文件与指定的 SHA-256 不匹配。')
    with zipfile.ZipFile(offline) as z:
        names = set()
        for i in z.infolist():
            n = i.filename
            if (not n.startswith('DragonBot/') or any(p in ('', '.', '..') or p.endswith(('.', ' ')) for p in n.split('/'))
                    or '\\' in n or ':' in n or n.casefold() in names or i.external_attr >> 28 == 10):
                raise ValueError('构建依赖的 ZIP 文件内有异常路径')
            names.add(n.casefold())
        if 'dragonbot/offline/bundle.json' not in names:
            raise ValueError('缺少构建依赖清单，请检查输入的 ZIP 文件。')
    build.mkdir(parents=True, exist_ok=False)
    check_item(build)
    win = Path(os.environ['SystemRoot'])/'System32'
    work = build/'DragonBot'
    env = install_env(build/'访客 user')
    def run(args, cwd):
        subprocess.run(args, env=env, cwd=cwd, check=True, creationflags=subprocess.CREATE_NO_WINDOW)
    run([win/'tar.exe', '-xf', offline, '-C', build], build)
    run([win/'cmd.exe', '/d', '/c', '安装环境.cmd basic offline'], work)
    node = work/'local/tools'/NODE/'node.exe'
    if digest(node) != NODE_HASH:
        raise ValueError('需使用校验过的便携 Node.js。请检查构建机 PATH。')
    env.update(npm_execpath=str(node.parent/'node_modules/npm/bin/npm-cli.js'),
               PATH=str(node.parent)+os.pathsep+env['PATH'])
    run([node, 'scripts/setup.mjs', '--source', 'offline', '--default', '--ja', '--breeze', '--qwen-asr'], work)


def main():
    parser = argparse.ArgumentParser(description='构建 DragonBot 完整绿色版和轻量绿色版')
    parser.add_argument('--offline', type=Path, required=True, help='维护者准备的构建依赖 ZIP 文件')
    parser.add_argument('--sha256', required=True, help='来自可信来源的构建依赖 ZIP 文件校验值')
    parser.add_argument('--work', type=Path, required=True, help='全新的隔离构建目录')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if sys.platform != 'win32' or sys.version_info < (3, 11):
        parser.error('请在 Windows x64 上使用 Python 3.11+')
    work, output = args.work.resolve(), args.output.resolve()
    if work.exists() or work == output or output.is_relative_to(work):
        parser.error('工作目录须未使用，输出目录须位于其外部')
    build = work/'build'
    provision(args.offline.resolve(strict=True), args.sha256, build)
    releases = []
    for full in (False, True):
        edition = 'full' if full else 'lite'
        runtime = work/(edition+'.runtime-zip')
        index = prepare(build, runtime, full)
        (work/(edition+'.index')).write_bytes(json_bytes(index))
        releases.append(finish(REPO, build, output, runtime, index, full))
    (output/'SHA256SUMS.txt').write_text(''.join(digest(f)+'  '+f.name+'\n' for f in releases), encoding='ascii')
    print('两个绿色版均已生成。请在新目录解压验收，勿发布工作目录。')


if __name__ == '__main__':
    main()
