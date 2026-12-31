import assert from 'node:assert/strict';
import test from 'node:test';
import {contextPolicy,deepseekEndpoint,deepseekWindow,flash,installCompanion,officialEndpoint,parseCompanion} from '../../src/companion.mjs';
import {configureProvider,createProvider,forCall,listModels,measureVoiceRequests,request} from '../../src/chat/provider.mjs';
import {answer,liveCaption} from '../../src/chat/model.mjs';
import {captionMenu} from '../../src/calls/call-options.mjs';
import {describeFrame,frameReader} from '../../src/subscription/text.mjs';
import {subscriptionSight} from '../../src/subscription/voice.mjs';
import {CodexSession} from '../../src/subscription/codex.mjs';

const pro='deepseek-v4-pro',custom='https://fixture.invalid/api/v1';
const sourceNames=['api','subscription','deepseek','custom'];
const host={api:officialEndpoint,deepseek:deepseekEndpoint,custom};
const credentials={api:'official-fixture',deepseek:'deep-fixture',custom:'custom-fixture'};
const model=(source,role)=>source==='deepseek'?(role==='voice'?flash:pro):source+'-'+role;
function fixture(chatSource,callSource,auxSource){
  return parseCompanion({chatSource,callSource,auxSource,localAsr:true,
    protocol:chatSource==='custom'?'responses':chatSource==='deepseek'?'deepseek':'openai',
    model:model(chatSource,'chat'),voiceModel:model(callSource,'voice'),auxModel:model(auxSource,'aux'),
    subscriptionChatModel:'subscription-chat',subscriptionCallModel:'subscription-aux',
    endpoint:custom,customProtocol:'responses',customEndpoint:custom,
    subscriptionChatEffort:'high',subscriptionCallEffort:'low',voiceEffort:'none',apiChatEffort:'high',apiCallEffort:'low'});
}
function body(job){
  return {input:[{role:'developer',content:[{type:'input_text',text:'测试',prompt_cache_breakpoint:{mode:'explicit'}}]},
    {role:'user',content:'虚构例句'}],prompt_cache_options:{mode:'explicit'},max_output_tokens:320,
    text:{format:{name:job,strict:true,type:'json_schema',schema:{type:'object',properties:{out:{type:'string'}},
      required:['out'],additionalProperties:false}}}};
}
const reply=text=>Response.json({status:'completed',output:[{type:'reasoning',summary:[]},
  {type:'message',content:[{type:'output_text',text:JSON.stringify(text)}]}]});
const read=r=>JSON.parse(r.output.find(m=>m.type==='message').content[0].text);

test('the vision helper receives one image and the age of its previous observation, never a rolling visual log',async()=>{
  const frames=[];
  const send=async({input})=>{
    const [rules,user]=input;
    assert.match(rules.content,/previousAgeMs.*毫秒/);
    assert.match(rules.content,/本帧.*不推断原因/);
    assert.equal(user.content.length,2);
    assert.equal(user.content[1].type,'input_image');
    frames.push(JSON.parse(user.content[0].text.split('\n')[1]));
    return {output:[{type:'message',content:[{type:'output_text',text:'{"scene":"前面有一张白纸。"}'}]}]};
  };
  const prior={previous:'桌上有橙子。',previousAgeMs:3500,currentUser:'现在呢？'};
  await describeFrame('/9j/2Q==',false,undefined,{...prior,older:['不相关的画面。']},send);
  await describeFrame('/9j/2Q==',true,undefined,{previousAgeMs:3500},send);
  assert.deepEqual(frames,[{recent:[],...prior},{recent:[],currentUser:'',previous:''}]);
});

