import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {parseCompanion,profileDir,contextPolicy,defaultModel,officialEndpoint,endpointOf,installCompanion} from '../../src/companion.mjs';
import {configureProvider,createProvider,listModels,modelListFailure,forCall} from '../../src/chat/provider.mjs';
import {limits,threshold} from '../../src/memory/context.mjs';
import {answer,liveCaption,composeInvite} from '../../src/chat/model.mjs';
import {introduction,persona} from '../../src/chat/persona.mjs';
import {liveSession} from '../../src/calls/live-model.mjs';
import {voiceCommand} from '../../src/calls/call-skill.mjs';
import {engineName,engineCommand} from '../../src/search/web.mjs';

const second={id:'7'.repeat(32),name:'小满',personality:'住在小岛上的猫',voiceStyle:'轻快一点',
  protocol:'chat',endpoint:'http://127.0.0.1:11434/v1/',model:'test/model:latest'};
const format={name:'chat_reply',type:'json_schema',schema:{type:'object',properties:{out:{type:'string'}}}};
const sample={input:[{role:'developer',content:[{text:'你的设定',prompt_cache_breakpoint:{}}]},
  {role:'assistant',content:'刚刚在散步'},{role:'user',content:[{type:'input_text',text:'看这张'},
    {type:'input_image',image_url:'data:image/jpeg;base64,fixture',detail:'low'}]}],
  prompt_cache_options:{mode:'explicit'},text:{format},max_output_tokens:260};
const choice=content=>Response.json({choices:[{message:{content}}],usage:{prompt_tokens:20,completion_tokens:6}});
const resultText=v=>v.output[0].content[0].text;

test('the primary uses the original directory, model, profile and context limits',()=>{
  const p=parseCompanion();
  assert.equal(p.legacy,true);
  assert.equal(p.model,defaultModel);
  assert.equal(profileDir('base',p.id),'base');
  assert.equal(contextPolicy(p),limits);
  const profile=parseCompanion({...second,customKey:'private',openaiKey:'private'});
  assert(!JSON.stringify(profile).includes('private'));
  assert.equal(profileDir('base',second.id),join('base','companions',second.id));
  assert.equal(contextPolicy(profile).window,32768);
  assert.equal(contextPolicy(profile).estimated,true);
  assert(threshold(contextPolicy({...profile,window:8192}))<8192);
  for(const id of ['..','',null,'../astra','0'.repeat(31),'A'.repeat(32),[]])assert.throws(()=>profileDir('base',id));
  for(const props of [{name:'你'},{name:'x\nx'},{model:'broken id'},{avatar:'../'},{window:800},{personality:'密码是supersecret'}])
    assert.throws(()=>parseCompanion({...second,...props}));
});

test('custom destinations require remote TLS, do not accept credentials in URLs and normalize operation suffixes',()=>{
  assert.equal(endpointOf('openai','https://remote.invalid/v1'),officialEndpoint);
  for(const host of ['localhost','[::1]','127.0.0.1']){
    assert.equal(endpointOf('chat','http://'+host+':8080'),'http://'+host+':8080/v1');
  }
  for(const suffix of ['/responses/','/chat/completions','/models','//'])
    assert.equal(endpointOf('responses','https://provider.invalid/team/v1'+suffix),'https://provider.invalid/team/v1');
  for(const v of ['https://bad@host','http://localhost.evil.invalid','https://host?key=abcd','http://192.168.1.9',
    'https://host/#token','file:///a','https://a\\b','https://host/sk-'+'x'.repeat(31)])assert.throws(()=>endpointOf('chat',v));
  assert.throws(()=>parseCompanion({...second,protocol:'unknown'}));
});

