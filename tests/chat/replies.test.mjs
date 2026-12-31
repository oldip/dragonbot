import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {QQBot} from '@tencent-connect/qqbot-nodejs';
import {dispatchEvent} from '@tencent-connect/qqbot-nodejs/protocol';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {chineseFor} from '../../src/chinese.mjs';
import {answer} from '../../src/chat/model.mjs';
import {openVault} from '../../src/memory/vault.mjs';
import {planReply,preview,pauseMs,typingPause,sendQQ} from '../../src/chat/replies.mjs';

const three={out:'等一下',more:['你把椅子怎么了？','……借我开一圈。'],late:true,tokens:45};
const msg=(content,messageId='a',id='owner',kind='c2c')=>({
  kind,author:{id},messageId,content,replyTarget:{scope:kind,targetId:id,msgId:messageId}
});
function fixture(custom={}){
  const states=[],sent=[],pauses=[],requests=[];
  let saved;
  const storage={load:()=>structuredClone(saved),save:value=>{saved=structuredClone(value);}};
  const config={owner:'owner',report:(name,d)=>states.push({name,...d}),
    openStorage:()=>storage,
    send:async(target,text,seq)=>sent.push([target.msgId,text,seq]),
    pause:async ms=>{pauses.push(ms);},
    ask:async(history,text,ctx)=>{
      requests.push({history,text,ctx});
      return requests.length===1?three:{out:'听着呢。'};
    },...custom};
  function start(){const bot=createDialogue(config);bot.ready();return bot;}
  return {bot:start(),start,states,sent,pauses,requests,storage};
}

test('private text and new call turns use the companion script, but keep QQ commands and links literal',async()=>{
  assert.equal(chineseFor({name:'Astra',id:'another'}),undefined);
  for(const [profile,expected] of [[{id:'astra'},'廣東話和頭髮'],[{promptPreset:'whale'},'广东话和头发']]){
    const chinese=chineseFor(profile);
    const suffix=' OK /B站 回复 关 /中文通话 /B站 游戏 /声线 银月';
    assert.equal(chinese.text('https://example.test/发'),'https://example.test/发');
    let call;
    const x=fixture({chinese,voiceFactory:hooks=>{call=hooks;},ask:async()=>({out:'广东话和頭髮'+suffix})});
    await x.bot.handle(msg('你好呀'));
    assert.equal(x.sent[0][1],expected+suffix);
    assert.equal(x.storage.load().turns[0].assistant,expected+suffix);
    await call.onCommit([{user:'广东话和頭髮',assistant:'廣東話和头发'}],await call.readContext());
    const turn=x.storage.load().turns.at(-1);
    assert.equal(turn.user,expected);assert.equal(turn.assistant,expected);
  }
});

test('Pauses occur only for distinct, explicitly separated short messages',()=>{
  for(const out of ['早安','换行\n还在一条里','一\n二\n三','👩‍💻']){
    assert.deepEqual(planReply({out,more:['  ',out],late:true}),{parts:[out],natural:false,late:false});
  }
  assert.deepEqual(planReply({out:'一',more:['二','三','四']}),{parts:['一','二','三'],natural:true,late:false});
  assert.deepEqual(planReply({out:'一',more:['二','二']}).parts,['一','二']);
  assert.deepEqual(planReply(three,false).parts,[[three.out,...three.more].join('\n')]);
  for(const out of ['- 一项\n- 第二项','1. 第一项','1、第一项','一）第一项','|列|值|','参考 https://example.test','~~~js\nhi\n~~~',
      '\x60\x60\x60js\nhi\n\x60\x60\x60','很长'.repeat(180)]){
    assert.deepEqual(planReply({out,more:['小结']}).parts,[out+'\n小结']);
  }
  assert.throws(()=>planReply(' '));
});

test('Length fallback caps at three parts without tearing emoji or adding a typing pause',()=>{
  const a='银'.repeat(1499)+'👩‍💻'+'🐉'.repeat(1490);
  const result=planReply(a);
  assert.equal(result.parts.length,2);
  assert.equal(result.parts[1].startsWith('👩‍💻'),true);
  assert.equal(result.parts.join(''),a);
  assert.equal(result.natural,false);
  const b=planReply('🐉'.repeat(4501),false).parts;
  assert.equal(b.length,3);
  assert.ok(b.every(s=>Array.from(s).length<=1500));
  assert.match(b[2],/继续/);
  assert.equal(planReply('字'.repeat(4500)).parts.join('').length,4500);
});

