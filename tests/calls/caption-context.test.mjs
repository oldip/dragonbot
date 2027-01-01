import test from 'node:test';
import assert from 'node:assert/strict';
import {createCaptionContext,captionSideLimit} from '../../src/calls/caption-context.mjs';
import {liveCaption} from '../../src/chat/model.mjs';
import {createProvider,forCall} from '../../src/chat/provider.mjs';
import {installCompanion,parseCompanion} from '../../src/companion.mjs';

function complete(context,user,assistant){
  const turn=context.begin(user);
  context.append(turn,assistant);
  return {user,assistant};
}
const result=()=>Response.json({status:'completed',output:[{type:'message',content:[{text:'{"out":"她回去了。"}'}]}]});
function transcript(body){
  const content=body.input[1].content;
  return JSON.parse(typeof content==='string'?content:content.map(c=>c.text).join(''));
}

test('Luna sees the whole growing call and a constant prefix for exactly eight requests',async t=>{
  const captions=createCaptionContext(),before=[],requests=[];
  t.mock.method(globalThis,'fetch',async(_,init)=>{requests.push(JSON.parse(init.body));return result();});
  for(let i=0;i<240;i++)before.push(complete(captions,'你看到第'+i+'页了吗？','うん、見えたよ。'));
  const prefix=JSON.stringify({recent:before}).slice(0,-2);
  for(let i=0;i<9;i++){
    const user='她说了什么「'+i+'」？',turn=captions.begin(user),target='先に帰ったよ。';
    const line=await liveCaption('fixture',target,{vcSubtitle:true,...captions.forTranslation(turn)});
    assert.equal(line.out,'她回去了。');
    const body=requests.at(-1),blocks=body.input[1].content;
    assert.equal(body.model,'gpt-6-luna');assert.equal(body.store,false);assert.equal(body.tools,undefined);
    assert.deepEqual(body.prompt_cache_options,{mode:'explicit'});
    assert.equal(blocks.length,2);assert.deepEqual(blocks[0].prompt_cache_breakpoint,{mode:'explicit'});
    assert.equal(blocks[1].prompt_cache_breakpoint,undefined);
    assert.equal(blocks[0].text,i<8?prefix:JSON.stringify({recent:before}).slice(0,-2));
    assert.equal(body.input[0].content,requests[0].input[0].content);
    assert.deepEqual(transcript(body),{recent:before,current:{user,assistant:''},target});
    captions.append(turn,target);before.push({user,assistant:target});
  }
  assert.equal(requests.length,9);captions.close();
});

test('a short reaction stays separate from the caller’s topic and the caption prompt preserves ellipsis',async t=>{
  const captions=createCaptionContext(),requests=[];
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    requests.push(JSON.parse(init.body));
    return Response.json({status:'completed',output:[{type:'message',content:[{text:'{"out":"好像有。"}'}]}]});
  });
  const user='可能有内存泄漏。',target='ありそう。';
  const turn=captions.begin(user);
  const line=await liveCaption('fixture',target,{captionModel:'gpt-6-luna',...captions.forTranslation(turn)});
  assert.equal(line.out,'好像有。');
  assert.deepEqual(transcript(requests[0]),{recent:[],current:{user,assistant:''},target});
  const rules=requests[0].input[0].content;
  assert.match(rules,/短句短译.*保留省略/);
  assert.match(rules,/不复述对方的话.*不确定程度/);
  assert.match(rules,/上下文只用于消歧/);
  assert.doesNotMatch(rules,/内存泄漏|ありそう|若肯定就答/);
  captions.close();
});

test('every explicit translator gets the call prefix, speech direction and its own reasoning mode',async t=>{
  const requests=[],captions=createCaptionContext();
  const recent=Array.from({length:5},(_,i)=>complete(captions,'聊到第'+i+'轮','そうだよ。'));
  const ctx=captions.forTranslation(captions.begin('明天见？'));
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(init.headers.Authorization,'Bearer fixture');
    requests.push(JSON.parse(init.body));return result();
  });
  for(const model of ['gpt-6-luna','gpt-6.1-terra','gpt-6.3-astra']){
    for(const vcSubtitle of [false,true]){
      const reply=await liveCaption('fixture','帰ったよ。',{...ctx,vcSubtitle,captionModel:model});
      assert.equal(reply.out,'她回去了。');
      const b=requests.at(-1);
      assert.equal(b.model,model);
      assert.equal(b.reasoning.effort,model==='gpt-6.3-astra'?'low':'none');
      assert.equal(b.store,false);assert.equal(b.tools,undefined);
      assert.equal(b.input[1].content[0].prompt_cache_breakpoint.mode,'explicit');
      assert.equal(b.prompt_cache_options.mode,'explicit');
      assert.deepEqual(transcript(b),{recent,current:{user:'明天见？',assistant:''},target:'帰ったよ。'});
      assert.match(b.input[0].content,/user 说的“我”/);
      assert.equal(b.input[0].content.includes('保留已有的中文'),vcSubtitle);
    }
  }
  assert.equal(requests.length,6);
  await liveCaption('fixture','帰ったよ。',{...ctx,captionModel:'auto'});
  assert.deepEqual(requests.at(-1),requests[0]);
  captions.close();
});

