import test from 'node:test';
import assert from 'node:assert/strict';
import {installCompanion} from '../../src/companion.mjs';
import {phoneAnswer} from '../../src/chat/model.mjs';
import {configureProvider,forCall} from '../../src/chat/provider.mjs';
import {history,initial} from '../../src/memory/memory.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';

installCompanion({id:'d'.repeat(32),name:'小蓝',personality:'虚构的伙伴',voiceStyle:'轻快',
  chatSource:'api',callSource:'deepseek',auxSource:'api',auxModel:'other-fixture'});
configureProvider('',undefined,'fixture');
const previous=history([{user:'猫猫叫什么？',assistant:'它叫蓝莓。'}]);
const ask=forCall(phoneAnswer);
const reply=ctx=>ask('',previous,'那它几岁了？',{language:'ja',...ctx});
const line={out:'两岁啦。',ja:'二歳だよ。',tone:'warm',searchQuery:''};
const result=text=>Response.json({status:'completed',output_text:typeof text==='string'?text:JSON.stringify(text),
  usage:{total_tokens:17,input_tokens:12,input_tokens_details:{cached_tokens:5,cache_write_tokens:2}}});

function simulate(t,respond){
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const body=JSON.parse(init.body);
    requests.push(body);
    assert.equal(url,'https://api.deepseek.com/responses');
    assert.equal(body.model,'deepseek-flash');
    assert.equal(body.text.format.name,'astra_phone_reply');
    return respond(requests.length);
  });
  return requests;
}

for(const [name,bad] of [['prose','两岁了呀。'],['missing kana',{...line,ja:'二岁。'}]]){
  test('DeepSeek repairs '+name+' once on the call model with quoted history and no animation request',async t=>{
    const requests=simulate(t,n=>result(n===1?bad:line));
    const response=await reply({});
    assert.equal(response.ja,line.ja);
    assert.equal(response.out,line.out);
    assert.equal(response.tokens,34);
    assert.deepEqual(response.usage,{input:24,cached:10,written:4});
    assert.equal(requests.length,2);
    assert.equal(requests[1].input[0].content,requests[0].input[0].content);
    assert(requests[1].input[1].content.startsWith(requests[0].input[1].content));
    assert.ok(!requests[0].text.format.schema.required.includes('reaction'));
    assert.ok(!Object.hasOwn(requests[1].text.format.schema.properties,'reaction'));
    assert.ok(!JSON.stringify(requests[1].input).includes(bad.ja??bad));
    for(const {input} of requests){
      assert.ok(!input.some(m=>m.role==='assistant'));
      const background=JSON.stringify(input.filter(m=>m.role==='user'));
      for(const turn of previous)assert.ok(background.includes(turn.content));
      assert.ok(background.includes('那它几岁了？'));
    }
  });
}

function background(req){
  const raw=req.input[1].content;
  return JSON.parse(raw.slice(raw.indexOf('{')));
}
function streamed(parts,final=parts.join('')){
  const output=[{type:'message',phase:'commentary',content:[{type:'output_text',text:'先想一想'}]},
    {type:'message',phase:'final_answer',content:[{type:'output_text',text:final}]}];
  const events=[...parts.map(delta=>({type:'response.output_text.delta',delta})),
    {type:'response.completed',response:{status:'completed',output,usage:{total_tokens:17,input_tokens:12}}}];
  return new Response(events.map(ev=>'data: '+JSON.stringify(ev)+'\n\n').join(''),
    {headers:{'content-type':'text/event-stream'}});
}

test('a streamed Mandarin reply decodes split escapes and surrogate pairs, without waiting for the last line',async t=>{
  const sentence='她说"两岁"。\n🐈\\小猫。';
  const raw=JSON.stringify({tone:'tease',searchQuery:'',out:sentence})
    .replace('岁','\\u5c81').replace('🐈','\\ud83d\\udc08');
  const requests=simulate(t,()=>streamed([...raw]));
  const drafts=[];
  const res=await reply({language:'zh',onSpeechText:d=>{drafts.push(d);}});
  assert.equal(requests[0].stream,true);
  const keys=['tone','searchQuery','out'];
  assert.deepEqual(requests[0].text.format.schema.required,keys);
  assert.deepEqual(Object.keys(background(requests[0]).本轮只返回JSON对象),keys);
  assert.deepEqual(drafts,[...sentence].map((_,i)=>({text:[...sentence].slice(0,i+1).join(''),tone:'tease'})));
  assert.equal(res.out,sentence);
  assert.equal(res.tokens,17);
  assert.equal(res.usage.input,12);
});