test('Typing delay scales with visible length and can be cancelled immediately',async()=>{
  const low=()=>0, high=()=>1;
  assert.equal(pauseMs('👩‍💻',false,low),pauseMs('龙',false,low));
  assert.ok(pauseMs('好',false,low)>=550);
  assert.ok(pauseMs('好',false,high)<pauseMs('好吧那我来',false,low));
  assert.ok(pauseMs('好',true,low)>=2000);
  assert.ok(pauseMs('字'.repeat(300),true,high)<5000);
  const ctrl=new AbortController();
  const p=typingPause(30000,ctrl.signal);
  ctrl.abort();
  await p;
});

test('Three parts use one call and one turn, including the encrypted prefix at each pause',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'astra-replies-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const vault=openVault(folder,randomBytes(32),'fixture','owner');
  const checkpoints=[];
  const x=fixture({openStorage:()=>vault,pause:async ms=>checkpoints.push(vault.load().turns[0].assistant)});
  await x.bot.handle(msg('试车吗？'));
  assert.deepEqual(x.sent,[['a',three.out,1],['a',three.more[0],2],['a',three.more[1],3]]);
  assert.equal(x.requests.length,1);
  assert.deepEqual(checkpoints,[three.out,three.out+'\n'+three.more[0]]);
  assert.equal(x.states.at(-1).calls,1);
  assert.equal(x.states.at(-1).handled,1);
  assert.equal(x.states.at(-1).bubbles,3);
  assert.equal(x.states.at(-1).turns,1);
  assert.equal(x.states.at(-1).tokens,45);
  const combined=[three.out,...three.more].join('\n');
  assert.deepEqual(vault.load().turns,[{user:'试车吗？',assistant:combined}]);
  await x.start().handle(msg('然后呢？','b'));
  assert.deepEqual(x.requests[1].history,[{role:'user',content:'试车吗？'},{role:'assistant',content:combined}]);
});

test('A new owner message cuts the wait short, and the next call sees only sent words', {timeout:3000},async()=>{
  const started=Promise.withResolvers();
  const x=fixture({pause:async(ms,signal)=>{started.resolve();await typingPause(30000,signal);}});
  const first=x.bot.handle(msg('试车吗？'));
  await started.promise;
  const next=x.bot.handle(msg('先听我说','b'));
  await Promise.all([first,next]);
  assert.deepEqual(x.sent,[['a',three.out,1],['b','听着呢。',1]]);
  assert.equal(x.requests[1].history.at(-1).content,three.out);
  assert.equal(x.storage.load().turns[0].assistant,three.out);
  assert.equal(x.states.at(-1).bubbles,2);
});

test('Foreign messages, duplicates and untrusted targets cannot interrupt a reply',async()=>{
  const x=fixture({pause:async(ms,signal)=>{
    await x.bot.handle(msg('重发','a'));
    await x.bot.handle(msg('群','b','owner','group'));
    await x.bot.handle(msg('路人','c','stranger'));
    await x.bot.handle({...msg('伪造','d'),replyTarget:msg('','d','stranger').replyTarget});
    assert.equal(signal.aborted,false);
  }});
  await x.bot.handle(msg('试车吗？'));
  assert.equal(x.requests.length,1);
  assert.equal(x.sent.length,3);
});

test('Disconnect, time jump or failure during a send cannot cause a ghost follow-up',async()=>{
  for(const reason of ['offline','sleep','back','fail']){
    let time=Date.now();
    const attempts=[];
    const x=fixture({now:()=>time,
      pause:async()=>{
        if(reason==='offline'){x.bot.disconnect();x.bot.ready();}
        if(reason==='sleep')time+=3600000;
        if(reason==='back')time-=5000;
      },
      send:async(target,s,i)=>{attempts.push(i);if(i===2)throw Error('send refused');}
    });
    await x.bot.handle(msg('试车吗？'));
    assert.deepEqual(attempts,reason==='fail'?[1,2]:[1]);
    assert.equal(x.storage.load().turns[0].assistant,three.out);
    if(reason==='fail')assert.equal(x.states.at(-1).name,'sendError');
    await x.start().handle(msg('再说说','b'));
    assert.equal(x.requests[1].history.at(-1).content,three.out);
  }
});