function offlineProvider(t){
  t.mock.method(CodexSession.prototype,'start',async function(){this.threadId='offline';});
  t.mock.method(CodexSession.prototype,'thread',async function({model,effort}){this.got={source:'subscription',model,effort};});
  t.mock.method(CodexSession.prototype,'rpc',async function(method,params){
    assert.equal(method,'turn/start');
    assert.doesNotMatch(JSON.stringify(params),/fixture/);
    this.emit('notice','turn/completed',{turn:{status:'completed',items:[{type:'agentMessage',text:JSON.stringify(this.got)}]}});
    return {};
  });
  const fetcher=async(url,options)=>{
    const packet=JSON.parse(options.body);
    const source=Object.keys(host).find(s=>host[s]+'/responses'===url);
    assert(source);
    assert.equal(options.headers.Authorization,'Bearer '+credentials[source]);
    assert.equal(options.redirect,'error');
    assert.doesNotMatch(options.body,/fixture/);
    return reply({source,model:packet.model,effort:packet.reasoning?.effort});
  };
  return profile=>createProvider(profile,credentials.custom,fetcher,undefined,credentials.deepseek);
}

test('only the auxiliary route selects subscription vision reuse, across local ASR and Live subscription',async t=>{
  let starts=0,threads=0,serial=0;
  t.mock.method(CodexSession.prototype,'start',async()=>{starts++;});
  t.mock.method(CodexSession.prototype,'close',async()=>{});
  t.mock.method(CodexSession.prototype,'thread',async function(options){
    assert.equal(options.model,'subscription-aux');
    assert.equal(options.effort,'low');
    this.threadId='sight-'+(++threads);
  });
  t.mock.method(CodexSession.prototype,'rpc',async function(method,{threadId}){
    assert.equal(method,'turn/start');
    assert.equal(threadId,this.threadId);
    const id=String(++serial);
    this.emit('notice','turn/completed',{threadId,turn:{id,status:'completed',items:[
      {type:'agentMessage',phase:'final_answer',text:'{"scene":"一朵花。"}'}]}});
    return {turn:{id}};
  });
  for(const voice of [...sourceNames,'live'])for(const aux of sourceNames){
    const profile=voice==='live'?{...fixture('api','subscription',aux),localAsr:false}:fixture('api',voice,aux);
    const before=starts;
    let fetches=0;
    const send=createProvider(profile,credentials.custom,async(url,init)=>{
      fetches++;
      assert.equal(url,host[aux]+'/responses');
      assert.equal(init.headers.Authorization,'Bearer '+credentials[aux]);
      assert.equal(JSON.parse(init.body).text.format.name,'describe_frame');
      assert.doesNotMatch(init.body,/"vision"|"threadId"/);
      return reply({scene:'一棵树。'});
    },undefined,credentials.deepseek);
    const ctrl=new AbortController();
    try{
      const sight=subscriptionSight({signal:ctrl.signal,append:async()=>{},
        describe:frameReader(forCall((payload,options)=>send(credentials.api,payload,options)))});
      sight.setView({version:1,on:true});
      for(let i=0;i<2;i++){
        const ticket=sight.ask();
        assert.ok(await sight.frame({version:1,ticket,packet:{}},{openImage:async()=>'/9j/2Q=='}),voice+' + '+aux);
        assert.equal(sight.scene,aux==='subscription'?'一朵花。':'一棵树。');
      }
      assert.equal(starts-before,aux==='subscription'?1:0);
      assert.equal(threads,starts);
      assert.equal(fetches,aux==='subscription'?0:2);
    }finally{ctrl.abort();}
  }
});

test('all 64 text combinations isolate credentials, speech, auxiliary tasks and simultaneous chat',async t=>{
  const provider=offlineProvider(t);
  for(const chat of sourceNames)for(const voice of sourceNames)for(const aux of sourceNames){
    const send=provider(fixture(chat,voice,aux));
    const run=async(job,source,role,effort)=>{
      await Promise.resolve();
      const result=read(await send(credentials.api,body(job)));
      assert.equal(result.source,source);
      assert.equal(result.model,model(source,role));
      assert.equal(result.effort,source==='custom'?undefined:effort);
    };
    await Promise.all([
      forCall(()=>run('astra_phone_reply',voice,'voice','none'))(),
      forCall(()=>run('chat_reply',aux,'aux','low'))(),
      forCall(()=>run('astra_call_review',aux,'aux','low'))(),
      run('describe_frame',aux,'aux','low'),run('live_caption',aux,'aux','low'),run('chat_reply',chat,'chat','high')
    ]);
  }
});