test('concurrent providers keep credential and transport boundaries, including a keyless local service',async()=>{
  const seen=[];
  const send=async(url,opts)=>{
    seen.push({url,cred:opts.headers.Authorization,body:JSON.parse(opts.body),redirect:opts.redirect});
    return url.endsWith('/responses')?Response.json({output_text:'测试'}):choice('收到');
  };
  const a=createProvider(parseCompanion(),'unused',send);
  const b=createProvider(parseCompanion(second),'private-b',send);
  const c=createProvider(parseCompanion(second),'',send);
  const [_,two,three]=await Promise.all([a('private-a',sample),b('private-a',sample),c('private-a',sample)]);
  assert.equal(seen[0].url,officialEndpoint+'/responses');
  assert.equal(seen[0].body.store,false);
  assert.equal(seen[0].body.model,defaultModel);
  assert.deepEqual(seen.map(s=>s.cred),['Bearer private-a','Bearer private-b',undefined]);
  assert(seen.every(s=>s.redirect==='error'));
  const req=seen[1];
  assert.equal(req.url,'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(req.body.model,second.model);
  assert.equal(req.body.messages[0].role,'system');
  assert.match(req.body.messages[0].content,/你的设定/);
  assert.equal(req.body.messages[1].role,'assistant');
  assert.equal(req.body.messages[2].content[1].image_url.detail,'low');
  assert.equal(req.body.response_format.json_schema.name,'chat_reply');
  assert(!JSON.stringify(req.body).includes('prompt_cache'));
  assert.deepEqual(JSON.parse(resultText(two)),{out:'收到'});
  assert.equal(three.usage.total_tokens,26);
  assert((await b('private-a',sample,{count:true})).input_tokens>1600);
  await assert.rejects(()=>b('private-a',{...sample,tools:[{}]}));
  assert.equal(seen.length,3);
});

test('OpenAI reasoning defaults, concurrent QQ and call settings stay independent of subscription choices',async()=>{
  const send=async(_url,opts)=>Response.json(JSON.parse(opts.body));
  const old=createProvider(parseCompanion(),'',send);
  const caption={model:'gpt-6-luna',input:'また明日',text:{format:{name:'live_caption'}},reasoning:{effort:'none'}};
  assert.deepEqual((await old('',sample)).reasoning,{effort:'low'});
  assert.deepEqual((await old('',caption)).reasoning,{effort:'none'});
  const custom={apiChatEffort:'high',apiCallEffort:'medium',subscriptionChatEffort:'ultra',subscriptionCallEffort:'low'};
  const selected=createProvider(parseCompanion(custom),'',send);
  const pending=Promise.withResolvers();
  const call=forCall(async()=>{await pending.promise;return selected('',sample);})();
  const qq=await selected('',sample);
  assert.equal(qq.reasoning.effort,'high');
  assert.equal((await selected('',caption)).reasoning.effort,'medium');
  assert.equal(caption.reasoning.effort,'none');
  pending.resolve();
  assert.equal((await call).reasoning.effort,'medium');
  const lunar=createProvider(parseCompanion({...custom,model:'gpt-6-luna',apiChatEffort:'none'}),'',send);
  assert.equal((await lunar('',sample)).reasoning.effort,'none');
  assert.equal((await forCall(()=>lunar('',caption))()).reasoning.effort,'medium');
  const other=createProvider(parseCompanion({model:'other-model'}),'',send);
  assert.equal((await other('',sample)).reasoning,undefined);
});
test('compatible Responses removes vendor-only options and supplies the configured model',async()=>{
  const profile=parseCompanion({...second,protocol:'responses',apiChatEffort:'high',apiCallEffort:'medium'});
  const send=createProvider(profile,'',async(url,opts)=>{
    assert(!opts.headers.Authorization);
    assert.equal(url,profile.endpoint+'/responses');
    const body=JSON.parse(opts.body);
    assert.equal(body.model,second.model);
    assert.equal(body.store,false);
    assert.doesNotMatch(opts.body,/prompt_cache|reasoning/);
    return Response.json({output_text:'<think>hidden</think>收到'});
  });
  const reply=await send('other',{...sample,model:defaultModel,reasoning:{effort:'low'}});
  assert.deepEqual(JSON.parse(resultText(reply)),{out:'收到'});
});

test('structured response negotiation falls back once, stays scoped to one client and never invents actions',async()=>{
  const bodies=[];
  const send=createProvider(parseCompanion(second),'',async(url,opts)=>{
    const body=JSON.parse(opts.body);
    bodies.push(body);
    if(body.response_format)return Response.json({error:{param:'response_format'}},{status:422});
    return choice('等我一下。');
  });
  assert.deepEqual(JSON.parse(resultText(await send(null,sample))),{out:'等我一下。'});
  const review=await send(null,{...sample,text:{format:{...format,name:'call_review'}}});
  assert.equal(resultText(review),'等我一下。');
  assert.equal(bodies.length,3);
  assert(!bodies[2].response_format);
  assert.match(bodies[2].messages[0].content,/JSON/);
  let tries=0;
  const fail=createProvider(parseCompanion(second),'',async()=>{
    tries++;return Response.json({error:{code:'context_length_exceeded',message:'private request data'}},{status:400});
  });
  await assert.rejects(fail(null,sample),err=>err.code==='context_length_exceeded'&&!err.message.includes('private'));
  assert.equal(tries,1);
});

test('plain compatible model copy is a greeting only, never authorization to call',async()=>{
  for(const protocol of ['chat','responses']){
    const send=createProvider(parseCompanion({...second,protocol}),'',async()=>{
      const plain='<think>不发送</think>嗯，来聊聊吧。';
      return protocol==='chat'?choice(plain):Response.json({output_text:plain});
    });
    const invite=await send(null,{...sample,text:{format:{...format,name:'call_invite'}}});
    assert.deepEqual(JSON.parse(resultText(invite)),{callCopy:{greeting:'嗯，来聊聊吧。',waiting:''}});
    assert.deepEqual(JSON.parse(resultText(await send(null,sample))),{out:'嗯，来聊聊吧。'});
  }
});

test('listModels contacts only the configured catalog with its own credential and no history',async()=>{
  const ids=await listModels(second,'',async(url,opts)=>{
    assert.equal(url,'http://127.0.0.1:11434/v1/models');
    assert(!opts.body&&!opts.headers.Authorization);
    assert.equal(opts.redirect,'error');
    return Response.json({data:[{id:'z:demo'},{id:'safe/model'},{id:'safe/model'},{id:'a b'},null]});
  });
  assert.deepEqual(ids,['safe/model','z:demo']);
  await assert.rejects(listModels(second,'fixture',async()=>new Response('do not show',{status:403})),{http:403,message:'api'});
});

test('official catalog follows only same-origin cursors and keeps new and specialized IDs visible',async()=>{
  const official={protocol:'openai',endpoint:'https://other.invalid/v1'};
  const seen=[];
  const ids=await listModels(official,'fixture',async(url,opts)=>{
    seen.push(url);
    assert.equal(opts.headers.Authorization,'Bearer fixture');
    assert.equal(opts.redirect,'error');
    assert(!opts.body);
    return Response.json(seen.length===1?{
      data:[{id:'gpt-live-1.2'},{id:'gpt-6.3-astra'},{id:'gpt-4o-mini-tts'},{id:'org:variant/foo'}],
      has_more:true,last_id:'org:variant/foo',next:'https://other.invalid'}:{
      data:[{id:'gpt-6.3-astra'},{id:'gpt-4o-mini'},{id:'future-family'},{id:'gpt-4.1-2025-04-14'},null]});
  });
  assert.deepEqual(seen,['https://api.openai.com/v1/models','https://api.openai.com/v1/models?after=org%3Avariant%2Ffoo']);
  assert.deepEqual(ids,['gpt-6.3-astra','gpt-4o-mini','gpt-live-1.2','gpt-4o-mini-tts','org:variant/foo','future-family','gpt-4.1-2025-04-14']);
  await assert.rejects(listModels(official,'',()=>assert.fail('missing key')),/credential/);
  await assert.rejects(listModels(official,'fixture',async()=>Response.json({data:[],has_more:true,last_id:'repeat'})),/models/);
});

test('model catalog errors distinguish HTTP status, quota and transport failures without exposing provider text',async()=>{
  const cases=[
    [400,'http'],[401,'auth'],[402,'quota'],[403,'permission'],[404,'missing'],[405,'missing'],
    [407,'connection'],[408,'timeout'],[429,'limit'],[429,'quota',{code:'insufficient_quota'}],
    [429,'quota',{type:'billing_hard_limit_reached'}],[500,'server'],[503,'server'],[504,'timeout']
  ];
  for(const settings of [{protocol:'openai'},{protocol:'deepseek'},second,{...second,protocol:'responses'}]){
    for(const [status,error,detail] of cases){
      const fetcher=async()=>Response.json({error:{message:'private-response',...detail}},{status});
      const failure=await listModels(settings,'fixture',fetcher).catch(modelListFailure);
      assert.deepEqual(failure,{error,status});
    }
  }
  const failed=async fetcher=>listModels(second,'',fetcher).catch(modelListFailure);
  assert.deepEqual(await failed(async()=>new Response('not json',{status:429})),{error:'limit',status:429});
  assert.deepEqual(await failed(async()=>{throw Object.assign(Error('private'),{code:'ENOTFOUND'});}),{error:'connection'});
  assert.deepEqual(await failed(async()=>{throw Object.assign(Error('private'),{code:'ETIMEDOUT'});}),{error:'timeout'});
  assert.deepEqual(await failed(async()=>{throw Error('private');}),{error:'failed'});
});

test('model catalog errors separate malformed, empty and unsupported lists, invalid keys and endpoints',async()=>{
  const deep={protocol:'deepseek'};
  const lookup=(settings,body,key='fixture')=>listModels(settings,key,async()=>
    typeof body==='string'?new Response(body):Response.json(body)).catch(modelListFailure);
  for(const settings of [{protocol:'openai'},deep,second]){
    for(const body of [null,'<html>private</html>',{data:{}},{data:[{name:'id missing'}]}]){
      assert.deepEqual(await lookup(settings,body),{error:'format'});
    }
    assert.deepEqual(await lookup(settings,{data:[]}),{error:'empty'});
    assert.deepEqual(await lookup(settings,{},'bad key'),{error:'credential'});
  }
  assert.deepEqual(await lookup(deep,{data:[{id:'unknown'}]}),{error:'unsupported'});
  assert.deepEqual(await lookup(deep,{data:[{id:'deepseek-v4-pro'}]}),['deepseek-v4-pro']);
  assert.deepEqual(await lookup({...second,endpoint:'invalid'},{}),{error:'endpoint'});
  assert.deepEqual(await lookup({...second,endpoint:'https://[invalid'},{}),{error:'endpoint'});
  assert.deepEqual(modelListFailure(Error('response size')),{error:'size'});
});

test('one bridge applies its own identity to chat, call skill, voices and the two realtime languages',async t=>{
  installCompanion({...second,apiCallEffort:'medium',apiChatEffort:'high'});
  configureProvider('custom-only');
  assert.throws(()=>installCompanion({}));
  assert.throws(()=>configureProvider('another'));
  assert.match(persona(),/小满.*\n.*小岛/);
  assert.match(introduction(),/小满/);
  assert.equal(voiceCommand('小满，打个电话吧'),'invite');
  for(const mode of [false,'live-ja','live-zh']){
    const session=JSON.stringify(liveSession({nativeVoice:'marin'},mode,{avatarMode:'full'}));
    assert.match(session,/小满/);
    assert.doesNotMatch(session,/reasoning_effort|api(Chat|Call)Effort/);
    assert.doesNotMatch(session,/银龙|銀竜|アストラ|custom-only/);
    if(mode)assert.match(session,/轻快一点/);
  }
  assert.equal(engineName({searchEngine:'openai'}),'Exa');
  assert.match(engineCommand({},'/搜索引擎 OpenAI'),/兼容接口/);
  let count=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const body=JSON.parse(opts.body);
    if(url==='https://api.openai.com/v1/responses'){
      assert.equal(opts.headers.Authorization,'Bearer private-a');
      assert.equal(body.model,'gpt-6.1-terra');assert.equal(body.store,false);
      assert.doesNotMatch(opts.body,/custom-only|小岛上的猫|原图/);
      assert.equal(body.text.format.name,'live_caption');
      assert.equal(body.reasoning.effort,'medium');
      assert.equal(body.prompt_cache_options.mode,'explicit');
      return Response.json({status:'completed',output:[{type:'message',content:[{text:JSON.stringify({out:'明天见。'})}]}]});
    }
    assert.equal(opts.headers.Authorization,'Bearer custom-only');
    assert.ok(!('reasoning' in body)&&!('reasoning_effort' in body));
    assert.equal(body.model,second.model);
    if(body.response_format.json_schema.name==='call_invite'){
      assert.equal(body.messages.length,2);
      assert.match(body.messages[0].content,/小满.*\n.*小岛上的猫/);
      assert.match(body.messages[1].content,/视频电话/);
      assert.doesNotMatch(opts.body,/银龙|龙娘|Astra|天文台|靠窗|private-a|trycloudflare|callIntent/);
      return choice(JSON.stringify({callCopy:{greeting:'给你看我捡的贝壳。',waiting:'我先从沙滩上爬起来。'}}));
    }
    if(body.response_format.json_schema.schema.properties.callIntent){
      assert.match(body.messages[0].content,/接通 小满/);
      assert.doesNotMatch(opts.body,/银龙|龙娘|Astra|天文台|靠窗|private-a/);
      return choice(JSON.stringify({out:'',callIntent:'video',callCopy:{greeting:'让我看看你家的猫。',waiting:''}}));
    }
    if(count++===0){
      assert.match(opts.body,/小满/);
      assert.doesNotMatch(opts.body,/银龙|龙娘|private-a/);
      return choice('嗨');
    }
    assert.doesNotMatch(opts.body,/仅限本机旧话|prompt_cache|原图/);
    assert.deepEqual(JSON.parse(body.messages.at(-1).content).recent,
      [{user:'谁来了？',assistant:'妹。'},{user:'她来了吗？',assistant:'まだだよ。'}]);
    return choice(JSON.stringify({out:'好呀'}));
  });
  assert.equal((await answer('private-a',[],'你好',{callSupport:true,voiceSupport:true})).out,'嗨');
  const direct=await composeInvite('private-a',{video:true});
  assert.equal(direct.callCopy.greeting,'给你看我捡的贝壳。');assert.equal(direct.tokens,26);
  const natural=await answer('private-a',[],'我家猫又在拆家，想开个镜头让你瞧瞧',{callSupport:true,callSkill:true});
  assert.equal(natural.callCopy.greeting,'让我看看你家的猫。');
  assert.equal((await liveCaption('private-a','また明日。',{captionModel:'gpt-6.1-terra'})).out,'明天见。');
  assert.equal((await liveCaption('private-a','いいよ',{vcSubtitle:true,captionPrefix:3,captionContext:{
    recent:[{user:'仅限本机旧话',assistant:'前文'}, {user:'谁来了？',assistant:'妹。'},{user:'她来了吗？',assistant:'まだだよ。'}],
    current:{user:'我去接她吧？',assistant:'',frame:'原图'}
  }})).out,'好呀');
  assert.equal(count,2);
});
