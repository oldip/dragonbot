import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {projectRoot, promptFile} from '../../src/paths.mjs';
import {readVoicePaths} from '../../src/calls/voice-paths.mjs';
import {checkPath, checkText, collect} from '../../scripts/source.mjs';

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'astra 源码 '));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

test('The QQ bridge starts outside the repository and stops before login without a key', t => {
  const root = sandbox(t);
  const result = spawnSync(process.execPath, [join(projectRoot, 'src', 'bridge.mjs')], {
    cwd: root, windowsHide: true, timeout: 15000, encoding: 'utf8',
    env: {LOCALAPPDATA: root, SystemRoot: process.env.SystemRoot || '', TEMP: root, TMP: root},
    input: JSON.stringify({memoryKey: Buffer.alloc(32).toString('base64')}) + '\n'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {type: 'noKey'});
  assert.deepEqual(readdirSync(root), []);
});

test('Local prompt edits override only the corresponding public template', t => {
  const root = sandbox(t);
  const personal = join(root, 'local', 'prompts');
  mkdirSync(personal, {recursive: true});
  for (const name of ['人格设定.md', '语音人格.md']) {
    assert.equal(promptFile(name, root), join(root, 'prompts', name));
    writeFileSync(join(personal, name), '个人版');
    assert.equal(readFileSync(promptFile(name, root), 'utf8'), '个人版');
  }
});

test('Local voice paths have portable defaults and support an authorized reference and separate model root', t => {
  const root = sandbox(t);
  const settings = join(root, 'config.json');
  assert.deepEqual(readVoicePaths(root), {
    ttsHome: join(root, 'tts'), breezeStreaming: true, rvcHome: join(root, 'rvc'), rvcWeights: 'voice.pth', referenceSha256: ''
  });
  writeFileSync(settings, '\uFEFF' + JSON.stringify({
    ttsHome: '我的 TTS', rvcHome: join(root, 'RVC'), rvcWeights: '示例 1.pth', referenceSha256: 'A'.repeat(64)
  }));
  assert.deepEqual(readVoicePaths(root), {
    ttsHome: join(root, '我的 TTS'), breezeStreaming: true, rvcHome: join(root, 'RVC'), rvcWeights: '示例 1.pth', referenceSha256: 'a'.repeat(64)
  });
  const pair={rvcWeights:'[JP] 1 (test).pth',rvcIndex:'[JP] 1 (test).index',rvcIndexRate:65};
  writeFileSync(settings, JSON.stringify(pair));
  assert.deepEqual(readVoicePaths(root),{ttsHome:join(root,'tts'),breezeStreaming:true,rvcHome:join(root,'rvc'),referenceSha256:'',...pair});
  for (const option of [null, [], {ttsHome: 3}, {rvcWeights: '../other.pth'}, {rvcWeights: 'voice.exe'},
                       {rvcWeights:'PRN.pth'}, {rvcIndex:'x.cmd'}, {rvcIndex:'dir/x.index'}, {rvcIndex:'COM2.index'},
                       {rvcIndexRate:'0.5'}, {rvcIndexRate:0.5}, {rvcIndexRate:101}, {rvcIndexRate:-1},
                       {rvcWeights: 'dir\\file.pth'}, {referenceSha256: 'abc'}]) {
    writeFileSync(settings, JSON.stringify(option));
    assert.ok(readVoicePaths(root).error);
  }
  writeFileSync(settings, '{');
  assert.ok(readVoicePaths(root).error);
});

test('Export never accepts a personal directory, binary model, login file or credentials', () => {
  for (const path of ['.env', 'local/config.json', 'src/../README.md', 'docs/../x.md', 'assets/voice.wav',
                      'scripts/config.json', 'src/node_modules/code.js', 'voice/a.pth', 'web/pass.dpapi']) {
    assert.throws(() => checkPath(path));
  }
  for (const text of ['sk-' + 'z'.repeat(32), 'appSecret=' + 'z'.repeat(48),
                      'C:' + '\\Users\\private\\Desktop', '-----BEGIN ' + 'PRIVATE KEY-----']) {
    assert.throws(() => checkText('example.md', text), error => !error.message.includes(text));
  }
});

test('Source export uses the explicit manifest even without a Git checkout', t => {
  const root = sandbox(t);
  const manifest = 'scripts/source-files.json';
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, manifest), JSON.stringify([manifest, 'README.md']));
  writeFileSync(join(root, 'README.md'), '示例');
  writeFileSync(join(root, '.env'), 'hidden');
  writeFileSync(join(root, 'scripts', 'extra.mjs'), 'hidden');
  assert.deepEqual([...collect(root).keys()], [manifest, 'README.md']);
  writeFileSync(join(root, manifest), JSON.stringify([manifest, 'README.md', '.env']));
  assert.throws(() => collect(root));
});

test('Git source checks exclude only the exact CI workflow from the release', t => {
  const root = sandbox(t);
  const git = spawnSync('git', ['init', '--quiet'], {cwd: root, windowsHide: true});
  if (git.error?.code === 'ENOENT') return t.skip('Git unavailable');
  assert.equal(git.status, 0);
  const manifest = 'scripts/source-files.json', workflow = '.github/workflows/test.yml';
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, '.github/workflows'), {recursive: true});
  writeFileSync(join(root, manifest), JSON.stringify([manifest]));
  writeFileSync(join(root, workflow), 'CI only');
  assert.deepEqual([...collect(root).keys()], [manifest]);
  for (const extra of ['.github/workflows/test.yaml', '.github/other.md', 'bug和更新.md']) {
    writeFileSync(join(root, extra), 'private');
    assert.throws(() => collect(root), err => err.message.includes(extra));
    rmSync(join(root, extra));
  }
  writeFileSync(join(root, manifest), JSON.stringify([manifest, workflow]));
  assert.throws(() => collect(root), /不允许导出/);
});