test('voice timing counts only full reply requests across all local recognition routes',async t=>{
  const provider=offlineProvider(t);
  for(const source of sourceNames){
    const send=provider(fixture('api',source,'api'));
    const stats={};
    const result=await measureVoiceRequests(stats,forCall(async()=>{
      await Promise.all(['describe_frame','avatar_reaction','live_caption','chat_reply'].map(job=>send(credentials.api,body(job))));
      assert.deepEqual(stats,{});
      return send(credentials.api,body('astra_phone_reply'));
    }));
    assert.equal(read(result).source,source);
    assert.deepEqual(Object.keys(stats),['modelMs']);
    assert(Number.isFinite(stats.modelMs)&&stats.modelMs>=0);
  }
});

test('voice timing isolates concurrent calls, includes retries and excludes counts and gaps',async t=>{
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const pending=Promise.withResolvers();
  const send=createProvider(fixture('api','api','api'),'',async(url,{body:payload})=>{
    if(url.endsWith('/input_tokens')){now+=41;return Response.json({input_tokens:8});}
    const line=JSON.parse(payload).input.at(-1).content;
    if(line==='等待')await pending.promise;
    if(line==='重试'){now+=7;throw Error('offline');}
    return {ok:true,json:async()=>{now+=12;return line;}};
  });
  const ask=(line,options)=>send(credentials.api,{...body('astra_phone_reply'),input:[{role:'user',content:line}]},options);
  const first={},second={};
  const waiting=measureVoiceRequests(first,()=>ask('等待'));
  await measureVoiceRequests(second,async()=>{
    await ask('预估',{count:true});
    assert.deepEqual(second,{});
    await assert.rejects(ask('重试'),/offline/);
    now+=23;
    assert.equal(await ask('好啦'),'好啦');
  });
  pending.resolve();
  assert.equal(await waiting,'等待');
  await ask('关闭后');
  assert.deepEqual(first,{modelMs:95});
  assert.deepEqual(second,{modelMs:19});
});

test('concurrent translators override the call scope only for captions on an all-subscription profile',async t=>{
  const profile=parseCompanion({chatSource:'subscription',callSource:'subscription',auxSource:'subscription'});
  const send=offlineProvider(t)({...profile,customProtocol:'responses',customEndpoint:custom});
  const routes=[['api','gpt-6.3-astra','medium'],['deepseek',pro,'high'],
    ['custom','custom-caption',''],['subscription','caption-choice','high']];
  await Promise.all(routes.map(async([source,model,effort])=>{
    const options={translator:{source,model,effort}};
    const caption=()=>send(credentials.api,{...body('live_caption'),model:'gpt-6-luna',reasoning:{effort:'none'}},options);
    const [direct,scoped,review]=await Promise.all([caption(),forCall(caption)(),
      forCall(()=>send(credentials.api,body('astra_call_review'),options))()]);
    assert.deepEqual(read(direct),{source,model,...(effort?{effort}:{})});
    assert.deepEqual(read(scoped),read(direct));
    assert.deepEqual(read(review),{source:'subscription',model:'',effort:'low'});
    if(source==='api')await assert.rejects(send('',body('live_caption'),options),/credential/);
  }));
});

