"""Windows x64 portable payload. Only read a clean, isolated installer stage."""
from pathlib import PurePosixPath
import hashlib
import re
import stat

NODE = 'node-v24.24.0-win-x64'
PYTHON = 'cpython-3.12.14-windows-x86_64-none'
WEBVIEW = 'components/webview2/1.0.4443.33'
ENGINES = {'i': 'Irodori-TTS', 'b': 'BreezeTTS-2'}
NODE_HASH = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
SKIP = {'__pycache__', '.git', '.cache', '.bin', 'direct_url.json', 'uv_cache.json',
        'uv_build.json', 'uv_build.toml', '.package-lock.json'}
PRIVATE = re.compile(r'(\.(?:dpapi|enc|log|pem|key|sqlite3?|db|pyc|pyo|pdb|env|bak|part)|^\.env(?:\..*)?|^auth\.json|^node-path\.txt|^npm-path\.txt|^codex\.exe)$', re.I)


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def check_item(p):
    s = p.lstat()
    if getattr(s, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT or stat.S_ISLNK(s.st_mode):
        raise ValueError(f'链接或目录联接不进分发包 {p}')
    if not (stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode)):
        raise ValueError(f'非常规文件 {p}')


def checked(base, name):
    if PurePosixPath(name).is_absolute():
        raise ValueError(name)
    p = base
    check_item(base)
    for piece in PurePosixPath(name).parts:
        if piece in ('.', '..') or ':' in piece or '\\' in piece:
            raise ValueError(name)
        p /= piece
        check_item(p)
    return p


def tree(base, skip=lambda name: False):
    """Descend into known runtime trees without traversing junctions or user caches."""
    check_item(base)
    def visit(folder, prefix):
        for p in sorted(folder.iterdir(), key=lambda f: f.name):
            rel = prefix + p.name
            if p.name in SKIP or p.suffix.lower() in {'.pyc', '.pyo', '.pdb'} or skip(rel):
                continue
            check_item(p)
            if p.is_dir():
                yield from visit(p, rel + '/')
            elif rel in {'certifi/cacert.pem', 'grpc/_cython/_credentials/roots.pem'}:
                certs = p.read_bytes()
                if b'BEGIN CERTIFICATE' not in certs or b'PRIVATE KEY' in certs:
                    raise ValueError('TLS 根证书异常')
                yield rel, p
            elif PRIVATE.search(p.name):
                raise ValueError(f'意外的文件类型 {p.name}')
            else:
                yield rel, p
    yield from visit(base, '')


def npm_files(stage, result):
    """Ship the target architecture only, with each package's notices."""
    for path in ('node_modules', 'src/memory/engine/node_modules', 'local/asr/node_modules'):
        for name, source in tree(checked(stage, path)):
            if name.startswith('onnxruntime-node/bin/') and '/win32/x64/' not in name:
                continue
            result[f'app/{path}/{name}'] = source


def python_payload(local, result):
    home = checked(local, 'tts')
    dst = 'app/local/tts/'
    python = checked(home, 'python/' + PYTHON)
    for part in ('Lib', 'DLLs'):
        for name, fp in tree(checked(python, part), lambda x: x in {'site-packages', 'ensurepip'}):
            result[dst+'py/'+part+'/'+name] = fp
    result[dst+'py/LICENSE.txt'] = checked(python, 'LICENSE.txt')

    # Each worker starts a real copy of CPython beside a relative ._pth.
    # No pyvenv.cfg, generated console entrypoints, user site or PATH lookup.
    # The two engines use different PyTorch versions. Keep each package
    # alongside its native libraries, isolated from the other engine.
    for key, name in ENGINES.items():
        project = checked(home, name)
        for rel, path in tree(project, lambda n: n in {'.venv', '.dragonbot-setup'}):
            result[dst+name+'/'+rel] = path
        # No JIT C++ builds are used by these inference workers. Do not ship
        # development headers, import libraries or the unused web UI bundles.
        def skip(name):
            return name in {'torch/include', 'gradio/templates', 'gradio/_frontend_code'} or name.endswith('.lib')
        site = checked(project, '.venv/Lib/site-packages')
        for rel, path in tree(site, skip):
            result[dst+'lib/'+key+'/'+rel] = path
        for file in ('python.exe', 'python312.dll', 'python3.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'):
            result[dst+name+'/.venv/Scripts/'+file] = checked(python, file)
        paths = ['py/Lib', 'py/DLLs', 'lib/'+key]
        pth = ''.join('..\\..\\..\\' + p.replace('/', '\\') + '\r\n' for p in paths)
        result[dst+name+'/.venv/Scripts/python312._pth'] = pth.encode('ascii')
    for rel, path in tree(checked(home, 'cache/hf/hub'), lambda rel: rel.casefold() == 'models--openbmb--voxcpm2'):
        result[dst+'cache/hf/hub/'+rel] = path


def components(build, full):
    stage = checked(build, 'DragonBot')
    local = checked(stage, 'local')
    if any((local/p).exists() for p in ('config.json', 'prompts', 'rvc', 'tts/references', 'assets')):
        raise ValueError('必须使用从未启动过的独立构建目录')
    preview = checked(build, '访客 user/Local/AstraQQ/'+WEBVIEW)
    result = {}
    for name in ('node.exe', 'LICENSE'):
        result['app/runtime/'+name] = checked(local, 'tools/'+NODE+'/'+name)
    if digest(result['app/runtime/node.exe']) != NODE_HASH:
        raise ValueError('Node.js 校验失败')
    for name in ('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.Wpf.dll',
                 'WebView2Loader.dll', 'LICENSE.txt', 'NOTICE.txt'):
        result['app/local/'+WEBVIEW+'/'+name] = checked(preview, name)
    for name in ('bin/cloudflared.exe', 'bin/ffmpeg.exe', 'bin/ffmpeg-LICENSE.txt',
                 'asr/model.int8.onnx', 'asr/silero_vad.onnx', 'asr/tokens.txt',
                 'asr/package.json', 'asr/package-lock.json'):
        result['app/local/'+name] = checked(local, name)
    roots = ['models/bge-small-zh-v1.5', 'avatar/silver-v1', 'avatar/whale-v1']
    if full:
        roots.append('asr/qwen3-asr-0.6b-int8')
    for name in roots:
        for rel, path in tree(checked(local, name)):
            result['app/local/'+name+'/'+rel] = path
    npm_files(stage, result)
    if full:
        python_payload(local, result)
    for rel, path in tree(checked(stage, 'offline/licenses')):
        result['app/licenses/'+rel] = path
    # Preserve upstream origins and checksums as a provenance document. This
    # does not change the default download source or include the download cache.
    result['app/licenses/installer-origins.json'] = checked(stage, 'offline/manifest.json')
    return result