test('a pinned subtitle model never silently changes model, even on denial or compact retry',async t=>{
  const calls=[],captions=createCaptionContext();
  const recent=Array.from({length:5},(_,i)=>complete(captions,'话题'+i,'そうだよ。'));
  const ctx={...captions.forTranslation(captions.begin('她呢？')),captionModel:'gpt-6.1-terra'};
  const responses=[400,200,403,404];
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    calls.push(JSON.parse(init.body));
    const status=responses.shift();return status===200?result():Response.json({error:{}},{status});
  });
  await liveCaption('fixture','帰ったよ。',ctx);
  assert.deepEqual(transcript(calls[1]).recent,recent.slice(-2));
  assert.equal(calls[1].prompt_cache_options,undefined);
  for(const http of [403,404])await assert.rejects(liveCaption('fixture','帰ったよ。',ctx),e=>e.http===http);
  assert.equal(calls.length,4);
  assert(calls.every(c=>c.model==='gpt-6.1-terra'&&c.reasoning.effort==='none'));
  captions.close();
});

test('cache grouping counts clauses, excludes partial or sensitive turns and isolates simultaneous calls',()=>{
  const a=createCaptionContext(),b=createCaptionContext();
  const old=complete(a,'谁先到的？','小夏だよ。');
  complete(a,'稍等一下','');
  complete(a,'链接 https://example.org','秘密。');
  complete(a,'不发送','验证码 123456');
  complete(a,'长'.repeat(captionSideLimit+1),'长句。');
  const solo=complete(a,'','あっ、雪だ。');
  const long=complete(a,'我的旅行计划'.repeat(60),'それは楽しそうだね。');
  const turn=a.begin('你要说什么？');
  for(let i=0;i<8;i++){
    const now=a.forTranslation(turn);
    assert.equal(now.captionPrefix,3);
    assert.deepEqual(now.captionContext.recent,[old,solo,long]);
    assert.equal(now.captionContext.current.assistant,'ね。'.repeat(i));
    a.append(turn,'ね。');
  }
  const second=b.begin('你好');
  assert.deepEqual(b.forTranslation(second).captionContext.recent,[]);
  assert.deepEqual(b.forTranslation(turn),{});
  assert.equal(a.forTranslation(a.begin('还记得吗？')).captionPrefix,4);
  a.close();assert.equal(turn.user,'');assert.equal(turn.assistant,'');
  assert.deepEqual(a.forTranslation(turn),{});assert.equal(a.begin('新问题'),undefined);
  assert.equal(b.forTranslation(second).captionContext.current.user,'你好');b.close();
});

test('an access failure or a rejected cache request never expands the fallback transcript',async t=>{
  const requests=[];
  let status;
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    requests.push(JSON.parse(init.body));
    return requests.length%2?Response.json({error:{}},{status}):result();
  });
  const captions=createCaptionContext();
  const recent=Array.from({length:5},(_,i)=>complete(captions,'旧问题'+i,'そうだよ。'));
  for(status of [400,403,404]){
    const opts=captions.forTranslation(captions.begin('她呢？'));
    assert.equal((await liveCaption('fixture','先に帰ったよ。',opts)).out,'她回去了。');
    const full=requests.at(-2),compact=requests.at(-1);
    assert.deepEqual(transcript(full).recent,recent);
    assert.equal(compact.model,status===400?'gpt-6-luna':'gpt-6.3-astra');
    assert.equal(compact.prompt_cache_options,undefined);
    assert.equal(compact.store,false);
    assert.deepEqual(transcript(compact).recent,recent.slice(-2));
    assert.doesNotMatch(JSON.stringify(compact),/旧问题0|prompt_cache_breakpoint/);
  }
  assert.equal(requests.length,6);captions.close();
});

test('directly selecting official Luna keeps subtitle breakpoints without enabling them for other providers',async()=>{
  const bodies=[];
  const provider=createProvider(parseCompanion({model:'gpt-6-luna'}),'',async(_,opts)=>{
    bodies.push(JSON.parse(opts.body));return result();
  });
  await provider('fixture',{model:'gpt-6-luna',reasoning:{effort:'none'},
    prompt_cache_options:{mode:'explicit'},text:{format:{name:'live_caption'}},
    input:[{role:'user',content:[{type:'input_text',text:'history',prompt_cache_breakpoint:{mode:'explicit'}}]}]});
  assert.equal(bodies[0].model,'gpt-6-luna');assert.equal(bodies[0].store,false);
  assert.equal(bodies[0].reasoning.effort,'none');assert.equal(bodies[0].prompt_cache_options.mode,'explicit');
  assert.equal(bodies[0].input[0].content[0].prompt_cache_breakpoint.mode,'explicit');
});

test('a call translator overrides old preferences and never falls back to the chat model on denial',async t=>{
  installCompanion({apiCallEffort:'high'});
  const translator={source:'api',model:'gpt-6.1-terra',effort:'medium'};
  const requests=[],caption=forCall(liveCaption);
  let status=200;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(init.headers.Authorization,'Bearer caption-key');
    const body=JSON.parse(init.body);
    requests.push([body.model,body.reasoning?.effort]);
    return status===200?result():Response.json({error:{}},{status});
  });
  assert.equal((await caption('caption-key','帰ったよ。',{translator,captionModel:'gpt-6-luna'})).out,'她回去了。');
  for(status of [403,404])await assert.rejects(caption('caption-key','帰ったよ。',{translator,captionModel:'auto'}),{http:status});
  assert.deepEqual(requests,Array(3).fill(['gpt-6.1-terra','medium']));
});