test('Real SDK sends three replies with one incoming ID, unique sequences and measured delays',async t=>{
  const sdk=new QQBot({appId:'123456',appSecret:'offline-fixture',markdownSupport:false});
  const api=[];
  sdk.tokenManager.getAccessToken=async()=>'local-fixture';
  sdk.apiClient.request=async(token,method,path,body)=>{
    api.push({method,path,body,at:performance.now()});
    return {id:'r'+api.length,timestamp:Date.now()};
  };
  const x=fixture({send:(...args)=>sendQQ(sdk,...args),pause:typingPause});
  sdk.on('message',(_,m)=>x.bot.handle(m));
  const ev=dispatchEvent('C2C_MESSAGE_CREATE',{author:{user_openid:'owner'},id:'original',
    content:'/连发 测试',timestamp:new Date().toISOString()},'offline');
  await sdk.handleInboundMessage(ev.msg);
  assert.equal(x.requests.length,0);
  assert.equal(x.storage.load().turns.length,0);
  assert.equal(api.length,3);
  assert.deepEqual(api.map(a=>a.body.content),[preview.out,...preview.more]);
  assert.deepEqual(api.map(a=>a.body.msg_seq),[1,2,3]);
  for(const {method,path,body} of api){
    assert.equal(method,'POST');
    assert.equal(path,'/v2/users/owner/messages');
    assert.equal(body.msg_id,'original');
    assert.equal(body.msg_type,0);
  }
  const gaps=[1,2].map(i=>Math.round(api[i].at-api[i-1].at));
  t.diagnostic('Observed gaps (ms) '+gaps.join(', '));
  assert.ok(gaps[0]>=500&&gaps[1]>=1950);
});
test('Only anchored group replies accept sequences four and five',async()=>{
  const sent=[];
  const bot={send:async packet=>({id:sent.push(packet.extra.msg_seq)}),sendText:async()=>({id:'push'})};
  const group={scope:'group',targetId:'room',msgId:'original'};
  for(const seq of [1,2,3,4,5])await sendQQ(bot,group,'test',seq);
  for(const seq of [0,1.5,6,undefined])await assert.rejects(sendQQ(bot,group,'bad',seq),/sequence/);
  for(const seq of [4,5])await assert.rejects(sendQQ(bot,msg('test').replyTarget,'bad',seq),/sequence/);
  const push={scope:'group',targetId:'room'};
  await assert.rejects(sendQQ(bot,push,'bad',1),/anchor/);
  assert.equal((await sendQQ(bot,push,'test')).id,'push');
  assert.deepEqual(sent,[1,2,3,4,5]);
});

test('One unconfirmed send stops the chain and never turns into a proactive push',async()=>{
  const requests=[];
  const fake={send:async b=>{requests.push(b);return {};},sendText:async()=>{throw Error('push');}};
  const target=msg('test').replyTarget;
  await assert.rejects(()=>sendQQ(fake,{scope:'c2c',targetId:'owner'},'bad',1),/anchor/);
  await assert.rejects(()=>sendQQ(fake,target,'bad',4),/sequence/);
  await assert.rejects(()=>sendQQ(fake,target,'bad'),/sequence/);
  const x=fixture({send:(...args)=>sendQQ(fake,...args)});
  await x.bot.handle(msg('试车吗？'));
  assert.equal(requests.length,1);
  assert.equal(x.states.at(-1).name,'sendError');
  assert.equal(x.states.at(-1).bubbles,0);
  assert.deepEqual(x.storage.load().turns,[]);
});