test('Japanese speech starts once before the subtitle, with matching schema and examples',async t=>{
  const requests=simulate(t,()=>streamed(['{"tone":"soft","searchQuery":"","ja":"二歳だよ。',
    'かわいいでしょ？",','"out":"两岁了。很可爱吧？"}']));
  const drafts=[];
  const res=await reply({onSpeechText:d=>{drafts.push(d);return true;}});
  const keys=['tone','searchQuery','ja','out'];
  assert.deepEqual(requests[0].text.format.schema.required,keys);
  assert.deepEqual(Object.keys(background(requests[0]).本轮只返回JSON对象),keys);
  assert.match(requests[0].input[0].content,/tone、searchQuery、ja、out/);
  assert.deepEqual(drafts,[{text:'二歳だよ。',tone:'soft',complete:false}]);
  assert.equal(res.ja,'二歳だよ。かわいいでしょ？');
  assert.equal(res.out,'两岁了。很可爱吧？');
});

test('the Japanese closing quote releases a short line without punctuation, even with split escapes',async t=>{
  const ja='ねえ"猫"だよ🐈';
  const raw=JSON.stringify({tone:'warm',searchQuery:'',ja,out:'我说，是猫呀。'})
    .replace('猫','\\u732b').replace('🐈','\\ud83d\\udc08');
  const requests=simulate(t,()=>streamed([...raw]));
  const drafts=[];
  const res=await reply({onSpeechText:d=>{drafts.push(d);return d.complete;}});
  const expected=[...ja].map((_,i)=>({text:[...ja].slice(0,i+1).join(''),tone:'warm',complete:false}));
  assert.deepEqual(drafts,[...expected,{text:ja,tone:'warm',complete:true}]);
  assert.equal(res.ja,ja);
  assert.equal(res.out,'我说，是猫呀。');
  assert.equal(requests.length,1);
});

test('Japanese completion can share a packet with a partial subtitle without reading or repeating it',async t=>{
  const raw='{"tone":"bright","searchQuery":"","ja":"ねこだよ" , "out" : "\\u5c0f猫呀"}';
  const cuts=['" ,','"ou','"out" : "\\u','\\u5c0f猫'].map(mark=>raw.indexOf(mark)+mark.length);
  simulate(t,n=>streamed([raw.slice(0,cuts[n-1]),raw.slice(cuts[n-1],-1),'}']));
  for(const _ of cuts){
    const drafts=[];
    const res=await reply({onSpeechText:d=>{drafts.push(d);return false;}});
    assert.deepEqual(drafts,[{text:'ねこだよ',tone:'bright',complete:true}]);
    assert.equal(res.out,'小猫呀');
  }
});

test('local proactive Japanese also generates speech first but waits, and legacy or search replies never start early',async t=>{
  const cases=[
    ['{"tone":"warm","searchQuery":"","ja":"いいね",','"out":"好呀"}'],
    ['{"tone":"warm","searchQuery":"","out":"好呀",','"ja":"いいね','"}'],
    ['{"tone":"warm","searchQuery":"猫的年龄","ja":"探すよ",','"out":"查一查"}'],
    ['{"tone":"warm","ja":"いいね",','"out":"好呀","searchQuery":""}']
  ];
  const requests=simulate(t,n=>n===1?result(cases[0].join('')):streamed(cases[n-1]));
  const drafts=[];
  for(let i=0;i<cases.length;i++){
    const res=await reply({proactive:i===0,audioOnly:i===0,web:{plan:true},onSpeechText:d=>drafts.push(d)});
    if(i===2)assert.equal(res.searchQuery,'猫的年龄');
    else assert.equal(res.ja,'いいね');
  }
  assert.deepEqual(requests[0].text.format.schema.required,['tone','searchQuery','ja','out']);
  assert.deepEqual(requests.map(r=>r.stream),[false,true,true,true]);
  assert.deepEqual(drafts,[]);
});

