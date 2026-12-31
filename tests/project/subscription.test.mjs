import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {readFileSync,existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {spawnSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {projectRoot} from '../../src/paths.mjs';
import {createAuxReactions} from '../../src/calls/aux-reaction.mjs';
import {reactionFeed} from '../../src/calls/reply-cues.mjs';
import {parseCompanion,installCompanion,chatLabel,contextPolicy} from '../../src/companion.mjs';
import {subscriptionBudget,subscriptionOptions} from '../../src/subscription/options.mjs';
import {threshold} from '../../src/memory/context.mjs';
import {createProvider,subscriptionProvider,forCall,inSubscriptionCall,request} from '../../src/chat/provider.mjs';
import {captionMenu,sightPolicy} from '../../src/calls/call-options.mjs';
import {CodexSession,classify,cleanEnvironment,checkSubscription,subscriptionModels} from '../../src/subscription/codex.mjs';
import {textTurn,subscriptionText,describeFrame} from '../../src/subscription/text.mjs';
import {liveCaption} from '../../src/chat/model.mjs';
import {connectSubscription,subscriptionSight,voiceSetup} from '../../src/subscription/voice.mjs';
import {createCalls} from '../../src/calls/live.mjs';
import {liveConversation} from '../../src/calls/live-japanese.mjs';
import {nativeMenu} from '../../src/calls/native-voice.mjs';

const token=()=>randomBytes(24).toString('hex');
const picture='data:image/jpeg;base64,/9j/2Q==';
const payload={input:[
  {role:'developer',content:'测试角色'},
  {role:'user',content:'上次吃了火锅。'},{role:'assistant',content:'番茄锅！'},
  {role:'user',content:[{type:'input_text',text:'我发了什么？'},{type:'input_image',image_url:picture}]}
],text:{format:{type:'json_schema',schema:{type:'object',required:['out'],properties:{out:{type:'string'}},additionalProperties:false}}}};
installCompanion({chatSource:'api',callSource:'subscription',name:'雪团',personality:'银龙，爱开玩笑。',
  subscriptionChatModel:'chat-choice',subscriptionCallModel:'call-choice',subscriptionCallEffort:'medium'});
test('existing profiles stay on API and choosing one subscription does not redirect another task',async()=>{
  const old=parseCompanion();
  assert.equal(old.chatSource,'api');assert.equal(old.callSource,'api');
  assert.equal(old.subscriptionChatModel,'');assert.equal(old.subscriptionCallModel,'');
  assert.equal(old.apiChatEffort,'');assert.equal(old.apiCallEffort,'');
  assert.equal(old.subscriptionChatEffort,'low');assert.equal(old.subscriptionCallEffort,'low');
  assert.equal(old.subscriptionWindow,0);
  for(const field of ['subscriptionChatEffort','subscriptionCallEffort','apiChatEffort','apiCallEffort'])
    for(const value of [null,'wrong','medium\n',[],1])assert.throws(()=>parseCompanion({[field]:value}));
  assert.throws(()=>parseCompanion({apiCallEffort:'persistent'}));
  for(const subscriptionWindow of [1,'8192',8191,-1,2000001,20000.1,null])assert.throws(()=>parseCompanion({subscriptionWindow}));
  for(const field of ['subscriptionChatModel','subscriptionCallModel'])
    for(const bad of [null,'bad model','id\nvalue',{},'x'.repeat(181)])assert.throws(()=>parseCompanion({[field]:bad}));
  assert.ok(captionMenu(old).length>1);
  assert.throws(()=>parseCompanion({callSource:'automatic'}));
  assert.throws(()=>parseCompanion({chatSource:null}));
  const chat=parseCompanion({chatSource:'subscription'});
  assert.equal(chatLabel(chat),'ChatGPT 订阅');
  assert.equal(chat.callSource,'api');
  assert.equal(contextPolicy(chat).estimated,true);
  assert.equal(contextPolicy({...chat,window:2000000}).window,32768);
  const keyless=createProvider({...old,callSource:'subscription'},'',()=>assert.fail('no chat key'));
  await assert.rejects(keyless('',payload),{missingChatKey:true});
  const subscription=createProvider(chat,'unused',()=>assert.fail('paid request'));
  assert.ok((await subscription('',payload,{count:true})).input_tokens>=1600);
  assert.ok((await subscriptionProvider('',payload,{count:true})).input_tokens>=1600);
  assert.deepEqual(captionMenu({callSource:'subscription'}).map(v=>v.id),['subscription:gpt-6-luna']);
  const pause=Promise.withResolvers();
  const call=forCall(async()=>{await pause.promise;return inSubscriptionCall();})();
  assert.equal(inSubscriptionCall(),false);
  pause.resolve();
  assert.equal(await call,true);
  assert.equal(inSubscriptionCall(),false);
});
test('QQ budget follows the subscription selection, with an independent manual ceiling and a safe offline default',()=>{
  const profile=parseCompanion({chatSource:'subscription',window:1200000});
  const catalog={defaultModel:'gpt-6.3-astra',models:[
    {id:'gpt-6.3-astra',...subscriptionOptions('gpt-6.3-astra')},
    {id:'new',...subscriptionOptions('new',{contextWindow:410000,maxContextWindow:650000})},
    {id:'custom',...subscriptionOptions('custom',{}, {window:150000,maxWindow:235000},200000)}
  ]};
  const policy=contextPolicy(profile,catalog);
  assert.equal(policy.window,272000);assert.equal(threshold(policy),223040);
  assert.equal(contextPolicy({...profile,subscriptionChatModel:'gpt-6.1-terra'}).window,500000);
  assert.equal(contextPolicy({...profile,subscriptionChatModel:'new'},catalog).window,410000);
  assert.equal(contextPolicy({...profile,subscriptionChatModel:'custom'},catalog).window,200000);
  assert.equal(contextPolicy({...profile,subscriptionChatModel:'missing'},catalog).window,32768);
  assert.equal(contextPolicy({...profile,chatSource:'api',subscriptionWindow:8192},catalog).window,1200000);
  for(const [budget,window,override] of [[0,272000,0],[8192,8192,0],[128000,128000,0],[300000,300000,300000],[900000,872000,872000]]){
    const draft={...profile,subscriptionWindow:budget};
    assert.deepEqual(subscriptionBudget(draft,catalog),{window,override});
    assert.equal(contextPolicy(draft,catalog).window,window);
  }
  assert.equal(subscriptionOptions('new',{contextWindow:65536,maxContextWindow:131072},{window:31000},190000).window,131072);
});
test('subscription input keeps role boundaries, preserves pictures and rejects remote tool handoffs',()=>{
  const {input,outputSchema,developer}=textTurn(payload);
  assert.match(developer,/测试角色/);
  assert.doesNotMatch(developer,/火锅/);
  assert.deepEqual(JSON.parse(input[0].text).map(m=>m.role),['user','assistant','user']);
  assert.deepEqual(input[1],{type:'image',url:picture});
  assert.deepEqual(outputSchema,payload.text.format.schema);
  assert.throws(()=>textTurn({...payload,tools:[{type:'web_search'}]}),{subscription:'unsupported'});
  assert.throws(()=>textTurn({input:[{role:'user',content:[{type:'input_image',image_url:'https://example.org/file.jpg'}]}]}),{subscription:'image'});
});
test('only the logged-in ChatGPT account is accepted, login check starts no turns and secrets are not inherited',async()=>{
  assert.deepEqual(cleanEnvironment({PATH:'dir',OPENAI_API_KEY:'x',CODEX_API_KEY:'x',CODEX_HOME:'x',NODE_OPTIONS:'x',
    OPENAI_BASE_URL:'x',CODEX_ACCESS_TOKEN:'x',QQ_SECRET:'x',ASTRA_QQ_LOCAL:'x'}),{PATH:'dir'});
  const origin=classify(Error('expired refresh token: personal-value'));
  assert.equal(origin.subscription,'login');assert.doesNotMatch(origin.message,/personal-value/);
  for(const [kind,expected] of [['apiKey',false],['chatgpt',true]]){
    const calls=[];
    let root;
    const result=await checkSubscription({find:async()=>'/test-only',launch:(exe,args,opts)=>{
      assert.ok(args.includes('--forced-login-method'));assert.ok(args.includes('chatgpt'));
      assert.equal(opts.shell,false);assert.equal(opts.windowsHide,true);
      assert.ok(args.includes('features.shell_tool=false'));
      root=opts.cwd;
      const p=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough()});
      p.stdin.on('data',data=>{
        const m=JSON.parse(data);calls.push(m.method);if(!m.id)return;
        const result=m.method==='account/read'?{account:{type:kind}}:m.method.endsWith('/listVoices')?{voices:{v3:['voice']}}:
          m.method==='config/read'?{config:{model:'chat-a',model_context_window:64000,metadata:'omit-me'}}:
          m.method==='model/list'?{data:[{id:'example',model:'chat-a',displayName:'Model A',inputModalities:['text','image'],
            contextWindow:32000,maxContextWindow:80000,supportedReasoningEfforts:[{reasoningEffort:'high',description:'private'},'low','bogus']}]}:{};
        p.stdout.write(JSON.stringify({id:m.id,result})+'\n');
      });
      p.stdin.on('finish',()=>{p.exitCode=0;p.stdout.end();p.emit('close');});
      return p;
    }});
    assert.equal(result.ok,expected);assert.equal(existsSync(root),false);
    if(expected){
      assert.equal(result.realtime,true);
      assert.equal(result.defaultModel,'chat-a');
      assert.deepEqual(result.models,[{id:'chat-a',label:'Model A',images:true,window:64000,maxWindow:80000,efforts:['low','high']}]);
      assert.doesNotMatch(JSON.stringify(result),/omit-me|private/);
    }else{
      assert.equal(result.reason,'login');assert.ok(!calls.includes('model/list'));
    }
    assert.ok(!calls.includes('thread/start'));assert.ok(!calls.includes('turn/start'));
  }
});
test('subscription picker follows cursors, ignores hidden and non-chat models and only returns model metadata',async()=>{
  const seen=[];
  const models=await subscriptionModels({rpc:async(method,params)=>{
    assert.equal(method,'model/list');
    assert.equal(params.includeHidden,false);assert.equal(params.modelProvider,'openai');
    seen.push(params.cursor);
    return params.cursor?{data:[{id:'one'},{id:'two',inputModalities:['text']},{model:'a b'}]}:
      {nextCursor:'next',data:[
        {model:'one',id:'picker-only',displayName:'Model One',inputModalities:['text','image'],description:'ignored'},
        {model:'not-visible',hidden:true},{model:'voice',inputModalities:['audio']},null
      ]};
  }},undefined,{cache:new Map([['one',{window:350000,maxWindow:450000,efforts:['medium']}]])});
  assert.deepEqual(seen,[undefined,'next']);
  assert.deepEqual(models,[{id:'one',label:'Model One',images:true,window:350000,maxWindow:450000,efforts:['medium']},
    {id:'two',label:'two',images:false,window:32768,maxWindow:2000000,estimated:true}]);
  await assert.rejects(subscriptionModels({rpc:async()=>({data:[],nextCursor:'loop'})}),{subscription:'unsupported'});
});
test('thread accepts only the pinned text model, and defaults and realtime do not override model',async()=>{
  const session=new CodexSession(),observed=[];
  session.rpc=async(method,params)=>{
    assert.equal(method,'thread/start');
    assert.equal(params.allowProviderModelFallback,false);
    observed.push(params);
    return {model:'allowed',thread:{ephemeral:true,id:'local',modelProvider:'openai'},sandbox:{type:'readOnly'}};
  };
  await session.thread({});
  await session.thread({voice:true});
  await session.thread({model:'allowed'});
  await assert.rejects(session.thread({model:'substituted'}),{subscription:'model'});
  await assert.rejects(session.thread({voice:true,model:'not-a-voice'}),{subscription:'model'});
  assert.equal(observed.length,4);
  assert.equal('model' in observed[0],false);assert.equal('model' in observed[1],false);
  assert.equal(observed[2].model,'allowed');
  assert.ok(!observed[1].config);
  await assert.rejects(session.thread({voice:true,effort:'low'}),{subscription:'unsupported'});
  await assert.rejects(session.thread({voice:true,window:12000}),{subscription:'unsupported'});
  await session.thread({model:'allowed',effort:'medium',window:400000});
  assert.deepEqual(observed.at(-1).config,{model_context_window:400000,model_reasoning_effort:'medium'});
  session.rpc=async()=>({model:'allowed',reasoningEffort:'low',thread:{ephemeral:true,id:'local'},sandbox:{type:'readOnly'}});
  await assert.rejects(session.thread({model:'allowed',effort:'high'}),{subscription:'unsupported'});
  assert.equal(classify(Error('unknown model requested')).subscription,'model');
});
class Client extends EventEmitter{
  calls=[];
  async start(s){s.throwIfAborted();}
  async thread(opts){this.options=opts;this.threadId='mock';}
  async rpc(method,args){
    this.calls.push([method,args]);
    if(method==='thread/realtime/start')this.notify('sdp',{sdp:'v=0\r\nm=audio 9'});
    if(method==='turn/start')this.respond?.();
    return {};
  }
  notify(event,a){this.emit('notice','thread/realtime/'+event,a);}
  async close(){this.closed=true;}
}
test('concurrent QQ, captions, delegations and vision use their respective choices, independent of the paid payload',async t=>{
  const modelByTask=new Map(),effortByTask=new Map();
  t.mock.method(CodexSession.prototype,'start',async function(){this.threadId='offline';});
  t.mock.method(CodexSession.prototype,'rpc',async function(method,params){
    if(method==='thread/start'){
      this.selected=params.model;
      this.config=params.config;
      return {model:params.model,thread:{ephemeral:true,id:'offline'},sandbox:{type:'readOnly'}};
    }
    assert.equal(method,'turn/start');
    const text=params.input[0].text;
    const task=params.input.length>1?'frame':text.includes('ありがとう')?'subtitle':text.includes('从前')?'delegate':'qq';
    if(task==='frame'){
      assert.equal(params.input.filter(p=>p.type==='image').length,1);
      const part=JSON.parse(text).at(-1);
      assert.equal(part.role,'user');
      assert.deepEqual(JSON.parse(part.text.split('\n').at(-1)),{
        recent:[{user:'看我的伞。',assistant:'我看着呢。'}],currentUser:'现在呢？',previous:'刚才是红色的。'});
    }
    modelByTask.set(task,this.selected);
    assert.equal(params.effort,this.config.model_reasoning_effort);
    effortByTask.set(task,[params.effort,this.config.model_context_window]);
    this.emit('notice','turn/completed',{turn:{status:'completed',items:[{type:'agentMessage',text:'{"out":"谢谢","scene":"蓝伞"}'}]}});
    return {};
  });
  const chat=createProvider(parseCompanion({chatSource:'subscription',subscriptionChatModel:'qq-choice',
    subscriptionChatEffort:'high',subscriptionWindow:450000}),'',()=>assert.fail('API'),
    {models:[{id:'qq-choice',window:250000,maxWindow:500000}]});
  await Promise.all([
    chat('',{input:'你好',model:'old-api-model'}),
    forCall(async()=>{await wait(1);return request('',{input:'从前',model:'old-api-model'});})(),
    liveCaption('','ありがとう',{captionModel:'gpt-6.1-terra'}),
    describeFrame('/9j/2Q==',true,AbortSignal.timeout(800),{
      recent:[{user:'看我的伞。',assistant:'我看着呢。'}],currentUser:'现在呢？',previous:'刚才是红色的。'})
  ]);
  assert.deepEqual(Object.fromEntries(modelByTask),{qq:'qq-choice',delegate:'call-choice',subtitle:'call-choice',frame:'call-choice'});
  assert.deepEqual(Object.fromEntries(effortByTask),{qq:['high',450000],delegate:['medium',undefined],
    subtitle:['medium',undefined],frame:['medium',undefined]});
  const choice=captionMenu({callSource:'subscription'}).find(c=>c.isDefault);
  await liveCaption('','ありがとう',{captionModel:choice.id,translator:choice.translator});
  assert.equal(modelByTask.get('subtitle'),'gpt-6-luna');
  assert.deepEqual(effortByTask.get('subtitle'),['low',undefined]);
  await createProvider(parseCompanion({chatSource:'subscription'}))('',{input:'你好',model:'old-api-model'});
  assert.equal(modelByTask.get('qq'),undefined);
  assert.deepEqual(effortByTask.get('qq'),['low',undefined]);
});
test('structured replies, metering, cancellation and quota errors close the isolated thread without retries',async()=>{
  for(const kind of ['ok','cancel','quota','format']){
    const client=new Client(),ctrl=new AbortController();
    client.respond=()=>{
      client.emit('notice','turn/started',{turn:{id:'x'}});
      if(kind==='cancel')return ctrl.abort();
      if(kind==='quota')return client.emit('notice','error',{error:{codexErrorInfo:'usageLimitExceeded'}});
      client.emit('notice','thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:120,inputTokens:100,cachedInputTokens:80}}});
      client.emit('notice','item/completed',{item:{type:'agentMessage',text:kind==='format'?'bad':'{"out":"回来了"}'}});
      client.emit('notice','turn/completed',{turn:{status:'completed'}});
    };
    const task=subscriptionText(payload,{client,signal:ctrl.signal});
    if(kind==='ok'){
      const result=await task;
      assert.equal(JSON.parse(result.output[0].content[0].text).out,'回来了');
      assert.equal(result.usage.total_tokens,120);
    }else if(kind==='cancel')await assert.rejects(task,{name:'AbortError'});
    else await assert.rejects(task,{subscription:kind});
    assert.ok(client.closed);assert.equal(client.calls.filter(([m])=>m==='turn/start').length,1);
    assert.equal(client.calls.some(([m])=>m==='turn/interrupt'),kind==='cancel');
  }
});
test('speech uses the selected companion and only commits actual two-sided turns when enabled',async()=>{
  const context={turns:[{user:'捡到小猫了。',assistant:'叫什么？'}],notes:[{text:'小猫叫芝麻。'}]};
  for(const remember of [true,false]){
    let time=30;
    const client=new Client(),ctrl=new AbortController(),finished=Promise.withResolvers();
    const seen=[],choices=createAuxReactions({},'full');
    const faces=reactionFeed({choices,signal:ctrl.signal,judge:async (side,text)=>seen.push([side===choices.input?'heard':'said',text])});
    const live=await connectSubscription({sdp:'offer',client,remember,signal:ctrl.signal,context,onClosed:finished.resolve,now:()=>time,faces});
    assert.ok(client.options.voice);assert.match(client.options.base,/雪团/);
    const setup=client.calls[0][1];
    assert.match(JSON.stringify(setup.initialItems),/芝麻/);
    assert.equal(setup.includeStartupContext,false);assert.equal(setup.transport.type,'webrtc');
    assert.equal(live.reactions,false);
    const say=(role,delta)=>{time+=160;client.notify('transcript/delta',{role,delta});};
    client.emit('notice','turn/started',{turn:{id:'task'}});
    assert.ok(client.calls.some(([m,a])=>m==='turn/interrupt'&&a.turnId==='task'));
    say('user','今天想吃');say('user','什么？');client.notify('transcript/done',{role:'user',text:'今天想吃什么？'});
    say('assistant','吃火锅');say('assistant','怎么样？');client.notify('transcript/done',{role:'assistant',text:'吃火锅怎么样？'});
    await Promise.resolve();
    assert.deepEqual(seen,[['heard','今天想吃什么？'],['said','吃火锅怎么样？']]);
    assert.equal(await live.topic({id:token()}),false);
    time+=8000;assert.equal(await live.topic({id:token(),text:'do not relay'}),true);
    assert.doesNotMatch(client.calls.at(-1)[1].text,/do not relay/);
    assert.equal(await live.topic({id:token()}),false);
    ctrl.abort();live.close();
    const {turns,graceful}=await finished.promise;
    assert.ok(graceful);assert.ok(client.closed);
    assert.deepEqual(turns,remember?[{user:'今天想吃什么？',assistant:'吃火锅怎么样？'}]:[]);
    assert.equal(await live.topic({id:token()}),false);
  }
  assert.match(voiceSetup(context,{kind:'live-ja'}).prompt,/日本語/);
  assert.match(voiceSetup(context,{kind:'live-zh'}).prompt,/普通话/);
});
test('subscription sight uses three in-call exchanges, current speech and only the same source’s last successful scene',async()=>{
  for(const remember of [true,false]){
    let time=0;
    const client=new Client(),ctrl=new AbortController(),done=Promise.withResolvers(),frames=[];
    const call=await connectSubscription({client,signal:ctrl.signal,sdp:'offer',remember,onClosed:done.resolve,now:()=>time,
      context:{turns:[{user:'私聊的番茄',assistant:'没给视觉'}],notes:[{text:'长期记忆里的芝麻'}]},
      describe:async(_image,screen,signal,scene)=>{
        assert.ok(!signal.aborted);
        frames.push(scene);
        if(frames.length===2)throw Error('temporary');
        return screen?'旧书在桌上。':'圆片在左边。';
      }});
    const say=(role,...parts)=>{
      time+=1550;
      for(const delta of parts){time+=80;client.notify('transcript/delta',{role,delta});}
      client.notify('transcript/done',{role,text:parts.join('')});
    };
    const snap=version=>{time+=16000;return call.sight.frame({version,ticket:token(),packet:{}},{openImage:async()=>'frame'});};
    say('user','第一轮过期了。');say('assistant','过期回答');
    say('user','我给你变个魔术。');say('assistant','让我','看看。');
    say('user','我们叫它','小月亮。');say('assistant','蓝色圆片对吧？');
    say('user','对。');say('assistant','我盯着呢。');
    say('user','现在小月亮','在哪儿？');
    assert.ok(call.sight.setView({on:true,version:1}));
    assert.ok(await snap(1));
    assert.deepEqual(frames[0],{recent:[
      {user:'我给你变个魔术。',assistant:'让我看看。'},
      {user:'我们叫它小月亮。',assistant:'蓝色圆片对吧？'},
      {user:'对。',assistant:'我盯着呢。'}],currentUser:'现在小月亮在哪儿？',previous:''});
    assert.equal(await snap(1),false);
    assert.ok(await snap(1));assert.equal(frames[2].previous,'圆片在左边。');
    say('assistant','它跑到桌边了。');
    say('user','验证码是','123456');say('assistant','这句也别传。');
    say('user','我翻开了什么书？');
    assert.ok(call.sight.setView({on:true,version:2,screen:true}));
    assert.ok(await snap(2));assert.equal(frames[3].previous,'');
    assert.equal(frames[3].currentUser,'我翻开了什么书？');
    assert.doesNotMatch(JSON.stringify(frames),/验证码|123456|这句也别传|过期|番茄|芝麻/);
    ctrl.abort();
    const {turns}=await done.promise;
    assert.equal(call.sight.scene,'');assert.equal(call.sight.visible,false);
    assert.equal(await snap(2),false);
    assert.equal(turns.length>0,remember);
    assert.doesNotMatch(JSON.stringify(turns),/圆片在左边|旧书在桌上|验证码/);
  }
});
function offlineSight(t,{beforeReply,unsubscribe}={}){
  const workers=[],closed=new Set(),turns=[];
  let threads=0;
  t.mock.method(globalThis,'fetch',async()=>assert.fail('no API'));
  t.mock.method(CodexSession.prototype,'start',async function(){workers.push(this);});
  t.mock.method(CodexSession.prototype,'close',async function(){closed.add(this);});
  t.mock.method(CodexSession.prototype,'thread',async function({model,effort}){
    assert.equal(model,'call-choice');assert.equal(effort,'medium');
    this.threadId='vision-'+(++threads);
  });
  t.mock.method(CodexSession.prototype,'rpc',async function(method,{threadId,input}){
    if(method==='thread/unsubscribe')return unsubscribe?.()??{};
    if(method==='turn/interrupt')return {};
    assert.equal(method,'turn/start');assert.ok(!closed.has(this));
    assert.equal(threadId,this.threadId);
    assert.deepEqual(input.filter(p=>p.type==='image'),[{type:'image',url:picture}]);
    const context=JSON.parse(JSON.parse(input[0].text).at(-1).text.split('\n').at(-1));
    const id='turn-'+turns.length,scene='画面里有一把伞，编号'+turns.length+'。';
    turns.push({worker:this,threadId,context,scene});
    if(beforeReply?.(this,threadId,id))return {turn:{id}};
    const item={type:'agentMessage',phase:'final_answer',text:JSON.stringify({scene})};
    this.emit('notice','turn/completed',{threadId,turnId:id,turn:{id,status:'completed',items:[item]}});
    return {turn:{id}};
  });
  const shot=(sight,ticket=token())=>sight.frame({version:sight.version,ticket,packet:{}},{openImage:async()=>'/9j/2Q=='});
  return {workers,closed,turns,shot};
}
test('subscription vision rotates its image thread after eight frames and forgets a replaced source',async t=>{
  const {workers,closed,turns,shot}=offlineSight(t),ctrl=new AbortController();
  t.after(()=>ctrl.abort());
  let time=0;
  const sight=subscriptionSight({signal:ctrl.signal,now:()=>time,append:async()=>{}});
  assert.ok(sight.setView({version:1,on:true}));
  assert.equal(workers.length,0);
  for(let i=0;i<9;i++){
    time+=3000;
    assert.ok(await shot(sight));assert.equal(sight.scene,turns[i].scene);
  }
  assert.equal(workers.length,1);
  assert.equal(new Set(turns.slice(0,8).map(x=>x.threadId)).size,1);
  assert.notEqual(turns[7].threadId,turns[8].threadId);
  assert.equal(turns[8].context.previous,turns[7].scene);
  time+=121000;
  assert.ok(await shot(sight));
  assert.equal(workers.length,1);
  assert.notEqual(turns[9].threadId,turns[8].threadId);
  assert.equal(turns[9].context.previous,'');
  // Two successive screen shares can be different windows.
  for(const version of [2,3]){
    assert.ok(sight.setView({version,on:true,screen:true}));
    assert.ok(await shot(sight));
    assert.notEqual(turns.at(-1).threadId,turns.at(-2).threadId);
    assert.equal(turns.at(-1).context.previous,'');
  }
  assert.ok(sight.setView({version:4,on:false}));
  assert.equal(await shot(sight),false);
  assert.ok(sight.setView({version:5,on:true,screen:true}));
  assert.ok(await shot(sight));
  assert.equal(turns.at(-1).context.previous,'');
  assert.notEqual(turns.at(-1).threadId,turns.at(-2).threadId);
  ctrl.abort();
  assert.ok(workers.every(worker=>closed.has(worker)));
});
test('GPT-Live subscription reuses its own vision worker, separate from realtime and other calls',async t=>{
  const {workers,closed,turns,shot}=offlineSight(t);
  const client=new Client(),liveCtrl=new AbortController(),localCtrl=new AbortController(),done=Promise.withResolvers();
  t.after(()=>{liveCtrl.abort();localCtrl.abort();});
  let time=0;
  const live=await connectSubscription({client,signal:liveCtrl.signal,sdp:'offer',context:{},now:()=>time,onClosed:done.resolve});
  const local=subscriptionSight({signal:localCtrl.signal,append:async()=>{},now:()=>time});
  for(const sight of [live.sight,local]){
    assert.ok(sight.setView({version:1,on:true}));
    assert.ok(await shot(sight));
  }
  time+=3000;
  assert.ok(await shot(live.sight));
  assert.equal(workers.length,2);
  assert.notEqual(turns[0].worker,turns[1].worker);
  assert.equal(turns[2].threadId,turns[0].threadId);
  assert.equal(turns[2].context.previous,turns[0].scene);
  const sent=client.calls.filter(([method])=>method==='thread/realtime/appendText').map(([,p])=>p.text);
  assert.equal(sent.length,2);
  assert.ok(sent[1].includes(turns[2].scene));
  assert.ok(!sent.join('').includes(turns[1].scene));
  live.close();await done.promise;
  assert.ok(closed.has(turns[0].worker));assert.ok(!closed.has(turns[1].worker));
  const ticket=local.ask();
  assert.ok(await shot(local,ticket));
  assert.equal(turns[3].threadId,turns[1].threadId);
  assert.ok((await local.forTurn(ticket,localCtrl.signal)).includes(turns[3].scene));
  localCtrl.abort();assert.ok(closed.has(turns[1].worker));
});
test('vision rejects stale results and abandons interrupted or failed image threads',async t=>{
  const waiting=Promise.withResolvers();
  let failRotation=false;
  const {turns,workers,shot,closed}=offlineSight(t,{
    beforeReply(client,threadId,id){
      const old=(threadId,turnId)=>client.emit('notice','turn/completed',{threadId,
        turn:{id:turnId,status:'completed',items:[{type:'agentMessage',text:'{"scene":"旧画面"}'}]}});
      if(id==='turn-1')old(threadId,'turn-0');
      if(id==='turn-2'){waiting.resolve();return true;}
      if(id==='turn-3')old(turns[2].threadId,'turn-2');
      if(id==='turn-4'){old(threadId,id);return true;}
    },
    unsubscribe(){if(failRotation)throw Error('unavailable');}
  });
  const ctrl=new AbortController();
  t.after(()=>ctrl.abort());
  let time=0;
  const sight=subscriptionSight({signal:ctrl.signal,now:()=>time,append:async line=>{
    if(line.includes('旧画面'))throw Error('relay failed');
  }});
  sight.setView({version:1,on:true});
  assert.ok(await shot(sight));
  time+=3000;
  assert.ok(await shot(sight));
  assert.equal(sight.scene,turns[1].scene);
  time+=3000;
  const interrupted=shot(sight);
  await waiting.promise;
  const ticket=sight.ask();
  assert.equal(await interrupted,false);
  assert.ok(await shot(sight,ticket));
  assert.equal(turns[3].worker,turns[2].worker);
  assert.notEqual(turns[3].threadId,turns[2].threadId);
  assert.equal(sight.scene,turns[3].scene);
  assert.equal(await shot(sight,sight.ask()),false);
  assert.equal(sight.scene,turns[3].scene);
  assert.ok(closed.has(workers[0]));
  assert.ok(await shot(sight,sight.ask()));
  failRotation=true;
  time+=121000;
  assert.ok(await shot(sight,sight.ask()));
  assert.ok(closed.has(workers[1]));
  assert.equal(workers.length,3);
  assert.equal(turns.length,7);
});
test('both local dubbing paths use subscription transcripts and only keep heard speech',async t=>{
  for(const language of ['ja','zh']){
    const client=new Client(),ctrl=new AbortController(),finished=Promise.withResolvers();
    t.after(()=>ctrl.abort());
    let time=1500,translated=0;
    const spoken=[],voice={close(){},async speak(sentence){spoken.push(sentence);return {sound:'eHl6',fmt:'mp3',duration:1200};}};
    const seen=[],choices=createAuxReactions({},'full');
    const faces=reactionFeed({choices,signal:ctrl.signal,judge:async (_side,text)=>{
      seen.push(text);return {expression:'happy',gesture:'none',intensity:'low'};
    }});
    const hybrid=liveConversation({language,voice,signal:ctrl.signal,remember:true,settleMs:12,waitMs:100,faces,
      translate:async()=>{translated++;return {out:'小猫在睡觉。'};}});
    const frames=[];
    const {sight}=await connectSubscription({client,hybrid,remember:true,signal:ctrl.signal,context:{},sdp:'offer',faces,
      describe:async(_jpg,_screen,_signal,ctx)=>{frames.push(ctx);return '一只猫';},onClosed:finished.resolve,now:()=>time});
    const snap=()=>sight.frame({version:1,ticket:token(),packet:{}},{openImage:async()=>'jpeg'});
    sight.setView({on:true,version:1});
    hybrid.start();
    time+=1600;client.notify('transcript/done',{role:'user',text:'小猫在干嘛？'});
    const answer=language==='zh'?'小猫在睡觉。':'猫は寝てるよ。';
    time+=500;client.notify('transcript/delta',{role:'assistant',delta:answer});
    client.notify('transcript/done',{role:'assistant',text:answer});
    await wait(35);
    const {value}=await hybrid.poll(0);
    assert.equal(value.type,'speak');assert.equal(value.zh,'小猫在睡觉。');
    assert.deepEqual(spoken,[answer]);assert.equal(translated,language==='ja'?1:0);
    assert.deepEqual(seen,['小猫在干嘛？',answer]);
    assert.equal((await faces.poll(0)).value.id,value.id);
    assert.deepEqual(hybrid.resume(),[]);
    assert.ok(await snap());
    assert.deepEqual(frames[0],{recent:[],currentUser:'小猫在干嘛？',previous:''});
    assert.ok(hybrid.control({action:'began',id:value.id}));
    assert.ok(hybrid.control({action:'played',id:value.id}));
    time+=16000;assert.ok(await snap());
    assert.deepEqual(frames[1].recent,[{user:'小猫在干嘛？',assistant:answer}]);
    ctrl.abort();
    assert.deepEqual((await finished.promise).turns,[{user:'小猫在干嘛？',assistant:'小猫在睡觉。'}]);
  }
});
test('no frame before opt-in, stale pictures, replays and cross-source changes cannot update the call',async()=>{
  let time=0,requests=0;
  const ctrl=new AbortController(),answers=[],first=Promise.withResolvers();
  const sight=subscriptionSight({signal:ctrl.signal,now:()=>time,append:async text=>answers.push(text),
    describe:async (img,screen,signal)=>{requests++;if(!screen){await first.promise;assert.ok(signal.aborted);return '旧画面';}return '蓝色方块';}});
  const shot={version:1,ticket:token(),packet:{}};
  const box={openImage:async(packet,tag)=>tag==='sight:'+shot.version+':'+shot.ticket?'jpeg':null};
  assert.equal(await sight.frame(shot,box),false);assert.equal(requests,0);
  assert.equal(sight.setView({version:1,on:true}),true);
  const work=sight.frame(shot,box);await wait(0);
  assert.equal(requests,1);assert.equal(await sight.frame(shot,box),false);
  assert.ok(sight.setView({version:2,on:true,screen:true}));
  first.resolve();assert.equal(await work,false);
  assert.ok(!answers.join('').includes('旧画面'));
  assert.equal(sight.setView({version:1,on:true}),false);
  assert.equal(sight.setView({version:2,on:false}),false);
  time+=6000;shot.version=2;shot.ticket=token();
  assert.equal(await sight.frame(shot,box),true);assert.equal(sight.scene,'蓝色方块');
  time+=6000;assert.equal(await sight.frame(shot,box),false);
  assert.equal(sight.setView({version:3,on:false}),true);assert.equal(sight.scene,'');
  ctrl.abort();assert.equal(sight.setView({version:4,on:true}),false);assert.equal(requests,2);
});
test('the native subscription browser uses only audio WebRTC plus an authenticated, encrypted still',async t=>{
  const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 F1:02\r\na=ice-ufrag:ef65\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
  const control=token(),received=[],prefs={callSound:'vc',sightActive:1.2,sightIdle:27.5,sightCameraEdge:1120,sightScreenEdge:1600};
  const instance=createCalls({key:'unused',subscription:true,desktopPort:0,readContext:()=>({}),
    avatar:()=>({decisions:true}),available:()=>false,converterAvailable:()=>true,artwork:()=>null,
    callTuning:()=>prefs,provider:async opts=>{
      assert.deepEqual(opts.sightTiming,{activeMs:1200,idleMs:27500});
      assert.equal(opts.reactions,false);assert.equal(opts.key,undefined);
      return {sdp:'answer',close(){},sight:subscriptionSight({signal:opts.signal,
        append:async()=>{},describe:async (b64,screen)=>{received.push({b64,screen});return '一张图';}}),
        topic:async()=>true};
    }});
  t.after(()=>instance.stop());
  const {origin,hash}=new URL(await instance.invite({desktop:true,video:true}));
  prefs.sightActive=50;prefs.sightIdle=60;
  prefs.sightCameraEdge=640;prefs.sightScreenEdge=320;
  const post=(path,x)=>fetch(origin+'/api/'+path,{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(x)});
  const auth={token:hash.slice(1)};
  const check=await (await post('check',{...auth,sightTiming:{activeMs:1,idleMs:1},sightEdges:{camera:1,screen:1}})).json();
  assert.deepEqual(check.sightTiming,{activeMs:1200,idleMs:27500});
  assert.deepEqual(check.sightEdges,{camera:1120,screen:1600});
  assert(!Object.hasOwn(check,'asrPauseMs')&&!Object.hasOwn(check,'senseLanguage'));
  assert.deepEqual(sightPolicy({sightActive:-1,sightIdle:1.12}),{activeMs:2500,idleMs:6000});
  assert.ok(check.subscription);assert.ok(!check.conversion);assert.equal(check.preferred,'native');assert.equal(check.avatar.decisions,false);
  assert.equal((await post('view',{control,on:true,version:1})).status,403);
  const curve={name:'ECDH',namedCurve:'P-256'},aes={name:'AES-GCM',length:256};
  const pair=await crypto.subtle.generateKey(curve,false,['deriveKey']);
  const pub=Buffer.from(await crypto.subtle.exportKey('raw',pair.publicKey)).toString('base64');
  const request={...auth,control,sdp:offer,pub,mode:'native',autoCamera:true,reactions:true};
  assert.equal((await post('session',{...request,conversion:true})).status,400);
  assert.equal((await post('session',{...request,pub:null})).status,400);
  const session=await (await post('session',request)).json();
  assert.equal(session.sdp,'answer');assert.ok(session.autoCamera);assert.equal(session.reactions,undefined);
  const remote=await crypto.subtle.importKey('raw',Buffer.from(session.pub,'base64'),curve,false,[]);
  const key=await crypto.subtle.deriveKey({name:'ECDH',public:remote},pair.privateKey,aes,false,['encrypt']);
  const jpeg=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(200),Buffer.from([255,217])]);
  const ticket=token(),iv=randomBytes(12);
  const enc=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('sight:1:'+ticket)},key,jpeg);
  const packet={control,version:1,ticket,packet:{iv:iv.toString('base64'),box:Buffer.from(enc).toString('base64')}};
  assert.equal((await (await post('frame',packet)).json()).accepted,false);
  assert.equal((await post('view',{control:token(),on:true,version:1})).status,403);
  assert.equal((await (await post('view',{control,on:true,version:1,screen:true})).json()).accepted,true);
  assert.equal((await (await post('frame',{...packet,ticket:token()})).json()).accepted,false);
  assert.equal((await (await post('frame',packet)).json()).accepted,true);
  assert.deepEqual(received,[{b64:jpeg.toString('base64'),screen:true}]);
  assert.equal((await post('topic',{control:token()})).status,403);
  assert.equal((await post('conversion',{control,pub})).status,503);
  assert.equal((await (await post('view',{control,on:false,version:2})).json()).accepted,true);
  assert.equal((await (await post('frame',packet)).json()).accepted,false);
});

