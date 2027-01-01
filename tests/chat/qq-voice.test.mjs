import {test} from 'node:test';
import assert from 'node:assert/strict';
import {QQBot} from '@tencent-connect/qqbot-nodejs';
import {dispatchEvent} from '@tencent-connect/qqbot-nodejs/protocol';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {answer} from '../../src/chat/model.mjs';
import {uploadQQVoice,readVoiceAudio} from '../../src/chat/qq-voice.mjs';

const owner={scope:'c2c',targetId:'owner',msgId:'ROBOT1.0_reply=='};
const clip={fmt:'wav',sound:Buffer.from('test bytes only '.repeat(10)).toString('base64'),duration:945};

const note={content_type:'voice',url:'https://multimedia.nt.qq.com.cn/download?file=private'};
function incoming(readVoice){
  const sent=[],questions=[];
  let saved,status;
  const bot=createDialogue({owner:'owner',report(name,stats){status=stats;},readVoice,
    openStorage:()=>({load:()=>null,save:v=>{saved=structuredClone(v);}}),
    ask:async(history,text,ctx)=>{questions.push({text,ctx});return {out:'听到了。'};},
    send:async(target,text)=>sent.push({target,text})});
  bot.ready();
  function message(attachment,id='m1',user='owner',fields={}){
    const {msg}=dispatchEvent('C2C_MESSAGE_CREATE',{id,author:{user_openid:user},content:'',
      timestamp:new Date().toISOString(),attachments:[attachment],...fields},'offline');
    return {...msg,replyTarget:{scope:'c2c',targetId:user,msgId:id}};
  }
  return {bot,message,sent,questions,get saved(){return saved;},get source(){return status.qqVoiceSource;}};
}

test('QQ voice notes use the local recording once even when QQ supplies a conflicting transcript',async()=>{
  let downloads=0;
  const f=incoming(async()=>{downloads++;return '  今日行山好唔好？  ';});
  const sdk=new QQBot({appId:'123456',appSecret:'offline'});
  sdk.on('message',(_,msg)=>f.bot.handle(msg));
  const input=f.message({...note,asr_refer_text:'今日行船好不好？'});
  await sdk.handleInboundMessage(input);
  await sdk.handleInboundMessage(input);
  assert.equal(downloads,1);
  assert.equal(f.source,'sensevoice');
  assert.deepEqual(f.questions.map(q=>q.text),['今日行山好唔好？']);
  assert.equal(f.questions[0].ctx.voiceNote,true);
  assert.deepEqual(f.sent,[{target:{scope:'c2c',targetId:'owner',msgId:'m1'},text:'听到了。'}]);
  assert.equal(f.saved.turns[0].user,'今日行山好唔好？');
  assert.doesNotMatch(JSON.stringify([f.saved,f.questions]),/multimedia|file=private|行船/);
});

test('private text and voice questions keep working past twelve in the same minute',async()=>{
  const f=incoming(async()=>'听到第几条了？');
  for(let i=0;i<16;i++){
    const fields=i%2?{attachments:[],content:'继续聊吧'}:{};
    await f.bot.handle(f.message(note,'q'+i,'owner',fields));
  }
  assert.equal(f.questions.length,16);
  assert.equal(f.questions.filter(q=>q.ctx.voiceNote).length,8);
  assert.equal(f.sent.length,16);
  assert.ok(f.sent.every(m=>m.text==='听到了。'));
});

test('QQ text is a fallback if voice audio is absent, fails or has no local transcript',async()=>{
  let downloads=0;
  const f=incoming(async()=>{if(++downloads===1)throw Error('expired');return '  ';});
  const ref={content_type:'voice',asr_refer_text:'  今日你聽得清唔清楚？  '};
  await f.bot.handle(f.message(ref,'no-url'));
  await f.bot.handle(f.message({...note,...ref},'expired'));
  await f.bot.handle(f.message({...ref,voice_wav_url:note.url},'empty'));
  assert.equal(downloads,2);
  assert.equal(f.source,'qq');
  assert.deepEqual(f.questions.map(q=>q.text),Array(3).fill('今日你聽得清唔清楚？'));
});

test('the chat model knows when its input is a voice transcript without changing the original text',async t=>{
  const bodies=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    bodies.push(JSON.parse(options.body));
    return Response.json({output:[{type:'message',content:[{text:JSON.stringify({out:'收到。'})}]}]});
  });
  for(const voiceNote of [true,false]){
    await answer('offline',[],'听到了吗？',{voiceNote});
    const {input}=bodies.at(-1);
    assert.equal(input.at(-1).content,'听到了吗？');
    assert.equal(input.at(-2).content.includes('语音转写'),voiceNote);
  }
});