test('only subtitles use the Codex default alongside compatible chat and DeepSeek call assistance',async t=>{
  const send=offlineProvider(t)(parseCompanion({protocol:'responses',endpoint:custom,model:'custom-chat',
    auxSource:'deepseek',auxModel:pro,apiCallEffort:'high'}));
  const options={translator:{source:'subscription',model:'',effort:'low'}};
  const [caption,frame,chat]=await Promise.all([
    forCall(()=>send('',{...body('live_caption'),model:'gpt-6-luna'},options))(),
    forCall(()=>send('',body('describe_frame'),options))(),send('',body('chat_reply'),options)
  ]);
  assert.deepEqual(read(caption),{source:'subscription',model:'',effort:'low'});
  assert.deepEqual(read(frame),{source:'deepseek',model:pro,effort:'high'});
  assert.deepEqual(read(chat),{source:'custom',model:'custom-chat'});
});

test('local recognition ignores a dormant caption service without requiring its credentials or endpoint',async t=>{
  const profile=parseCompanion({localAsr:true,voiceModel:'api-voice',auxSource:'api',auxModel:'api-aux'});
  const options={translator:{source:'custom',model:'old-translator',effort:''}};
  const send=offlineProvider(t)(profile);
  assert.equal(read(await forCall(()=>send(credentials.api,body('live_caption'),options))()).model,'api-aux');
});

test('DeepSeek uses its own Responses endpoint, system instructions, compatible options and local token counts',async()=>{
  const p=parseCompanion({protocol:'deepseek',model:pro,auxModel:pro,endpoint:'https://wrong.invalid'});
  assert.equal(contextPolicy(p).window,deepseekWindow);
  assert.equal(p.endpoint,deepseekEndpoint);
  assert(p.localAsr);
  const packets=[];
  const send=createProvider(p,credentials.custom,async(url,opts)=>{
    assert.equal(url,'https://api.deepseek.com/responses');
    assert.equal(opts.headers.Authorization,'Bearer '+credentials.deepseek);
    assert.doesNotMatch(opts.body,/prompt_cache|developer|fixture|"store"/);
    packets.push(JSON.parse(opts.body));
    return reply({out:'完成'});
  },undefined,credentials.deepseek);
  const plain=body('chat_reply');
  assert.ok((await send(credentials.api,plain,{count:true})).input_tokens>0);
  await assert.rejects(send('',{...plain,tools:[{type:'web_search'}]}));
  assert.equal(packets.length,0);
  await send(credentials.api,plain);
  assert.equal(plain.input[0].role,'developer');
  assert.equal(packets[0].input[0].role,'system');
  assert.equal(packets[0].model,pro);
  assert.equal(packets[0].reasoning.effort,'none');
  assert.equal(packets[0].text.format.name,'chat_reply');
  const photo=body('picture_reply');
  photo.input[1].content=[{type:'input_image',image_url:'data:image/jpeg;base64,/9j/2Q=='}];
  await send(credentials.api,photo);
  assert.equal(packets[1].model,flash);
  const available=await listModels({protocol:'deepseek',endpoint:custom},credentials.deepseek,async(url,options)=>{
    assert.equal(url,'https://api.deepseek.com/models');
    assert.equal(options.headers.Authorization,'Bearer '+credentials.deepseek);
    assert.equal(options.redirect,'error');
    return Response.json({data:[{id:pro},{id:flash},{id:'unknown'}]});
  });
  assert.deepEqual(available,[flash,pro]);
  for(const key of ['', 'sk-proj-test']){
    const denied=createProvider(p,'wrong',()=>assert.fail('credential leaked'),null,key);
    await assert.rejects(denied(credentials.api,plain),/credential/);
    await assert.rejects(listModels({protocol:'deepseek'},key,()=>assert.fail('credential leaked')),/credential/);
  }
  for(const invalid of [{model:'other'},{window:deepseekWindow+1},{voiceEffort:'medium'},{apiChatEffort:'xhigh'},
    {localAsr:false},{auxSource:'other'},{auxModel:'unknown'},{chatSource:'api'},{callSource:'custom',voiceModel:'other'}])
    assert.throws(()=>parseCompanion({protocol:'deepseek',...invalid}));
});

