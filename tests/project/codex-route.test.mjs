import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {codexHost,sshCodex,CodexSession,checkSubscription,subscriptionModels} from '../../src/subscription/codex.mjs';
import {proxyAction} from '../../src/subscription/proxy-check.mjs';

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'dragonbot-route-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const key of ['ASTRA_CODEX_ROUTE','SystemRoot','LOCALAPPDATA','HOME','USERPROFILE','HTTPS_PROXY']){
    const old=process.env[key];
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  delete process.env.ASTRA_CODEX_ROUTE;
  process.env.SystemRoot??=root;
  process.env.LOCALAPPDATA=process.env.HOME=process.env.USERPROFILE=root;
  const set=(name,value)=>writeFileSync(join(root,'codex-'+name+'.txt'),value);
  return {root,set};
}
test('new sessions read the selected host and reject broken remote settings',async t=>{
  const {root,set}=fixture(t);
  assert.equal(codexHost(root),'');
  set('route','remote');
  const fail=()=>assert.fail('unexpected launch');
  const client=new CodexSession({root,find:fail,launch:fail,proxyRoute:{}});
  await assert.rejects(client.start(),{subscription:'connection'});
  set('ssh','example; id');
  assert.throws(()=>codexHost(root),{subscription:'connection'});
  set('ssh','192.0.2.1\r\n');
  assert.equal(codexHost(root),'192.0.2.1');
  const probe=new CodexSession({root});
  assert.equal(probe.remote,true);
  set('route','local');
  assert.equal(probe.host,'192.0.2.1');
  assert.equal(codexHost(root),'');
  set('route','');
  assert.throws(()=>codexHost(root),{subscription:'connection'});
});
test('standalone route and destination accept Windows text files but reject corrupt or oversized settings',t=>{
  const {root,set}=fixture(t);
  for(const encode of [s=>s,s=>Buffer.from('\ufeff'+s),s=>Buffer.from('\ufeff'+s,'utf16le'),
    s=>Buffer.from('\ufeff'+s,'utf16le').swap16()]){
    set('route',encode('remote\r\n'));set('ssh',encode('user@server\r\n'));
    assert.equal(codexHost(root),'user@server');
  }
  for(const name of ['route','ssh']){
    set('route','remote');set('ssh','server');
    for(const bad of [Buffer.from([255,254,97]),Buffer.from([192,175]),' '.repeat(4096)+(name==='route'?'local':'server')]){
      set(name,bad);
      assert.throws(()=>codexHost(root),{subscription:'connection'});
    }
  }
});
test('desktop snapshots override changed files and a malformed route never chooses either transport',async t=>{
  const {root,set}=fixture(t);
  set('route','remote');set('ssh','other-server');
  process.env.ASTRA_CODEX_ROUTE='local';
  assert.equal(codexHost(root),'');
  process.env.ASTRA_CODEX_ROUTE='remote:me@selected';
  assert.equal(codexHost(root),'me@selected');
  set('ssh','third-server');
  assert.equal(codexHost(root),'me@selected');
  set('route','local');
  assert.equal(codexHost(root),'me@selected');
  let attempts=0;
  for(const route of ['invalid','',' local','remote','remote:','remote:-o','remote:x y','remote:a@b@c','remote:a\nb']){
    process.env.ASTRA_CODEX_ROUTE=route;
    const fail=()=>{attempts++;throw Error('unexpected launch');};
    assert.deepEqual(await checkSubscription({root,find:fail,launch:fail,proxyRoute:{}}),{ok:false,reason:'connection'});
  }
  assert.equal(attempts,0);
});

