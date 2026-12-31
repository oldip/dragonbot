"""Stream standard ZIP64 members and record exact bytes for repeatable checks."""
from pathlib import Path, PurePosixPath
import hashlib
import json
import os
import re
import zipfile

from payload import ENGINES, PRIVATE, components

ROOT = 'DragonBot/'
FULL = 'DragonBot-Win64-Portable.zip'
LITE = 'DragonBot-Win64-Portable-Lite.zip'
BUFFER = 4 * 1024 * 1024
RESERVED = re.compile(r'^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)', re.I)
PUBLIC_CA = re.compile(r'app/local/tts/lib/[ib]/(?:certifi/cacert|grpc/_cython/_credentials/roots)\.pem')
# The pinned upstream huggingface_hub 0.36.2 wheel contains a Windows
# example in the scan-cache help text. Only accept the exact upstream file.
EXAMPLE_DIGEST = '810961059816914cc7e30ac8627be057b080e02eebbd5d92b98d31d89081ee0d'


def safe_path(name):
    if not name or len(name) > 172 or name != PurePosixPath(name).as_posix() or name.startswith('/'):
        raise ValueError(f'分发路径无效 {name}')
    for seg in name.split('/'):
        if (seg in ('', '.', '..', '用户数据') or seg[-1] in ' .' or RESERVED.match(seg) or
                (PRIVATE.search(seg) and not PUBLIC_CA.fullmatch(name))):
            raise ValueError(f'不应出现在分发包中的文件 {name}')
        if re.search(r'[\\:*?"<>|\x00-\x1f]', seg):
            raise ValueError(f'Windows 路径无效 {name}')


def json_bytes(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def windows_text(text):
    return (text.strip().replace('\r\n', '\n').replace('\n', '\r\n')+'\r\n').encode('utf-8-sig')


def add(z, files, index, private=(), expected=None):
    """Don't follow links or include local auth/material from a developer checkout."""
    used = {s.casefold() for s in index}
    report = 0
    total = 0
    ordered = sorted(files, key=lambda k: (k.startswith('app/local/tts/'), k))
    for name in ordered:
        src = files[name]
        safe_path(name)
        if name.casefold() in used:
            raise ValueError('大小写冲突 '+name)
        used.add(name.casefold())
        generated = isinstance(src, bytes)
        size = len(src) if generated else src.stat().st_size
        key = ROOT + name
        info = zipfile.ZipInfo(key, (2020, 1, 1, 0, 0, 0))
        info.create_system = 0
        info.external_attr = 0x20
        info.compress_type = zipfile.ZIP_DEFLATED
        info.file_size = size
        info._compresslevel = 1 if size > 1024 * 1024 else 6
        sha = hashlib.sha256()
        written = 0
        upstream_help = (name == 'app/local/tts/lib/b/huggingface_hub/commands/scan_cache.py'
                         and not generated and hashlib.sha256(src.read_bytes()).hexdigest() == EXAMPLE_DIGEST)
        with z.open(info, 'w', force_zip64=size >= 2**31 - 1) as dst:
            if generated:
                dst.write(src)
                sha.update(src)
                written = len(src)
            else:
                with src.open('rb') as f:
                    # The package builder uses a clean, isolated profile. Reject
                    # development paths left behind by wheel and npm installers.
                    tail = b''
                    while block := f.read(BUFFER):
                        if private and size < 128 * 1024**2 and not upstream_help:
                            both = tail + block
                            if any(needle in both for needle in private):
                                raise ValueError('发现本机构建路径 '+name)
                            tail = block[-256:]
                        sha.update(block)
                        dst.write(block)
                        written += len(block)
        if written != size:
            raise ValueError('构建时文件发生变化 '+name)
        digest = sha.hexdigest()
        if upstream_help and digest != EXAMPLE_DIGEST:
            raise ValueError('上游文件发生变化 '+name)
        if expected and name in expected and (size, digest) != expected[name]:
            raise ValueError('校验失败 '+name)
        index[name] = [size, digest]
        total += size
        if total // 10**9 != report:
            report = total // 10**9
            print(f'{total/1e9:.2f} GB, {len(index)} files', flush=True)


def model_hashes(stage):
    records = json.loads((stage/'scripts/setup/models.json').read_text('utf-8'))
    expected = {}
    for rec in records:
        repo = rec['repo']
        if repo in ('openbmb/VoxCPM2', 'alimpfard/breeze-tts-2-int4'):
            continue  # This portable build stages original Breeze and Irodori only.
        if repo == 'BreezeBlue/Breeze-TTS-2':
            sub = 'BreezeTTS-2/models/Breeze-TTS-2'
        else:
            if repo == 'Sony/SilentCipher':
                repo = repo.lower()
            sub = 'cache/hf/hub/models--'+repo.replace('/', '--')+'/snapshots/'+rec['revision']
        for row in rec['files']:
            expected['app/local/tts/'+sub+'/'+row['file']] = row['bytes'], row['sha256']
    return expected


def check_voices(stage, files, full):
    # A cached three-engine runtime includes lib/vi shared with Irodori.
    # Rebuild it from the stage rather than dropping files from its index.
    prefix = 'app/local/tts/'
    if not full:
        if any(f.startswith(prefix) for f in files):
            raise ValueError('轻量版不应包含配音环境')
        return {}
    legacy = tuple(prefix+p for p in ('voxcpm/', 'models/voxcpm2/', 'cache/hf/hub/models--openbmb--voxcpm2/',
                                      'lib/v/', 'lib/vi/'))
    if any(f.casefold().startswith(legacy) for f in files):
        raise ValueError('旧运行包包含 VoxCPM，请从干净的构建目录重新打包')
    for name in ENGINES.values():
        if any(prefix+name+'/.venv/Scripts/'+part not in files for part in ('python.exe', 'python312._pth')):
            raise ValueError('配音运行环境缺失 '+name)
    expected = model_hashes(stage)
    if set(expected) - set(files):
        raise ValueError('模型缺失 '+str(set(expected) - set(files)))
    weights = {f for f in expected if f.endswith('.safetensors')}
    if len(weights) != 4 or weights != {f for f in files if f.endswith('.safetensors')}:
        raise ValueError('配音模型文件不符')
    return expected


def prepare(build, partial, full):
    stage = build/'DragonBot'
    files = components(build, full)
    expected = check_voices(stage, files, full)
    profile = Path(os.environ['USERPROFILE'])
    private = [v.encode(enc) for path in (build.resolve(), profile)
               for v in (str(path), path.as_posix(), str(path).replace('\\', '\\\\'))
               for enc in ('utf-8', 'utf-16-le')]
    for name in files:
        safe_path(name)
    index = {}
    with zipfile.ZipFile(partial, 'x', allowZip64=True) as z:
        add(z, files, index, private, expected)
    print(partial.name, len(files), partial.stat().st_size, flush=True)
    return index