test('the custom schema downgrade stays on that service and a rejected DeepSeek key never falls back',async()=>{
  const seen=[];
  const send=createProvider(fixture('custom','deepseek','api'),credentials.custom,async(url,options)=>{
    seen.push(url);
    const request=JSON.parse(options.body);
    if(seen.length===1)return Response.json({error:{code:'json_schema'}},{status:400});
    if(seen.length===2)assert(!request.text);
    else assert(request.text.format.schema);
    if(url.startsWith(deepseekEndpoint))return Response.json({error:{code:'invalid'}},{status:401});
    return reply({out:'好'});
  },null,credentials.deepseek);
  await send(credentials.api,body('chat_reply'));
  await assert.rejects(forCall(()=>send(credentials.api,body('astra_phone_reply')))(),{http:401});
  await forCall(()=>send(credentials.api,body('astra_call_review')))();
  assert.deepEqual(seen,[custom,custom,deepseekEndpoint,officialEndpoint].map(s=>s+'/responses'));
});

test('actual chat, frame, caption and speech builders honor each row, even with a previously pinned OpenAI caption',async t=>{
  const p=installCompanion({...fixture('api','custom','deepseek'),id:'f'.repeat(32),personality:'虚构伙伴',name:'小满'});
  configureProvider(credentials.custom,undefined,credentials.deepseek);
  assert.deepEqual(captionMenu(p).map(x=>x.id),['auto']);
  const jobs=[],calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const payload=JSON.parse(options.body);
    const job=payload.text.format.name;
    const route=job==='chat_reply'?'api':job==='astra_phone_reply'?'custom':'deepseek';
    jobs.push(job);
    assert.equal(url,host[route]+'/responses');
    assert.equal(options.headers.Authorization,'Bearer '+credentials[route]);
    if(job==='describe_frame'){
      assert.equal(payload.model,flash);
      assert.match(options.body,/input_image/);
      return reply({scene:'右侧有一张橙色卡片。'});
    }
    if(job==='live_caption')assert.equal(payload.model,pro);
    if(job==='astra_phone_reply'){
      calls.push(payload.input);
      assert.doesNotMatch(options.body,/input_image|prompt_cache|subscriptionPhone/);
    }
    return reply({out:'橙色。',ja:'オレンジ色だよ。',tone:'warm',searchQuery:''});
  });
  const frame=forCall(()=>describeFrame('/9j/2Q==',true,undefined,{currentUser:'有什么颜色？'},
    (payload,options)=>request(credentials.api,payload,options)));
  const [scene,chat,caption]=await Promise.all([frame(),answer(credentials.api,[],'你好'),liveCaption(credentials.api,'オレンジ色。',{captionModel:'gpt-6-luna'})]);
  const phone=await forCall(()=>answer(credentials.api,[],'什么颜色？',{hybrid:true,language:'ja',screen:true,subscriptionView:scene}))();
  assert.equal(phone.ja,'オレンジ色だよ。');assert.equal(chat.out,caption.out);
  assert.deepEqual(jobs.sort(),['astra_phone_reply','chat_reply','describe_frame','live_caption']);
  assert.match(calls[0][1].content,/右侧有一张橙色卡片/);
  const lines=Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user',content:'第'+i+'句'}));
  await forCall(answer)(credentials.api,lines,'刚才呢？',{hybrid:true,language:'ja',time:'12:34',web:{plan:true}});
  assert.deepEqual(calls[1][0],calls[0][0]);
  assert.doesNotMatch(JSON.stringify(calls[1]),/橙色卡片/);
  const bg=calls[1][1].content;
  assert.deepEqual(JSON.parse(bg.slice(bg.indexOf('{'))).本次通话.map(row=>row[1]),lines.map(m=>m.content));
  assert(bg.indexOf('第39句')<bg.indexOf('12:34'));
});