test('voice downloads require a current owner message and do not read quoted attachments',async()=>{
  const heard=[];
  const f=incoming(async item=>{heard.push(item);return '我想食飯。';});
  await f.bot.handle(f.message(note,'other','friend'));
  await f.bot.handle({...f.message(note,'group'),kind:'group'});
  await f.bot.handle(f.message(note,'quote','owner',{message_type:103,attachments:[],msg_elements:[{attachments:[note]}],content:'早晨'}));
  const current={...note,content_type:'audio/silk',asr_refer_text:' '};
  await f.bot.handle(f.message(current));
  await f.bot.handle(f.message(current));
  assert.deepEqual(heard,[current]);
  assert.deepEqual(f.questions.map(q=>q.text),['早晨','我想食飯。']);
});

test('voice recognition failures ask for another recording and stale results stay offline',async()=>{
  const job=Promise.withResolvers(),started=Promise.withResolvers();
  let n=0;
  const f=incoming(async()=>{if(!n++)throw Error('unreadable');started.resolve();return job.promise;});
  await f.bot.handle(f.message(note));
  assert.match(f.sent[0].text,/语音/);
  assert.equal(f.source,'unavailable');
  assert.doesNotMatch(f.sent[0].text,/图片|相册/);
  const task=f.bot.handle(f.message({...note,asr_refer_text:'不要回退到旧消息'},'later'));
  await Promise.race([started.promise,task]);
  assert.equal(n,2);
  f.bot.disconnect();job.resolve('');await task;
  assert.equal(f.questions.length,0);
  assert.equal(f.sent.length,1);
});

test('empty WAV recognition tries the original recording before a QQ text fallback',async()=>{
  const request=async url=>new Response(Buffer.from(url.search));
  const item={...note,voice_wav_url:'https://multimedia.nt.qq.com/download?wav'};
  const transcribe=async bytes=>bytes.toString()==='?wav'?'  ':'原始录音';
  assert.equal(await readVoiceAudio(item,{request,transcribe}),'原始录音');
});

test('speech cannot execute QQ commands or send private invitation links to a model',async()=>{
  const f=incoming();
  for(const [i,text] of ['/语音回复 开','/清空','/挂断','/B站 开','https://calls.example.com/call/test/#'+'a'.repeat(48)].entries()){
    await f.bot.handle(f.message({...note,asr_refer_text:text},'v'+i));
  }
  assert.equal(f.questions.length,0);
  assert.equal(f.sent.length,5);
  assert.ok(f.sent.slice(0,4).every(r=>r.text.includes('文字')));
  assert.match(f.sent.at(-1).text,/私人通话链接/);
  assert.ok(!f.saved?.qqVoice);
});

test('voice downloads try the QQ WAV first, then original media with the same CDN and size limits as images',async()=>{
  const urls=[],chunks=[];
  const request=async(url,opts)=>{
    assert.deepEqual(opts.headers,{});
    urls.push(url.hostname);
    return new Response(Uint8Array.of(urls.length));
  };
  const transcribe=async bytes=>{chunks.push(bytes);if(bytes[0]===1)throw Error('invalid WAV');return '收到';};
  const voice_wav_url='//multimedia.nt.qq.com/download?wav=true';
  assert.equal(await readVoiceAudio({...note,voice_wav_url},{request,transcribe}),'收到');
  assert.deepEqual(urls,['multimedia.nt.qq.com','multimedia.nt.qq.com.cn']);
  assert.ok(chunks.every(b=>b[0]===0));
  for(const item of [{...note,size:11000000},{url:'file:///tmp/private'},{url:'https://multimedia.nt.qq.com.example.org/' }]){
    assert.equal(await readVoiceAudio(item,{request,transcribe}),'');
  }
  assert.equal(urls.length,2);
});