// Exercise start, catalog, thread and a test turn over in-memory stdio.
function mockSsh(t,fail=false){
  const {root,set}=fixture(t),runs=[];
  set('route','local');
  process.env.ASTRA_CODEX_ROUTE='remote:me@selected';
  process.env.HTTPS_PROXY='http://proxy.invalid:9999';
  let local=0;
  const find=()=>{local++;return 'local-codex';};
  const launch=(exe,args,options)=>{
    const calls=[];
    runs.push({exe,args,options,calls});
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()});
    child.stdin.on('finish',()=>{child.exitCode=0;child.stdout.end();child.emit('close');});
    child.stdin.on('data',data=>{
      const {id,method,params}=JSON.parse(data);calls.push({method,params});
      if(!id)return;
      if(fail){child.exitCode=255;child.emit('error',Error('private SSH diagnostic'));return;}
      const result={
        'account/read':{account:{type:'chatgpt'}},
        'config/read':{config:{model:'remote-model',model_context_window:64000}},
        'model/list':{data:[{model:'remote-model'}]},
        'thread/start':{thread:{id:'one',ephemeral:true},sandbox:{type:'readOnly'}}
      }[method]??{};
      child.stdout.write(JSON.stringify({id,result})+'\n');
      if(method==='turn/start')child.stdout.write(JSON.stringify({method:'turn/completed',params:{threadId:'one',
        turn:{status:'completed',items:[{type:'agentMessage',text:'OK'}]}}})+'\n');
    });
    return child;
  };
  t.after(()=>assert.equal(local,0));
  return {runs,options:{root,find,launch}};
}
test('model lookup and connection test both use the confirmed SSH target and remote working directory',async t=>{
  const {runs,options}=mockSsh(t);
  const catalog=await checkSubscription({...options,chatOnly:true});
  assert.equal(catalog.defaultModel,'remote-model');
  assert.equal(catalog.models[0].window,64000);
  const result=await proxyAction({action:'proxyTest',proxy:{mode:'off'}},options);
  assert.equal(result.ok,true);
  assert.equal(result.source,'ssh');
  assert.equal(runs.length,2);
  for(const {exe,args,options,calls} of runs){
    assert.equal(exe,join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe'));
    assert.equal(args.at(-2),'me@selected');
    assert.equal(options.shell,false);
    assert.equal(options.env.ASTRA_CODEX_ROUTE,undefined);
    assert.equal(options.env.HTTPS_PROXY,undefined);
    assert.equal(existsSync(options.cwd),false);
    const {cwd}=calls.find(c=>['config/read','thread/start'].includes(c.method)).params;
    assert.match(cwd,/^\/tmp\/dragonbot-[a-f0-9-]+\/empty$/);
    assert.ok(args.at(-1).includes('cd '+cwd));
  }
  assert.deepEqual(runs[1].calls.map(c=>c.method),['initialize','initialized','account/read','thread/start','turn/start']);
  const models=await subscriptionModels({remote:true,rpc:async()=>({data:[{model:'same-name'}]})},undefined,
    {cache:new Map([['same-name',{window:99999,efforts:['high']}]])});
  assert.equal(models[0].window,32768);
  assert.equal(models[0].efforts,undefined);
});
test('SSH startup failure reports a sanitized connection error and never falls back',async t=>{
  const {runs,options}=mockSsh(t,true);
  assert.deepEqual(await checkSubscription(options),{ok:false,reason:'connection'});
  assert.equal(runs.length,1);
  assert.equal(runs[0].args.at(-2),'me@selected');
});
test('a local process never receives the desktop-only route variable',async t=>{
  const {runs,options}=mockSsh(t);
  process.env.ASTRA_CODEX_ROUTE='local';
  const client=new CodexSession({...options,find:()=> 'fixture-codex',
    proxyRoute:{source:'off',env:{ASTRA_CODEX_ROUTE:'local'}}});
  try{await client.start();}finally{await client.close();}
  assert.equal(runs[0].exe,'fixture-codex');
  assert.equal(runs[0].options.env.ASTRA_CODEX_ROUTE,undefined);
});
test('SSH is noninteractive, checks known hosts and keeps Codex companion restrictions',()=>{
  const env={USERPROFILE:'home',SystemRoot:'windows'};
  const {args,cwd}=sshCodex('user@codex-host',env);
  assert.equal(args.at(-2),'user@codex-host');
  assert.ok(!args.at(-1).includes('user@codex-host'));
  assert.match(cwd,/^\/tmp\/dragonbot-[a-f0-9-]+\/empty$/);
  assert.ok(args.at(-1).includes('cd '+cwd));
  assert.notEqual(sshCodex('codex-host',env).cwd,cwd);
  for(const flag of ['BatchMode=yes','StrictHostKeyChecking=yes','ClearAllForwardings=yes','-T','-a'])
    assert.ok(args.includes(flag));
  for(const flag of ['--stdio','shell_tool=false','sandbox_mode="read-only"','approval_policy="never"'])
    assert.ok(args.at(-1).includes(flag));
  assert.throws(()=>sshCodex('-oProxyCommand=invalid',env));
  for(const host of ['host -v','host;id','user@-v','host/path','user@host@other','$(id)','host\nnext'])
    assert.throws(()=>sshCodex(host,env),{subscription:'connection'});
});