test('accepted Japanese speech cannot be extended after closure, revised, or committed with invalid subtitles',async t=>{
  const prefix='{"tone":"quiet","searchQuery":"","ja":"おやすみ"';
  const finals=[prefix.replace('おやすみ','おやすみなさい')+',"out":"晚安"}',
    prefix.replace('quiet','bright')+',"out":"晚安"}',
    prefix.replace('おやすみ','おはよう')+',"out":"早安"}',
    prefix+',"out":"晚安","out":"早安"}',prefix+',"out":""}',prefix+'}',prefix+',"out":{} }',
    prefix.replace('searchQuery":""','searchQuery":"晚安"')+',"out":"晚安"}'];
  const requests=simulate(t,n=>streamed([prefix],finals[n-1]));
  for(const _ of finals){
    const drafts=[];
    await assert.rejects(reply({onSpeechText:d=>{drafts.push(d);return true;}}),{code:'call_format'});
    assert.deepEqual(drafts,[{text:'おやすみ',tone:'quiet',complete:true}]);
  }
  assert.equal(requests.length,finals.length);
});

test('search requests, unknown tone, malformed prefixes and legacy field order do not speak early',async t=>{
  const cases=[
    '{"tone":"quiet","searchQuery":"猫的年龄","out":"查一查。"}',
    '{"tone":"other","searchQuery":"","out":"好呀。"}',
    '{"tone":"warm","out":"忘了先说是否搜索。","searchQuery":""}',
    '{"out":"晚点说。","tone":"warm","searchQuery":""}',
    '{"wrapper":{"tone":"warm","searchQuery":"","out":"藏起来。"}}',
    '{"tone":"warm","tone":"warm","searchQuery":"","out":"重复。"}'
  ];
  const requests=simulate(t,n=>streamed([cases[n-1]],n>4?JSON.stringify(line):cases[n-1]));
  const drafts=[];
  for(let i=0;i<cases.length;i++){
    const res=await reply({language:'zh',web:{plan:true},onSpeechText:d=>drafts.push(d)});
    if(i===0)assert.equal(res.searchQuery,'猫的年龄');
  }
  assert.deepEqual(drafts,[]);
  assert.equal(requests.length,cases.length);
});

test('a complete single event avoids an unnecessary cut, and a stale dialogue cannot start synthesis',async t=>{
  const raw='{"tone":"warm","searchQuery":"","out":"我看见小猫了。它在晒太阳。"}';
  const requests=simulate(t,n=>streamed(n===1?[raw]:[raw.slice(0,-8),raw.slice(-8)]));
  const draft=[];
  let hooks;
  const bot=createDialogue({owner:'fixture',report(){},send:()=>assert.fail('no QQ'),
    openStorage:()=>({load:()=>({...initial(Date.now()),webMode:'off'}),save(){}}),
    voiceFactory:h=>{hooks=h;return {stop(){}}},ask:(messages,text,ctx)=>ask('',messages,text,ctx)});
  bot.localReady('paused');t.after(()=>bot.disconnect());
  const ctx={question:'小猫在做什么？',hybrid:true,language:'zh',history:[],alive:()=>true,
    onSpeechText:d=>{draft.push(d);return true;}};
  assert.equal((await hooks.delegate(ctx)).out,JSON.parse(raw).out);
  assert.equal(draft.length,0);
  assert.equal((await hooks.delegate(ctx)).out,JSON.parse(raw).out);
  assert.equal(draft.length,1);
  assert.equal(await hooks.delegate({...ctx,alive:()=>false}),'');
  assert.equal(draft.length,1);
  assert.deepEqual(requests.map(r=>r.stream),[true,true]);
});
test('a bad final response cannot replay or revise speech already dispatched to the synthesizer',async t=>{
  const prefix='{"tone":"warm","searchQuery":"","out":"两岁了。';
  const finals=[prefix,prefix+'","out":"两岁了。"}',prefix.replace('两','三')+'"}'];
  const requests=simulate(t,n=>streamed([prefix],finals[n-1]));
  for(const _ of finals){
    await assert.rejects(reply({language:'zh',onSpeechText:()=>true}),{code:'call_format'});
  }
  assert.equal(requests.length,finals.length);
});

test('nested or duplicate fields cannot be used for the final clip after a streamed response',async t=>{
  const invalid=['{"tone":"soft","searchQuery":"","out":"这句不播。","nested":{"out":"这句也不播。"}}',
    '{"tone":"soft","searchQuery":"年龄","out":"不要念出来。","searchQuery":""}'];
  simulate(t,n=>streamed([invalid[n-1]]));
  const drafts=[];
  await assert.rejects(reply({language:'zh',onSpeechText:d=>drafts.push(d)}),{code:'call_format'});
  assert.deepEqual(drafts,[]);
});