test('a stationary image, a muted camera, the old tick after stop and a hidden static screen do not keep spending quota',async()=>{
  const code=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
  const body=code.slice(code.indexOf('async function grabStill('),code.indexOf('async function sendFrame('))+
    code.slice(code.indexOf('async function subscriptionView('),code.indexOf('function stopReply('));
  let color=20,time=0,shared=true,reads=0;
  const sent=[],timers=[];
  const probe={getContext:()=>({drawImage(){},getImageData(){return {data:new Uint8ClampedArray(32*18*4).fill(color)};}})};
  const env={serial:1,camEpoch:1,mode:()=>'active',livePicture:()=>shared,control:token(),sightHint:'',sightJob:null,
    $:()=>({readyState:3,paused:false}),camTrack:{},note(){},AbortController,clearTimeout(){},
    setTimeout:fn=>timers.push(fn),newControl:token,performance:{now:()=>time},
    document:{visibilityState:'visible',createElement:()=>probe},window:{ImageCapture:true},
    ImageCapture:class{async grabFrame(){reads++;return {close(){}};}},
    post:async()=>({accepted:true}),sendFrame:async e=>{sent.push(e);return {accepted:true};}};
  const view=runInNewContext(body+'\nsubscriptionView',env);
  await view(1,true,true);
  assert.equal(sent.length,0);
  await env.sightJob.sample();assert.equal(sent.length,1);
  time+=16000;env.document.visibilityState='hidden';
  await env.sightJob.sample();assert.equal(sent.length,1);assert.equal(reads,2);
  time+=1000;color=68;await env.sightJob.sample();assert.equal(sent.length,2);
  time+=1000;color=240;await env.sightJob.sample(true);assert.equal(sent.length,2);
  time+=16000;shared=false;await env.sightJob.sample(true);assert.equal(sent.length,2);
  const expired=env.sightJob;env.camEpoch++;await view(2,false,false);
  shared=true;timers[0]();await expired.sample(true);
  assert.equal(env.sightJob,null);assert.equal(sent.length,2);assert.ok(sent[1].signal.aborted);
});