// Exercise the installed SDK's actual request serializer and ApiError parser
// without any connection, user data, model, audio file or real credential.
function offline(t){
  const requests=[];
  const bot=new QQBot({appId:'fixture',appSecret:'offline-fixture',markdownSupport:false});
  bot.tokenManager.getAccessToken=async()=>'offline';
  const fixture={bot,requests,upload:()=>Response.json({file_info:'ticket=='}),send:()=>Response.json({id:'voice'})};
  t.mock.method(globalThis,'fetch',async(url,{method,body})=>{
    const path=new URL(url).pathname;
    requests.push({method,path,body:JSON.parse(body)});
    if(path.endsWith('/files'))return fixture.upload();
    if(path.endsWith('/messages'))return fixture.send();
    assert.fail('Unexpected request');
  });
  return fixture;
}

for(const fmt of ['wav','mp3']){
  test('QQ '+fmt+' uploads privately and sends only the audio with the original anchor and explicit sequence',async t=>{
    const {bot,requests}=offline(t);
    const target={...owner,eventId:'unused',extra:{msg_seq:44}};
    const ready=uploadQQVoice(bot,target,{...clip,fmt,fileName:'ignored',text:'ignored'});
    target.targetId='other';target.msgId='later';
    const send=await ready;
    assert.deepEqual(requests,[{method:'POST',path:'/v2/users/owner/files',
      body:{file_type:3,file_data:clip.sound,file_name:'reply.'+fmt,srv_send_msg:false}}]);
    const first=send();
    await assert.rejects(send,/already attempted/);
    assert.equal(await first,true);
    assert.deepEqual(requests.slice(1),[{method:'POST',path:'/v2/users/owner/messages',
      body:{msg_type:7,msg_seq:1,msg_id:owner.msgId,media:{file_info:'ticket=='}}}]);
  });
}

test('Unanchored pushes, other scopes and invalid local clips are rejected before any upload',async t=>{
  const {bot,requests}=offline(t);
  for(const target of [null,{}, {...owner,scope:'group'},{...owner,msgId:null,eventId:'alone'},
    ...['',0,'  ','a\nb'].map(msgId=>({...owner,msgId})),
    ...['',false,'../other','a/b','owner?foo','a%2fb'].map(targetId=>({...owner,targetId}))]){
    await assert.rejects(()=>uploadQQVoice(bot,target,clip),/anchor/);
  }
  for(const bad of [null,{}, {...clip,fmt:'txt'},{...clip,fmt:'../a.wav'},
    ...[0,199,25000,NaN,'945'].map(duration=>({...clip,duration})),
    ...[null,'AA==','A'.repeat(3300000),'!'+clip.sound,'https://invalid.example/'+clip.sound].map(sound=>({...clip,sound}))]){
    await assert.rejects(()=>uploadQQVoice(bot,owner,bad),/clip/);
  }
  assert.deepEqual(requests,[]);
});

test('Upload error or absent ticket cannot send a message, and an unused ticket does nothing',async t=>{
  const f=offline(t);
  for(const upload of [()=>Response.json({code:42},{status:400}),()=>{throw Error('offline');},
    ...[null,'',true,'  '].map(file_info=>()=>Response.json({file_info}))]){
    f.upload=upload;
    await assert.rejects(()=>uploadQQVoice(f.bot,owner,clip));
  }
  f.upload=()=>Response.json({file_info:'unused-ticket'});
  await uploadQQVoice(f.bot,owner,clip);
  assert.equal(f.requests.length,7);
  assert.ok(f.requests.every(r=>r.path.endsWith('/files')&&r.body.srv_send_msg===false));
});

test('Definite QQ rejections permit caller-controlled text fallback without retrying the audio',async t=>{
  const f=offline(t);
  for(const status of [400,403,413,415,422]){
    f.send=()=>Response.json({code:304080,message:'invalid media'},{status});
    const send=await uploadQQVoice(f.bot,owner,clip);
    assert.equal(await send(),false);
    await assert.rejects(send,/already attempted/);
  }
  assert.equal(f.requests.length,10);
});

test('A failed connection, duplicate, ambiguous server response or missing receipt never signals safe fallback',async t=>{
  const f=offline(t);
  for(const result of [()=>{throw Error('connection reset');},()=>new Response('<html></html>'),
    ...[408,429,500,503].map(status=>()=>Response.json({code:42},{status})),
    ...[40054005,'50055002'].map(code=>()=>Response.json({code},{status:400})),
    ...[null,'',true,'  '].map(id=>()=>Response.json({id}))]){
    f.send=result;
    const send=await uploadQQVoice(f.bot,owner,clip);
    const count=f.requests.length;
    await assert.rejects(send);
    await assert.rejects(send,/already attempted/);
    assert.equal(f.requests.length,count+1);
  }
});
