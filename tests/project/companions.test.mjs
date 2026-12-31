import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import * as modules from 'node:module';
import {randomBytes} from 'node:crypto';
import {projectRoot} from '../../src/paths.mjs';
import {companionScope,openVault} from '../../src/memory/vault.mjs';

function storage(t){
  const root=mkdtempSync(join(tmpdir(),'companion-scope-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}));
  const key=randomBytes(32);
  const scope=(app,owner)=>companionScope(root,key,'astra',app,owner);
  const open=({app,owner})=>openVault(root,key,app,owner);
  return {root,key,scope,open};
}

function safeEnv() {
  const keep = /^(?:PATH|SystemRoot|ComSpec|windir|SystemDrive|PATHEXT|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|ProgramFiles(?:\(x86\))?|ProgramData|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|LANG|CUDA_PATH|CUDA_VISIBLE_DEVICES)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => keep.test(key)));
}

test('only the first verified QQ pair can inherit offline calls and preferences',t=>{
  const {root,key,scope,open}=storage(t);
  const local=scope();
  const history={version:2,notes:[],turns:[{user:'新月',assistant:'我看到了。'}],callMinutes:28};
  open(local).save(history);
  assert.throws(()=>scope('robot'));
  assert.throws(()=>scope(undefined,'private'));
  const pair=scope('robot','private');
  assert.deepEqual(pair,local);
  assert.deepEqual(open(pair).load(),history);
  assert.equal(open(scope('other','private')).load(),null);
  assert.equal(open(scope('robot','stranger')).load(),null);
  assert.deepEqual(scope(),local);
  assert.deepEqual(scope('robot','private'),local);
  assert.doesNotMatch(readFileSync(join(root,'companion-link.enc')).toString(),/robot|private|新月/);
  assert.throws(()=>companionScope(root,key,'other'));
  assert.throws(()=>companionScope(root,randomBytes(32),'astra','robot','private'));
});
test('existing QQ vaults retain their original identity, even if a local profile was started separately',t=>{
  const {scope,open}=storage(t);
  const prior={app:'old',owner:'existing'};
  const record={version:2,notes:[{text:'旧账号的记忆'}]};
  open(prior).save(record);
  assert.deepEqual(scope('old','existing'),prior);
  const local=scope();
  open(local).save({version:2,notes:[],callMinutes:29});
  assert.deepEqual(open(scope('old','existing')).load(),record);
  assert.equal(open(scope('new','someone')).load(),null);
  assert.equal(open(scope()).load().callMinutes,29);
});

test('Windows launches two simultaneous isolated bots, routes replies and survives rebinding or restarting only one',
  {skip:process.platform!=='win32'||!modules.registerHooks},t=>{
    const root=mkdtempSync(join(tmpdir(),'qq-workers-'));
    t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}));
    // One second of silent 8 kHz PCM. No recording or local TTS needed.
    const wave=Buffer.alloc(16044);
    wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);
    wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);
    wave.writeUInt32LE(8000,24);wave.writeUInt32LE(16000,28);
    wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(16000,40);
    writeFileSync(join(root,'demo.wav'),wave);
    const run=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',
      "& ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path -LiteralPath 'tests/support/offline-panel.ps1').Path)))"],{
        env:{...safeEnv(),LOCALAPPDATA:root,TEST_NODE:process.execPath},
        cwd:projectRoot,timeout:65000,windowsHide:true,encoding:'utf8'
      });
    const lastWait=run.stdout?.split(/\r?\n/).findLast(line=>line.startsWith('Wait-TestState '));
    assert.equal(run.status,0,[run.error?.message,lastWait,run.stderr].filter(Boolean).join('\n'));
    assert.equal(readFileSync(join(root,'first.reply'),'utf8'),'主賬號回信');
    assert.equal(readFileSync(join(root,'second.reply'),'utf8'),'小满回信');
    assert.equal(readFileSync(join(root,'subscriber.reply'),'utf8'),'一起去看海。');
    const rounds=[['chat','来聊布丁吧','布丁要凍一點。','我想加点焦糖。'],
      ['astra','布丁要冷藏吗','布丁要凍一點。',null],['whale','布丁配什么酱',null,'我想加点焦糖。'],
      ['again','今晚看星星吧','星星在雲後。','我等云散。']];
    for(const [tag,text,astra,whale] of rounds)for(const id of ['first','second']){
      const human={speaker:'群友1',text},msgId=tag+'-'+id;
      const expected=id==='first'?astra:whale;
      assert.equal(readFileSync(join(root,id+'.asks'),'utf8').includes(text),!!expected,msgId+' model request');
      if(!expected){
        assert.equal(existsSync(join(root,msgId+'.group')),false,msgId+' unexpected reply');
        continue;
      }
      const {target,content,groupInput}=JSON.parse(readFileSync(join(root,msgId+'.group'),'utf8'));
      assert.deepEqual(target,{scope:'group',targetId:'room-'+id,msgId});
      assert.equal(content,expected);
      assert.doesNotMatch(JSON.stringify(groupInput),/小满|岛上下雪了|你好呀|回信|同聊|guest-|room-/);
      assert.match(groupInput[0].content,id==='first'?/繁體/:/简体/);
      assert.deepEqual(JSON.parse(groupInput[1].content),id==='first'||!astra?[human]:[human,{speaker:'astra',text:astra}]);
    }
    const sealed=readFileSync(join(root,'AstraQQ','companions.dpapi'));
    assert.doesNotMatch(sealed.toString(),/primary|alternate|fixture:latest|小满/);
});