test('spoken turns wait for their own image, retain dated observations and release on failure or source changes',async()=>{
  const ctrl=new AbortController(),records=[];
  let time=0;
  const sight=subscriptionSight({signal:ctrl.signal,now:()=>time,turnWaitMs:80,append:async()=>{},
    describe:async (jpeg,screen,signal,context)=>{records.push(context);return jpeg;}});
  const frame=(ticket,text)=>sight.frame({ticket,version:sight.version,packet:text},{openImage:async packet=>packet});
  const waitFor=ticket=>sight.forTurn(ticket,ctrl.signal);
  assert.equal(sight.ask(),undefined);
  sight.setView({on:true,version:1});
  const first=sight.ask();
  assert.ok(await frame(first,'桌上有杯子')); // complete even before the waiter attaches
  assert.match(await waitFor(first),/^当前画面（约0秒前拍摄）：桌上有杯子$/);
  time+=3000;
  const second=sight.ask(),reply=waitFor(second);
  assert.ok(await frame(token(),'杯子在右边')); // unrelated capture cannot satisfy this turn
  time+=3000;
  assert.ok(await frame(second,'桌上空了'));
  const view=await reply;
  assert.match(view,/^当前画面（约0秒前拍摄）：桌上空了\n此前画面（约3秒前，仅作回忆）：杯子在右边/);
  assert.equal(records.at(-1).previousAgeMs,3000);
  time+=3000;
  const missing=await waitFor(sight.ask());
  assert.match(missing,/本轮未取得新画面.*\n此前画面.*桌上空了/);
  assert.doesNotMatch(missing,/当前画面/);
  assert.equal(sight.latest(),'');
  assert.equal(sight.recollections(),missing);
  const bad=sight.ask();
  assert.equal(await frame(bad,null),false);
  assert.match(await waitFor(bad),/^本轮未取得新画面/);
  const old=waitFor(sight.ask()),fresh=sight.ask();
  assert.equal(await old,'');
  assert.ok(await frame(fresh,'桌上空了'));
  assert.equal((await waitFor(fresh)).match(/桌上空了/g).length,1);
  time+=121000;
  const late=sight.ask();
  assert.ok(await frame(late,'一本书'));
  assert.doesNotMatch(await waitFor(late),/此前画面/);
  assert.equal(records.at(-1).previous,'');
  const pending=waitFor(sight.ask());
  sight.setView({on:true,screen:true,version:2});
  assert.equal(await pending,'');assert.equal(sight.latest(),'');
  const off=waitFor(sight.ask());ctrl.abort();assert.equal(await off,'');
});