test('malformed speech may still retry before any early synthesis, and proactive speech stays non-streaming',async t=>{
  const requests=simulate(t,n=>n===1?streamed(['{"tone":"warm","searchQuery":"","out":"两']):result(line));
  const drafts=[];
  const options={language:'zh',onSpeechText:d=>{drafts.push(d);return false;}};
  const res=await reply(options);
  assert.equal(res.out,line.out);
  assert.equal(res.tokens,34);
  await reply({...options,proactive:true,audioOnly:true});
  assert.deepEqual(requests.map(req=>req.stream),[true,true,false]);
  assert.deepEqual(drafts,[{tone:'warm',text:'两'}]);
});

test('only the current turn gets timed visual notes, with no false present after a missed capture',async t=>{
  const requests=simulate(t,()=>result(line));
  const saved=[];
  let hooks;
  const bot=createDialogue({owner:'fixture',report(){},send:()=>assert.fail('no QQ'),
    openStorage:()=>({load:()=>({...initial(Date.now()),webMode:'off'}),save:data=>saved.push(JSON.stringify(data))}),
    voiceFactory:h=>{hooks=h;return {stop(){}}},ask:(messages,text,ctx)=>ask('',messages,text,ctx)});
  bot.localReady('paused');t.after(()=>bot.disconnect());
  const args={hybrid:true,language:'zh',alive:()=>true,history:[],callContext:await hooks.readContext()};
  const old='此前画面（约7秒前，仅作回忆）：手里举着一个双层汉堡。';
  const timed='当前画面（约1秒前拍摄）：手边有餐巾纸。\n'+old;
  const missing='本轮未取得新画面，以下仅作回忆。\n'+old;
  const question='我手里刚才拿的是什么？';
  const first=await hooks.delegate({...args,question,subscriptionView:timed});
  await hooks.delegate({...args,question:'现在还能看到吗？',subscriptionView:missing});
  assert.equal(await hooks.delegate({...args,proactive:true,scene:true,subscriptionView:missing}),null);
  await hooks.delegate({...args,question:'再看看。',subscriptionView:timed+'验证码是998877。'});
  await hooks.delegate({...args,question:'继续聊吧。'});
  assert.equal(requests.length,4);
  assert.match(requests[0].input[0].content,/此前画面.*没取得新画面/);
  assert.equal(background(requests[0]).画面记录,timed);
  assert.equal(background(requests[1]).画面记录,missing);
  for(const req of requests){
    assert.deepEqual(req.input[0],requests[0].input[0]);
    assert.deepEqual(background(req).本次通话,[]);
    assert.equal(background(req).当前画面,undefined);
  }
  assert.doesNotMatch(JSON.stringify(requests.slice(2)),/汉堡|餐巾纸|998877/);
  await hooks.onCommit([{user:question,assistant:first.out}],args.callContext);
  assert.ok(saved.at(-1)?.includes(question));
  assert.doesNotMatch(JSON.stringify([saved,await hooks.readContext()]),/汉堡|餐巾纸|998877/);
});
test('DeepSeek keeps a shared prefix across the clock, recall, screen changes and search permissions',async t=>{
  const requests=simulate(t,()=>result(line));
  const pairs=Array.from({length:181},(_,i)=>({user:'今天画第'+i+'页。',assistant:'给第'+i+'页画颗星吧。'}));
  const first={language:'zh',time:'周三 20:01',beforeCall:previous.length,summary:'收集小画册',callSummary:'聊到封面',
    notes:[{text:'喜欢纸船'}],web:{plan:true}};
  await ask('',[...previous,...history(pairs.slice(0,-1))],'还想画吗？',first);
  await ask('',[...previous,...history(pairs)],'看，画好了！',{...first,time:'周三 20:02',notes:[{text:'喜欢飞艇'}],
    callRecall:[['好久以前','画过飞艇']],screen:true,subscriptionView:'桌上有一幅水彩画。'});
  const [a,b]=requests;
  assert.deepEqual(a.input[0],b.input[0]);
  const head=a.input[1].content.split('],"本机时间"')[0];
  assert(head.includes('给第179页画颗星吧。'));
  assert(b.input[1].content.startsWith(head));
  assert.doesNotMatch(head,/周三|纸船|飞艇|当前画面/);
  const x=background(a),y=background(b);
  assert.equal(x.允许搜索,true);
  assert.equal(y.允许搜索,false);
  assert.equal(y.画面来源,'共享屏幕');
  assert.deepEqual(y.通话前的近期对话,[['对方','猫猫叫什么？'],['我','它叫蓝莓。']]);
  assert.equal(y.本次通话.length,362);
  assert.deepEqual(y.本次通话.slice(0,-2),x.本次通话);
  assert.deepEqual(y.相关记忆,['喜欢飞艇']);
  assert.equal(b.input.at(-1).content,'看，画好了！');
});

