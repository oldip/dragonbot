import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {basename, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectRoot,silverDragon,blueWhale} from '../src/paths.mjs';

// Repository metadata, never a valid manifest entry or installed file.
export const ciWorkflow = '.github/workflows/test.yml';
const allowedRoots = new Set([
  '.gitattributes', '.gitignore', 'README.md', 'LICENSE', 'config.example.json',
  'package.json', 'package-lock.json', '安装环境.cmd', '启动 DragonBot.cmd', '更新 DragonBot.cmd'
]);
const allowedFolders = new Set([
  'assets', 'desktop', 'docs', 'prompts', 'scripts', 'skills', 'src', 'tests', 'voice', 'web'
]);
// Only these reviewed assets may leave the machine. A private replacement
// with the same filename must not silently end up in the archive.
const voices = new Map([silverDragon,blueWhale].map(clip=>[clip.asset,clip]));
const assets = new Map([
  ...Array.from(voices,([name,clip])=>[name,clip.sha256]),
  ['assets/astra.ico', '2bd958be31cd3c9fdb1ce924356b41749a1d91fef29f89e3218cbf86bdec4c66'],
  ['docs/images/panel.png', '2a7fb1326ac638c86da38b521c23019d4c1df4e109230d2ab869bc10660eb17d'],
  ['docs/images/call-desktop.jpg', '74124a9f7023437de6111e9066348345570cc77218f70ff6d1bdc30ace29493a'],
  ['docs/images/call-phone.jpg', '9e831b0a82ebc1698f4f726295f15010fc1820b19ff819123e458ac37bbb8a49']
]);

export function checkPath(path) {
  if (typeof path !== 'string') throw Error('清单中存在非字符串路径');
  if (allowedRoots.has(path)) return;
  const parts = path.split('/');
  if (!allowedFolders.has(parts[0]) || parts.length < 2 ||
      parts.some(p => !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(p) ||
        /^(?:node_modules|local|dist|__pycache__|cache|logs|models|data|recordings)$/i.test(p)) ||
      !(assets.has(path) || path === 'src/memory/engine/BGE-LICENSE.txt' ||
        path === 'voice/style-presets.json' || path === 'scripts/source-files.json' || /^scripts\/setup\/(?:models\.json|asr-lock\.json|pypi-files\.json|requirements-(?:zh|ja|breeze)\.txt)$/.test(path) ||
        /^src\/memory\/engine\/package(?:-lock)?\.json$/.test(path) ||
        /\.(?:md|mjs|js|html|css|py|ps1|xaml)$/.test(path))) {
    throw Error('不允许导出的路径 ' + path);
  }
}

const suspicious = [
  [/\bsk-[A-Za-z0-9_-]{24,}|\b(?:gh[pousr]_|github_pat_)[\w-]{24,}/, '访问密钥'],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, '私钥'],
  [/\b(?:appSecret|SESSDATA|api[_-]?key|access[_-]?token|refresh[_-]?token)["']?\s*[:=]\s*["']?[\w%+-]{24,}/i, '登录凭据'],
  [/\b(?:bili_jct|DedeUserID__ckMd5)\s*=\s*[a-f0-9]{32}\b/i, '登录凭据'],
  [/\bwxid_[\w-]{7,}|[A-Z]:[\\/]+Users[\\/]+(?!example(?:[\\/]|$))[^\\/]+[\\/]/i, '个人目录或账号'],
  [/\/(?:#|%23)[0-9a-f]{48}\b/i, '通话邀请'],
  [/\beyJ[a-z0-9+/]{100,}={0,2}/i, '隧道令牌或登录凭据']
];

export function checkText(path, text) {
  if (text.includes('\0') || text.includes('\uFFFD')) throw Error('请检查文本编码 ' + path);
  const lines = text.split(/\r?\n/);
  for (const [pattern, kind] of suspicious) {
    const number = lines.findIndex(s => pattern.test(s)) + 1;
    if (number) throw Error(path + ' 第 ' + number + ' 行疑似包含' + kind);
  }
}

// Fail on a symlink anywhere in the relative path, including NTFS junctions.
function readSource(root, path) {
  checkPath(path);
  let file = root;
  for (const part of path.split('/')) {
    file = join(file, part);
    if (lstatSync(file).isSymbolicLink()) throw Error('请先移除链接或目录联接 ' + path);
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || (voices.has(path) ? stat.size!==voices.get(path).size : stat.size > 1024 * 1024))
    throw Error('异常的文件或体积 ' + path);
  const bytes = readFileSync(file);
  if (assets.has(path)) {
    if (createHash('sha256').update(bytes).digest('hex') !== assets.get(path)) throw Error('请重新审查改动后的资源 ' + path);
  } else {
    checkText(path, bytes.toString('utf8'));
  }
  return bytes;
}

// Explorer may have a different PATH from the development terminal.
export function gitExecutable(root = projectRoot) {
  const pin = join(root, 'local', 'git-path.txt');
  if (process.platform === 'win32' && existsSync(pin)) {
    const exe = readFileSync(pin, 'utf8').replace(/^\uFEFF/, '').trim();
    if (isAbsolute(exe) && basename(exe).toLowerCase() === 'git.exe' && existsSync(exe)) return exe;
  }
  return 'git';
}

export function collect(root = projectRoot) {
  const manifest = 'scripts/source-files.json';
  const paths = JSON.parse(readSource(root, manifest).toString('utf8'));
  if (!Array.isArray(paths) || !paths.includes(manifest) ||
      new Set(paths.map(s => s.toLowerCase())).size !== paths.length) throw Error('发布清单缺失或含有重复项');
  const files = new Map();
  for (const path of paths) files.set(path, readSource(root, path));
  if (existsSync(join(root, '.git'))) {
    const listing = execFileSync(gitExecutable(root), ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {cwd: root, encoding: 'utf8', windowsHide: true});
    const visible = new Set(listing.split('\0').filter(Boolean));
    visible.delete(ciWorkflow);
    for (const name of visible) if (!files.has(name)) throw Error('Git 可见但不在发布清单中，先检查 ' + name);
    for (const name of files.keys()) if (!visible.has(name)) throw Error('Git 未包含清单中的文件 ' + name);
  }
  return files;
}

async function run() {
  const files = collect();
  console.log('源码清单检查通过，共 ' + files.size + ' 个文件。');
  if (!process.argv.includes('--zip')) return;

  const {zipSync, unzipSync} = await import('fflate');
  // Only include the exact bytes just checked. Ignore all other files even in
  // a checkout without Git metadata. Stable entry times make builds repeatable.
  const archive = zipSync(Object.fromEntries([...files].map(([name, data]) => ['Astra/' + name, data])),
    {level: 9, mtime: new Date(2000, 0, 1)});
  const unpacked = unzipSync(archive);
  if (Object.keys(unpacked).length !== files.size) throw Error('压缩包文件数不符');
  for (const [name, data] of files) {
    if (!data.equals(unpacked['Astra/' + name])) throw Error('压缩包内容不符 ' + name);
  }
  const dist = join(projectRoot, 'dist');
  mkdirSync(dist, {recursive: true});
  if (lstatSync(dist).isSymbolicLink()) throw Error('dist 不允许是链接');
  const target = join(dist, 'Astra-source.zip');
  const previous = lstatSync(target, {throwIfNoEntry: false});
  if (previous && (!previous.isFile() || previous.nlink > 1)) throw Error('输出文件异常');
  writeFileSync(target, archive);
  console.log('已生成 dist/Astra-source.zip');
  console.log('SHA-256 ' + createHash('sha256').update(archive).digest('hex'));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