test('Controls survive reload, preview remains opt-in, and commands use no model or chat history',async()=>{
  const x=fixture();
  await x.bot.handle(msg('/连发','1'));
  assert.match(x.sent.at(-1)[1],/已开启/);
  await x.bot.handle(msg('/连发 关','2'));
  assert.equal(x.storage.load().multiReply,false);
  const b=x.start();
  await b.handle(msg('/状态','3'));
  assert.match(x.sent.at(-1)[1],/自然连发已关/);
  await b.handle(msg('/连发 测试','4'));
  assert.deepEqual(x.sent.slice(-3).map(r=>r[1]),[preview.out,...preview.more]);
  assert.equal(x.requests.length,0);
  assert.equal(x.storage.load().turns.length,0);
  assert.equal(x.storage.load().multiReply,false);
  await b.handle(msg('闲聊','5'));
  assert.equal(x.requests[0].ctx.multiReply,false);
  assert.equal(x.sent.at(-1)[1],[three.out,...three.more].join('\n'));
  await b.handle(msg('/连发开','6'));
  assert.equal(x.storage.load().multiReply,true);
  await b.handle(msg('/清空','7'));
  assert.deepEqual(x.storage.load().turns,[]);
  assert.equal(x.storage.load().multiReply,true);
  assert.equal(x.requests.length,1);
});

test('An image can elicit multiple messages without retaining image data or making more calls',async()=>{
  let calls=0;
  const x=fixture({
    readImages:async()=>[{type:'input_image',image_url:'data:image/png;base64,AAAA'}],
    ask:async(h,s,c)=>{calls++;return c.images&&c.multiReply?{out:'这椅子',more:['它超速了。'],scene:'带轮子的椅子'}:{};}
  });
  await x.bot.handle({...msg(''),attachments:[{content_type:'image/png'}]});
  assert.equal(x.sent.length,2);
  assert.equal(calls,1);
  assert.equal(x.storage.load().turns.length,1);
  assert.equal(x.storage.load().turns[0].assistant,'这椅子\n它超速了。');
  assert.match(x.storage.load().turns[0].user,/带轮子的椅子/);
  assert.equal(JSON.stringify(x.storage.load()).includes('base64'),false);
});

test('Active chat is a single push even with extra model data, with no repeat until an answer',async()=>{
  let time=new Date(2026,0,3,10).getTime();
  const x=fixture({now:()=>time});
  time+=4*3600000;
  await x.bot.tick();
  time+=5*3600000;
  await x.bot.tick();
  assert.equal(x.requests.length,1);
  assert.equal(x.requests[0].ctx.mode,'active');
  assert.deepEqual(x.sent,[[undefined,three.out,undefined]]);
  assert.equal(x.storage.load().waiting,true);
  assert.equal(x.storage.load().pushed,1);
  assert.equal(x.pauses.length,0);
});

test('When two messages arrive together, keep the first answer together and preserve order',async()=>{
  const x=fixture();
  await Promise.all([x.bot.handle(msg('试车吗？')),x.bot.handle(msg('对了','b'))]);
  assert.deepEqual(x.sent,[['a',[three.out,...three.more].join('\n'),1],['b','听着呢。',1]]);
  assert.equal(x.requests.length,2);
  assert.equal(x.pauses.length,0);
});

test('Chat and vision request optional extra parts only while enabled, never for proactive prompts',async t=>{
  const bodies=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    bodies.push(JSON.parse(options.body));
    return Response.json({output:[{type:'message',content:[{text:JSON.stringify(three)}]}]});
  });
  const images=[{type:'input_image',image_url:'data:image/png;base64,AAAA'}];
  for(const [ctx,on] of [[{},true],[{images},true],[{multiReply:false},false],[{images,multiReply:false},false],
      [{mode:'active'},false],[{mode:'test'},false]]){
    const r=await answer('local-fixture',[],'你好',ctx);
    const body=bodies.at(-1);
    const schema=body.text.format.schema;
    assert.equal(body.store,false);
    assert.equal(schema.required.includes('more'),on);
    assert.equal(schema.required.includes('late'),on);
    assert.equal('more' in r,on);
    assert.equal('late' in r,on);
    if(on)assert.equal(schema.properties.more.maxItems,2);
    assert.equal(body.input[0].content[0].text.includes('late=true'),on);
  }
  assert.equal(bodies.length,6);
});