test('only a current turn ticket bypasses the interval without moving the automatic clock',async()=>{
  const ctrl=new AbortController();
  let time=0;
  const sight=subscriptionSight({signal:ctrl.signal,now:()=>time,sightTiming:{activeMs:300000,idleMs:300000},
    append:async()=>{},describe:async jpeg=>jpeg});
  sight.setView({on:true,version:1});
  const frame=(ticket,text)=>sight.frame({ticket,version:1,packet:{}},{openImage:async()=>text});
  assert.ok(await frame(token(),'一只手'));
  time=30;
  assert.equal(await frame(token(),'自动观察'),false);
  const ticket=sight.ask(),response=sight.forTurn(ticket,ctrl.signal);
  assert.ok(await frame(ticket,'一只手和一只杯子'));
  assert.match(await response,/^当前画面.*杯子/);
  assert.equal(await frame(ticket,'复用已消费的请求'),false);
  time=5000;
  const another=sight.ask();
  assert.ok(await frame(another,'手里只剩小勺'));
  assert.match(await sight.forTurn(another,ctrl.signal),/^当前画面.*小勺/);
  assert.equal(await frame(token(),'自动观察'),false);
  time=300000;
  assert.ok(await frame(token(),'普通观察仍按原间隔更新'));
  ctrl.abort();
});

