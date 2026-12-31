import test from 'node:test';
import assert from 'node:assert/strict';
import {installCompanion,parseCompanion} from '../../src/companion.mjs';
import {configureProvider,explicitPhoneCache,forCall} from '../../src/chat/provider.mjs';
import {phoneAnswer} from '../../src/chat/model.mjs';

const profile={chatSource:'api',callSource:'api',localAsr:true,voiceModel:'gpt-6-luna',voiceEffort:'none'};
installCompanion({...profile,id:'a'.repeat(32),name:'小满',personality:'虚构的旅行伙伴'});
configureProvider('');
const ask=forCall(phoneAnswer);

test('only supported official OpenAI local speech models select explicit breakpoints',()=>{
  for(const voiceModel of ['gpt-6-luna','gpt-6.1-terra','gpt-6.3-astra','gpt-5.6'])
    assert.equal(explicitPhoneCache(parseCompanion({...profile,voiceModel})),true);
  for(const voiceModel of ['gpt-5.5','gpt-4.1','other'])assert.equal(explicitPhoneCache({...profile,voiceModel}),false);
  for(const callSource of ['custom','subscription','deepseek'])assert.equal(explicitPhoneCache({...profile,callSource}),false);
  assert.equal(explicitPhoneCache({...profile,localAsr:false}),false);
});

test('OpenAI checkpoints resume at the same transcript boundaries and never include changing data',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const req=JSON.parse(opts.body);
    assert.equal(req.model,profile.voiceModel);
    assert.equal(req.reasoning.effort,'none');
    assert.equal(req.store,false);
    assert.deepEqual(req.prompt_cache_options,{mode:'explicit'});
    requests.push(req.input);
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',
      text:JSON.stringify({out:'小船好看。',tone:'warm',searchQuery:''})}]}]});
  });
  const prior=[{role:'user',content:'之前想去公园。'},{role:'assistant',content:'带上水彩笔吧。'}];
  const lines=Array.from({length:1000},(_,i)=>({role:i%2?'assistant':'user',content:'第'+i+'句「帆船」，"我" 🎨'}));
  const prefixes=new Map();
  for(const length of [0,1,7,8,9,15,16,17,23,24,25,32,33,360,1000]){
    await ask('fixture',[...prior,...lines.slice(0,length)],'要涂什么颜色？',{
      beforeCall:prior.length,language:'zh',summary:'上次画船',time:'时间'+length,
      notes:[{text:'动态记忆'+length}],web:{plan:true},
      ...(length%2?{screen:true,subscriptionView:'当前画面（约1秒前拍摄）：共享画面'+length+'\n此前画面（约6秒前，仅作回忆）：一只纸船。'}:{})});
    const [system,bg,last]=requests.at(-1);
    assert.deepEqual(system,requests[0][0]);
    assert.equal(last.content,'要涂什么颜色？');
    assert.equal(bg.role,'user');
    const chunks=bg.content;
    assert.equal(chunks.at(-1).prompt_cache_breakpoint,undefined);
    assert.equal(chunks.filter(c=>c.prompt_cache_breakpoint).length,Math.min(4,1+Math.floor(length/8)));
    let raw='';
    for(const [i,c] of chunks.entries()){
      raw+=c.text;
      if(!c.prompt_cache_breakpoint)continue;
      assert.doesNotMatch(raw,/时间|动态记忆|共享画面|一只纸船/);
      if(prefixes.has(i))assert.equal(raw,prefixes.get(i));
      prefixes.set(i,raw);
    }
    const data=JSON.parse(raw.slice(raw.indexOf('{')));
    assert.equal(data.本机时间,'时间'+length);
    if(length%2)assert.match(data.画面记录,/当前画面.*共享画面.*\n此前画面.*一只纸船/);
    else assert.equal(data.画面记录,undefined);
    assert.equal(data.允许搜索,length%2===0);
    assert.deepEqual(data.通话前的近期对话,[['对方',prior[0].content],['我',prior[1].content]]);
    assert.deepEqual(data.本次通话,lines.slice(0,length).map(m=>[m.role==='user'?'对方':'我',m.content]));
  }
});