test('DeepSeek quotes all played lines in order for replies and quiet moments, and rejects stale call snapshots',async t=>{
  const requests=simulate(t,()=>result(line));
  let hooks;
  const turns=[{user:'之前的周末去了哪？',assistant:'去了湖边。'}];
  const bot=createDialogue({owner:'fixture',report(){},send:()=>assert.fail('no QQ'),
    openStorage:()=>({load:()=>({...initial(Date.now()),turns,webMode:'off'}),save(){}}),
    voiceFactory:h=>{hooks=h;return {stop(){}}},ask:(messages,text,ctx)=>ask('',messages,text,ctx)});
  bot.localReady('paused');t.after(()=>bot.disconnect());
  const callContext=await hooks.readContext();
  const pairs=Array.from({length:9},(_,i)=>({user:i?'然后呢'+i:'小船叫紫苏汽水。',assistant:'第'+i+'页画好了。'}));
  const callTimeline=[pairs[0],{assistant:'船帆要不要涂成蓝色？'},...pairs.slice(1),
    {user:'密码是不能发送的内容',assistant:'略。'},{assistant:'https://example.org/'}];
  const args={hybrid:true,language:'zh',alive:()=>true,history:pairs,callTimeline,callContext};
  await hooks.delegate({...args,question:'我刚才说小船叫什么？'});
  await hooks.delegate({...args,proactive:true,audioOnly:true,topicContext:callContext});
  assert.equal(requests.length,2);
  const a=background(requests[0]),b=background(requests[1]);
  assert.deepEqual(a.本次通话,b.本次通话);
  assert.equal(a.本次通话.length,19);
  assert.deepEqual(a.本次通话[0],['对方','小船叫紫苏汽水。']);
  assert.deepEqual(a.本次通话[2],['我','船帆要不要涂成蓝色？']);
  assert.doesNotMatch(JSON.stringify(requests),/不能发送的内容|example\.org/);
  assert.equal(a.通话前的近期对话.length,2);
  bot.disconnect();bot.localReady('paused');
  assert.equal(await hooks.delegate({...args,question:'刚才说什么？'}),'');
  assert.equal(await hooks.delegate({...args,proactive:true,audioOnly:true,topicContext:callContext}),null);
  assert.equal(requests.length,2);
  const fresh=await hooks.readContext();
  await hooks.delegate({...args,history:[],callTimeline:[],callContext:fresh,question:'重新开始吧。'});
  assert.deepEqual(background(requests[2]).本次通话,[]);
  assert.doesNotMatch(JSON.stringify(requests[2]),/紫苏汽水|船帆/);
});

test('two unusable DeepSeek replies end the turn with a format error, not a retry loop',async t=>{
  const requests=simulate(t,()=>result('not JSON'));
  await assert.rejects(reply({language:'zh'}),{code:'call_format'});
  assert.equal(requests.length,2);
});

test('search plans and deliberate silence allow empty speech without a retry',async t=>{
  const requests=simulate(t,n=>result({out:'',ja:'',tone:'quiet',searchQuery:n===1?'猫的年龄':''}));
  assert.equal((await reply({web:{plan:true}})).searchQuery,'猫的年龄');
  assert.equal((await reply({proactive:true,audioOnly:true})).out,'');
  assert.equal(requests.length,2);
});

for(const [name,response,proactive=false] of [
  ['HTTP failure',()=>Response.json({error:{}},{status:503})],
  ['truncated output',()=>Response.json({status:'incomplete',output_text:'{'})],
  ['refusal',()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'declined'}]}]})],
  ['cancelled turn',ac=>{ac.abort();return result('discarded');}],
  ['broken proactive reply',()=>result('not JSON'),true]
]){
  test('DeepSeek skips retries on '+name,async t=>{
    const ac=new AbortController();
    const requests=simulate(t,()=>response(ac));
    await assert.rejects(reply({signal:ac.signal,proactive,audioOnly:proactive}));
    assert.equal(requests.length,1);
  });
}