test('aborted, superseded and duplicate requests cannot replace a newer sighting',async()=>{
  const ctrl=new AbortController(),opened=Promise.withResolvers(),release=Promise.withResolvers();
  let time=0;
  const sight=subscriptionSight({signal:ctrl.signal,now:()=>time,append:async()=>{},describe:async jpeg=>jpeg});
  sight.setView({on:true,version:1});
  const frame=(ticket,text)=>sight.frame({ticket,version:1,packet:{}},{openImage:async()=>text});
  const unused=sight.ask(),first=sight.ask();
  assert.equal(await frame(unused,'迟到的旧问题'),false);
  const pending=sight.frame({ticket:first,version:1,packet:{}},{openImage:async()=>{
    opened.resolve();return release.promise;
  }});
  await opened.promise;
  assert.equal(await frame(first,'重复发送'),false);
  const second=sight.ask();
  assert.ok(await frame(second,'最新画面'));
  release.resolve('旧图');assert.equal(await pending,false);
  assert.match(await sight.forTurn(second,ctrl.signal),/最新画面/);
  assert.doesNotMatch(sight.latest(),/旧图|重复发送/);
  const abort=new AbortController(),third=sight.ask(),waiting=sight.forTurn(third,abort.signal);
  abort.abort();assert.equal(await waiting,'');
  time+=6000;
  assert.equal(await frame(third,'已取消的图片'),false);
  assert.equal(sight.scene,'最新画面');
  ctrl.abort();
});