const event=part=>'data: '+JSON.stringify(part)+'\r\n\r\n';
const delta=chunk=>event({type:'response.output_text.delta',output_index:1,delta:chunk});
test('voice timing ends once at the first usable synthesis segment on HTTP and subscription calls',async t=>{
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  const pieces=['{"out":"','你好。','到家啦。"}'];
  const result=await reply(JSON.parse(pieces.join(''))).json();
  const phone={async send(turn){
    pieces.forEach(piece=>turn.onTextDelta(piece));
    return result;
  }};
  for(const source of sourceNames){
    const send=createProvider(fixture('api',source,'api'),credentials.custom,async()=>
      new Response(pieces.map(delta).join('')+event({type:'response.completed',response:result})),null,credentials.deepseek);
    for(const early of [true,false]){
      const stats={modelMs:7};
      const options={phone,onTextDelta(piece){
        if(piece===pieces[2])assert.deepEqual(stats,{modelMs:early?207:7});
        clock+=100;
        return early&&piece!==pieces[0];
      }};
      const response=await measureVoiceRequests(stats,()=>send(credentials.api,body('astra_phone_reply'),options));
      assert.deepEqual(response,result);
      assert.deepEqual(stats,{modelMs:early?207:307});
    }
  }
});

test('Responses feeds only assistant deltas before completion, preserving the full packet, timing and cache',async()=>{
  for(const source of ['api','deepseek','custom']){
    const profile=fixture('api',source,'api');
    const first=Promise.withResolvers(),chunks=[],stats={};
    let stream;
    const send=createProvider(source==='api'?{...profile,voiceModel:'gpt-6.3-astra'}:profile,credentials.custom,async(url,options)=>{
      const packet=JSON.parse(options.body);
      assert.equal(url,host[source]+'/responses');
      assert.equal(options.headers.Authorization,'Bearer '+credentials[source]);
      assert.equal(packet.stream,true);
      assert.equal(!!packet.prompt_cache_options,source==='api');
      const header=': keepalive\r\n\r\n'+event({type:'response.reasoning_text.delta',delta:'私下推理'})+
        event({type:'response.output_item.added',output_index:0,item:{type:'message',phase:'commentary'}})+
        event({type:'response.output_text.delta',output_index:0,delta:'旁白'})+
        event({type:'response.output_item.added',output_index:2,item:{id:'partial',type:'message',phase:'partial_answer'}})+
        event({type:'response.output_text.delta',item_id:'partial',delta:'草稿'})+
        'event: response.output_text.delta\r\ndata: {"output_index":1,\r\ndata: "delta":"{\\"out\\":\\"你好"}\r\n\r\n';
      return new Response(new ReadableStream({start(controller){
        stream=controller;
        for(const byte of Buffer.from(header))controller.enqueue(Uint8Array.of(byte));
      }}),{headers:{'content-type':'text/event-stream'}});
    },undefined,credentials.deepseek);
    const response=measureVoiceRequests(stats,()=>send(credentials.api,body('astra_phone_reply'),{
      onTextDelta:chunk=>{chunks.push(chunk);first.resolve();}
    }));
    await Promise.race([first.promise,response]);
    assert.deepEqual(chunks,['{"out":"你好']);
    assert.deepEqual(stats,{});
    const result=await reply({out:'你好呀。'}).json();
    result.usage={input_tokens:17,total_tokens:26,input_tokens_details:{cached_tokens:8,cache_write_tokens:2}};
    stream.enqueue(Buffer.from(delta('呀。"}')+event({type:'response.output_text.done',text:'整段不应重发'})+
      event({type:'response.completed',response:result})));
    assert.deepEqual(await response,result);
    assert.deepEqual(chunks,['{"out":"你好','呀。"}']);
    assert(stats.modelMs>=0);
  }
});