async function sightBrowser(timing,latency=0){
  const code=readFileSync(new URL('../../web/call/live-client.js',import.meta.url),'utf8');
  const body=code.slice(code.indexOf('async function grabStill('),code.indexOf('async function sendFrame('))+
    code.slice(code.indexOf('async function subscriptionView('),code.indexOf('function stopReply('));
  const timers=new Map(),sent=[];
  let time=0,seq=0,color=10;
  const probe={getContext:()=>({drawImage(){},getImageData(){
    return {data:new Uint8ClampedArray(32*18*4).fill(color)};
  }})};
  const env={serial:1,camEpoch:1,mode:()=>'active',livePicture:()=>true,control:token(),sightHint:'',sightJob:null,
    $:()=>({readyState:3,paused:false}),camTrack:{},note(){},AbortController,
    setTimeout(fn,ms){timers.set(++seq,{fn,at:time+ms});return seq;},clearTimeout(id){timers.delete(id);},
    newControl:token,performance:{now:()=>time},document:{visibilityState:'visible',createElement:()=>probe},window:{},
    post:async(path,data)=>{
      return {accepted:true};
    },sendFrame:async event=>{
      sent.push({at:time,version:event.version,color,ticket:event.ticket,signal:event.signal});
      color=(color+40)%240;
      if(latency)await new Promise(resolve=>env.setTimeout(resolve,latency));
      return {accepted:!event.signal.aborted};
    }};
  async function advance(end){
    for(let n=0;n<200;n++){
      const entry=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if(!entry||entry[1].at>end){time=end;return;}
      const [id,{fn,at}]=entry;
      time=at;timers.delete(id);fn();
      // Do not wait for an upload to finish. Its resolution is on this same clock.
      await new Promise(resolve=>setImmediate(resolve));
    }
    assert.fail('unbounded timer loop');
  }
  const view=runInNewContext(body+'\nsubscriptionView',env);
  await view(1,true,false,timing);
  return {advance,sent,times:()=>sent.map(e=>e.at),hear:ticket=>env.sightJob.hear(ticket),
    share:(on,screen=false)=>view(++env.camEpoch,on,screen,timing),setColor:c=>{color=c;}};
}
test('a local transcript grabs the current view immediately, once per ticket and independently of idle timing',async()=>{
  const a=await sightBrowser({activeMs:300000,idleMs:6000});
  await a.advance(580);a.setColor(45);
  const ticket=token();await a.hear(ticket);await a.hear(ticket);
  assert.deepEqual(a.times(),[380,580]);
  assert.equal(a.sent[1].ticket,ticket);assert.equal(a.sent[1].color,45);
  await a.advance(6380);
  assert.deepEqual(a.times(),[380,580,6380]);
});
test('subscription sight defaults to 2.5s during speech and 6s otherwise, preserving explicit previous values',async()=>{
  assert.deepEqual(sightPolicy(),{activeMs:2500,idleMs:6000});
  assert.deepEqual(sightPolicy({sightActive:5.2,sightIdle:14.8}),{activeMs:5200,idleMs:14800});
  const view=await sightBrowser(undefined,1900);
  await view.advance(900);view.hear();
  await view.advance(2879);assert.deepEqual(view.times(),[380]);
  await view.advance(2880);assert.deepEqual(view.times(),[380,2880]);
  await view.advance(8880);assert.deepEqual(view.times(),[380,2880,8880]);
});
test('subscription timers use the configured start-to-start interval',async()=>{
  const a=await sightBrowser(undefined,1900);
  await a.advance(60000);
  assert.deepEqual(a.times(),[380,6380,12380,18380,24380,30380,36380,42380,48380,54380]);
  const b=await sightBrowser({activeMs:1900,idleMs:2400},600);
  await b.advance(8000);
  assert.deepEqual(b.times(),[380,2780,5180,7580]);
  const c=await sightBrowser({activeMs:1000,idleMs:300000});
  await c.advance(299999);
  assert.deepEqual(c.times(),[380]);
  await c.advance(300380);
  assert.deepEqual(c.times(),[380,300380]);
});
test('fragmented speech during cooldown only triggers one check of the latest picture, and stops with sharing',async()=>{
  const a=await sightBrowser({activeMs:2300,idleMs:8000});
  await a.advance(620);a.hear();a.hear();
  await a.advance(2000);a.hear();a.setColor(121);
  await a.advance(2679);assert.deepEqual(a.times(),[380]);
  await a.advance(2680);assert.deepEqual(a.times(),[380,2680]);assert.equal(a.sent[1].color,121);
  a.setColor(121);a.hear();await a.advance(5400);
  assert.deepEqual(a.times(),[380,2680,4980]);
  a.setColor(148);a.hear();await a.advance(5500);await a.share(true,true);
  await a.advance(5880);assert.deepEqual(a.times(),[380,2680,4980,5880]);assert.equal(a.sent[3].version,2);
  a.hear();await a.share(false);await a.advance(30000);
  assert.deepEqual(a.times(),[380,2680,4980,5880]);
});
test('local speech preempts busy background and older speech uploads even on a static view',async()=>{
  const a=await sightBrowser({activeMs:1500,idleMs:6000},1000);
  await a.advance(500);a.setColor(10);a.hear(token());
  await wait(0);
  await a.advance(900);a.setColor(10);const last=token();a.hear(last);
  await wait(0);
  assert.deepEqual(a.times(),[380,500,900]);
  assert.deepEqual(a.sent.map(e=>e.signal.aborted),[true,true,false]);
  assert.equal(a.sent[2].ticket,last);
  a.setColor(10);await a.advance(8000);assert.deepEqual(a.times(),[380,500,900]);
});
test('slow sight requests never overlap and speech only queues a check, never an older image',async()=>{
  const a=await sightBrowser({activeMs:1000,idleMs:12000},2300);
  await a.advance(600);a.hear();
  await a.advance(1540);a.hear();a.setColor(80);
  await a.advance(2679);assert.deepEqual(a.times(),[380]);a.setColor(177);
  await a.advance(2680);assert.deepEqual(a.times(),[380,2680]);assert.equal(a.sent[1].color,177);
  await a.advance(12000);assert.deepEqual(a.times(),[380,2680]);
  const b=await sightBrowser({activeMs:5000,idleMs:2000});
  await b.advance(620);b.hear();
  await b.advance(5600);
  assert.deepEqual(b.times(),[380,2380,4380]);
});
test('the subscription relay enforces the configured fastest interval per sharing session',async()=>{
  for(const [activeMs,idleMs] of [[1000,2600],[3200,1200],[10000,23000]]){
    let time=0;
    const ctrl=new AbortController();
    const sight=subscriptionSight({signal:ctrl.signal,sightTiming:{activeMs,idleMs},now:()=>time,
      describe:async()=>'窗口里有只猫',append:async()=>{}});
    const snap=()=>sight.frame({version:1,ticket:token(),packet:{}},{openImage:async()=>'jpeg'});
    assert.ok(sight.setView({on:true,version:1}));
    assert.ok(await snap());
    time=Math.min(activeMs,idleMs)/2;assert.equal(await snap(),false);
    time*=2;assert.ok(await snap());
    ctrl.abort();
  }
});

test('WPF can switch and restore one profile, validate a login and save a new keyless account',
  {skip:process.platform!=='win32'},()=>{
    const command="$menu='"+JSON.stringify(nativeMenu({},[]))+"'|ConvertFrom-Json; "+
      "& ([ScriptBlock]::Create([IO.File]::ReadAllText((Resolve-Path 'tests/support/subscription-panel.ps1').Path)))";
    const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],
      {encoding:'utf8',windowsHide:true,timeout:18000,cwd:projectRoot});
    assert.equal(result.status,0,result.stderr);
  });