test('custom streaming chat uses the first choice, filters reasoning and includes the trailing usage packet',async()=>{
  const chunks=[];
  const send=createProvider({...fixture('api','custom','api'),customProtocol:'chat'},credentials.custom,async(url,opts)=>{
    assert.equal(url,custom+'/chat/completions');
    const payload=JSON.parse(opts.body);
    assert.equal(payload.stream,true);
    assert.equal(payload.stream_options.include_usage,true);
    const piece=(delta,finish_reason=null)=>event({choices:[{index:0,delta,finish_reason},{index:1,delta:{content:'其他选项'}}]});
    return new Response(piece({role:'assistant',reasoning_content:'想一想'})+piece({content:'<thi'})+
      piece({content:'nk>内部</think>{"out":"你'})+
      piece({content:[{type:'reasoning',text:'内部'},{type:'text',text:'好"}'}]})+piece({},'stop')+
      event({choices:[],usage:{prompt_tokens:7,completion_tokens:5,prompt_tokens_details:{cached_tokens:4}}})+'data: [DONE]\n\n');
  });
  const result=await send('',body('astra_phone_reply'),{onTextDelta:chunk=>chunks.push(chunk)});
  assert.deepEqual(chunks,['{"out":"你','好"}']);
  assert.deepEqual(read(result),{out:'你好'});
  assert.deepEqual(result.usage,{input_tokens:7,total_tokens:12,input_tokens_details:{cached_tokens:4}});
});

test('streaming is opt-in for voice only and can accept JSON or an explicit stream rejection',async()=>{
  const sent=[],options={onTextDelta:()=>assert.fail('unexpected delta')};
  const send=createProvider(fixture('api','api','api'),'',async(url,opts)=>{
    sent.push(!!JSON.parse(opts.body).stream);
    if(sent.length===1)return Response.json({error:{param:'stream',code:'unsupported_parameter'}},{status:400});
    return reply({out:'完成'});
  });
  assert.deepEqual(read(await send('',body('astra_phone_reply'),options)),{out:'完成'});
  assert.deepEqual(read(await send('',body('astra_phone_reply'),options)),{out:'完成'});
  await send('',body('astra_phone_reply'));
  await send('',body('astra_phone_reply'),{...options,count:true});
  await send('',body('describe_frame'),options);
  await send('',body('chat_reply'),options);
  assert.deepEqual(sent,[true,false,true,false,false,false,false]);
});

test('stream transport does not resubmit an unspecified or embedded error as a second model request',async()=>{
  for(const response of [new Response('bad request',{status:400}),Response.json({error:{message:'failed'}}),
    Response.json({error:{message:'stream is not supported'}},{status:503})]){
    let calls=0;
    const send=createProvider(fixture('api','custom','api'),'',async()=>{calls++;return response;});
    await assert.rejects(send('',body('astra_phone_reply'),{onTextDelta:()=>assert.fail('unexpected delta')}),/api|provider response/);
    assert.equal(calls,1);
  }
});

test('stream failures, abort and timeout do not replay partial phone replies',async()=>{
  const profile=fixture('api','api','api');
  for(const mode of ['incomplete','failed','error','eof','abort','timeout']){
    const controller=new AbortController();
    let calls=0,cancelled=false;
    const send=createProvider(profile,'',async()=>{
      calls++;
      return new Response(new ReadableStream({start(out){
        out.enqueue(Buffer.from(delta('{"out":"半句')));
        if(mode==='eof')out.close();
        else if(mode==='error')out.enqueue(Buffer.from(event({type:'error',message:'stream unsupported'})));
        else if(mode==='incomplete'||mode==='failed')out.enqueue(Buffer.from(event({type:'response.'+mode,response:{status:mode}})));
      },cancel(){cancelled=true;}}));
    });
    const keepAlive=setTimeout(()=>controller.abort(),2000);
    try{
      const response=send('',body('astra_phone_reply'),{signal:controller.signal,timeout:mode==='timeout'?15:500,
        onTextDelta:()=>{if(mode==='abort')controller.abort();}});
      if(mode==='incomplete'||mode==='failed')assert.equal((await response).status,mode);
      else await assert.rejects(response,mode==='abort'?{name:'AbortError'}:mode==='timeout'?{name:'TimeoutError'}:/provider stream/);
      assert.equal(calls,1);
      if(mode!=='eof')assert(cancelled);
    }finally{clearTimeout(keepAlive);}
  }
});
