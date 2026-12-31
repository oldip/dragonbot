import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,randomBytes} from 'node:crypto';
import {setTimeout as wait,setImmediate as flush} from 'node:timers/promises';
import {EventEmitter} from 'node:events';
import {conversation,exchange,voiceFeed} from '../../src/calls/live-hybrid.mjs';
import {liveSession,listenSession,connectLive} from '../../src/calls/live-model.mjs';
import {validOffer,createCalls} from '../../src/calls/live.mjs';
import {createDialogue} from '../../src/chat/dialogue.mjs';
import {initial} from '../../src/memory/memory.mjs';
import {answer,model} from '../../src/chat/model.mjs';

const {subtle}=webcrypto,enc=new TextEncoder(),curve={name:'ECDH',namedCurve:'P-256'};
const base='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 F1:02\r\na=ice-ufrag:uFrG\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
const offer=base+'m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\na=rtpmap:96 H264/90000\r\n';
const text={ja:'赤だよ。',out:'是红色的。',tone:'tease'};
const audio={sound:'ZmFrZQ==',duration:1200,fmt:'mp3'};
const fragment=(n,delta)=>({type:'session.input_transcript.delta',event_id:'e'+n,delta,start_ms:n*200,end_ms:n*200+180});
const token=()=>randomBytes(24).toString('hex');
async function phone(){
  const client=await subtle.generateKey(curve,false,['deriveKey']);
  const pub=Buffer.from(await subtle.exportKey('raw',client.publicKey)).toString('base64');
  let aes;
  return {pub,async pair(key){
    const theirs=await subtle.importKey('raw',Buffer.from(key,'base64'),curve,false,[]);
    aes=await subtle.deriveKey({name:'ECDH',public:theirs},client.privateKey,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  },async read(p,tag){
    const raw=await subtle.decrypt({name:'AES-GCM',iv:Buffer.from(p.iv,'base64'),additionalData:enc.encode(tag)},aes,Buffer.from(p.box,'base64'));
    return JSON.parse(Buffer.from(raw).toString('utf8'));
  },async pack(buf,tag){
    const iv=randomBytes(12),box=await subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(tag)},aes,buf);
    return {iv:iv.toString('base64'),box:Buffer.from(box).toString('base64')};
  }};
}
function setup(t,overrides={}){
  const ac=new AbortController(),input=[],spoken=[];
  let closed=0;
  const voice={ready:Promise.resolve(audio),async speak(ja,tone,signal){spoken.push({ja,tone,signal});return audio;},close(){closed++}};
  const c=conversation({voice,signal:ac.signal,delegate:async msg=>{input.push(msg);return text;},
    settleMs:8,frameMs:85,waitMs:400,remember:true,...overrides});
  t.after(()=>ac.abort());
  async function next(type){
    let n=-1;
    for(let i=0;i<9;i++){
      const snapshot=await c.poll(n);
      if(!snapshot)break;
      const {seq,value}=snapshot;n=seq;
      if(value.type===type)return value;
    }
    assert.fail('no '+type);
  }
  return {ac,input,spoken,c,next,get closed(){return closed}};
}
const confirm=(c,id)=>{assert.ok(c.control({action:'began',id}));assert.ok(c.control({action:'played',id}));};

test('Live 1.2 uses a microphone, data, and an optional single outgoing video track',()=>{
  for(const session of [liveSession({}),listenSession()]){
    assert.equal(session.model,'gpt-live-1.2');assert.equal(session.store,false);
  }
  assert.equal(listenSession().speech_eagerness,'low');
  assert.ok(validOffer(base));assert.ok(validOffer(offer));
  for(const sdp of [offer+'m=video 9 UDP/TLS/RTP/SAVPF 96\r\n',offer.replace('sendonly','sendrecv'),
    offer.replace('sendonly','recvonly'),offer.replace('H264','X-Test'),offer.replace('audio','file')])assert.equal(validOffer(sdp),false);
});
test('hybrid media packets are bound to one call, sequence and capture request',async()=>{
  const a=await phone(),b=await phone(),s=await exchange(a.pub);
  await a.pair(s.publicKey);await b.pair(s.publicKey);
  const payload={zh:text.out,...audio};
  const packet=await s.seal(payload,'reply:5');
  assert.deepEqual(await a.read(packet,'reply:5'),payload);
  await assert.rejects(b.read(packet,'reply:5'));await assert.rejects(a.read(packet,'reply:6'));
  const img=Buffer.concat([Buffer.from([255,216,255]),randomBytes(150),Buffer.from([255,217])]);
  const ip=await a.pack(img,'frame:c');
  assert.equal(await s.openImage(ip,'frame:c'),img.toString('base64'));
  await assert.rejects(s.openImage(ip,'frame:d'));
  assert.equal(await s.openImage(await a.pack(Buffer.from('invalid'),'frame:c'),'frame:c'),null);
  const sightTag='sight:1:'+token();
  const jpeg=size=>Buffer.concat([img.subarray(0,3),Buffer.alloc(size-5),img.subarray(-2)]);
  const atLimit=jpeg(1024*1024);
  assert.equal(await s.openImage(await a.pack(atLimit,sightTag),sightTag),atLimit.toString('base64'));
  assert.equal(await s.openImage(await a.pack(jpeg(1024*1024+1),sightTag),sightTag),null);
  assert.equal(await s.openImage(await a.pack(jpeg(160001),'frame:c'),'frame:c'),null);
  await assert.rejects(exchange('invalid'));
});

test('opted-in deep calls keep all played answers while delegation stays short',async t=>{
  const s=setup(t),{c,next,input,spoken,ac}=s;
  c.start();const hi=await next('speak');confirm(c,hi.id);
  assert.deepEqual(c.resume(),[]);
  c.listen(fragment(2,'好？'));c.listen(fragment(1,'你'));c.listen(fragment(1,'你'));
  const m=await next('speak');
  assert.equal(input[0].question,'你好？');assert.equal(input[0].frame,null);
  assert.equal(spoken[0].ja,text.ja);assert.equal(spoken[0].tone,text.tone);
  assert.equal(m.zh,text.out);assert.equal(m.ja,undefined);assert.equal(m.sound,audio.sound);
  assert.deepEqual(c.resume(),[]);
  assert.equal(c.control({action:'played',id:hi.id}),false);
  confirm(c,m.id);
  assert.deepEqual(c.resume(),[{user:'你好？',assistant:text.out}]);
  c.listen(fragment(0,'旧消息'));assert.equal((await c.poll(-1)).value.type,'idle');
  for(let i=3;i<=13;i++){
    c.listen(fragment(i,'问题'+i));confirm(c,(await next('speak')).id);
  }
  assert.equal(c.resume().length,12);assert.equal(c.resume()[0].user,'你好？');
  assert.equal(c.resume().at(-1).user,'问题13');
  assert.equal(input.at(-1).history.length,6);
  const last=c.poll(c.version);ac.abort();
  assert.equal(await last,null);assert.equal(await c.poll(-1),null);
  assert.equal(s.closed,1);assert.equal(c.resume().length,12);
});
test('local ASR speaks the first clause before the model finishes, buffers the rest and commits exactly once',async t=>{
  const final=Promise.withResolvers(),second=Promise.withResolvers(),calls=[],seen=[],faces=[];
  const one='这只猫在偷看你，',two='你假装没看见。别回头！',out=one+two;
  const voice={model:'breeze-int4',ready:Promise.resolve(audio),close(){},
    async stream(line,tone,signal,emit){
      calls.push([line,tone]);
      emit('AAAA');
      if(line===two)second.resolve();
      return {duration:900};
    }};
  const {c,next}=setup(t,{voice,language:'zh',streaming:true,modelStreaming:true,fullContext:true,
    sight:{speech(...args){seen.push(args);}},
    faces:{decide(side,line){faces.push([side,line]);},cancel(){}},
    delegate:async p=>{
      assert.equal(p.onSpeechText({text:'嗯，',tone:'warm'}),false);
      assert.equal(p.onSpeechText({text:'今天的价格是3.',tone:'warm'}),false);
      assert.equal(p.onSpeechText({text:'今天的价格是3,000',tone:'warm'}),false);
      assert.equal(p.onSpeechText({text:one,tone:'tease'}),true);
      return final.promise;
    }});
  c.start();confirm(c,(await next('speak')).id);
  const user='刚才怎么啦？';
  c.listen({...fragment(1,user),measure:{seq:1,asrMs:1,at:performance.now()}});
  const first=await next('pcm');
  assert.equal(first.zh,one);assert.equal(first.timing.seq,1);
  assert(c.control({action:'began',id:first.id}));
  final.resolve({out,tone:'tease'});
  await second.promise;await flush();
  assert.deepEqual(calls,[[one,'tease'],[two,'tease']]);
  assert.deepEqual(faces,[['input',user],['output',one]]);
  assert.equal((await c.poll(-1)).value.id,first.id);
  assert.equal(c.resume().length,0);
  assert(c.control({action:'played',id:first.id}));
  const last=await next('pcm');
  assert.notEqual(last.id,first.id);
  assert.equal(last.zh,two);assert.equal(last.timing,undefined);assert.equal(last.aux,false);
  assert.equal(c.resume().length,0);
  confirm(c,last.id);
  assert.equal(c.control({action:'played',id:last.id}),false);
  assert.deepEqual(c.resume(),[{user,assistant:out}]);
  assert.deepEqual(seen,[['user',user],['assistant',out]]);
});
test('a late PCM caption preserves retries, unread chunks and the end marker',async()=>{
  for(const phase of ['middle','before end','after end']){
    const feed=voiceFeed(),clip={type:'pcm',header:{id:'a'},chunks:['AAAA']};
    const caption={type:'subtitle',id:'a',zh:'月亮真美。'};
    feed.publish(clip);
    const prefix=await feed.poll(0);
    clip.chunks.push('BBBB');feed.publish(clip);
    if(phase==='middle')feed.publish(caption);
    clip.chunks.push('CCCC');feed.publish(clip);
    if(phase==='before end')feed.publish(caption);
    clip.duration=1200;feed.publish(clip);
    if(phase==='after end')feed.publish(caption);
    assert(prefix.current());
    let cursor=prefix.seq,done=0,translated=0,played=prefix.value.chunks.slice();
    while(cursor<feed.version){
      const snap=await feed.poll(cursor),m=snap.value;
      assert.deepEqual((await feed.poll(cursor)).value,m);
      assert(snap.seq>cursor);cursor=snap.seq;
      if(m.type==='subtitle'){
        assert.deepEqual(m,caption);translated++;
        assert.equal(played.length,phase==='middle'?2:3);
        assert.equal(done,Number(phase==='after end'));
      }else{
        assert.equal(m.offset,played.length);
        played.push(...m.chunks);
        if(m.done)done++;
      }
    }
    assert.deepEqual(played,clip.chunks);assert.equal(done,1);assert.equal(translated,1);
    feed.publish({type:'idle'});assert(!prefix.current());feed.close();
  }
});
test('local Japanese PCM supports captions while streaming and after the first clip ends',async t=>{
  for(const phase of ['before began','during playback','after played']){
    const first='月がきれいだね。',rest='見てごらん。',out='月亮真美。快看。';
    const finish=Promise.withResolvers(),final=Promise.withResolvers();
    const {c,next}=setup(t,{sight:{speech(){}},streaming:true,modelStreaming:true,
      voice:{model:'test-voice',ready:Promise.resolve(audio),close(){},async stream(line,tone,signal,emit){
        emit('AAAA');
        if(line===first){await finish.promise;emit('BBBB');}
        return {duration:1200};
      }},
      delegate:p=>{
        assert(p.onSpeechText({text:first,tone:'soft'}));
        return final.promise;
      }});
    const translate=async()=>{final.resolve({out,ja:first+rest,tone:'soft'});await flush();};
    c.start();confirm(c,(await next('speak')).id);
    c.listen(fragment(1,'看到月亮了吗？'));
    const head=await next('pcm'),cursor=c.version;
    assert(head.captionPending);assert.equal(head.zh,'');assert(!head.done);
    if(phase==='before began'){await translate();assert.equal(c.version,cursor);}
    assert(c.control({action:'began',id:head.id}));
    if(phase==='during playback')await translate();
    finish.resolve();await flush();
    let packet=await c.poll(cursor);
    if(phase!=='after played'){
      assert.deepEqual(packet.value,{type:'subtitle',id:head.id,zh:out});
      packet=await c.poll(packet.seq);
    }
    assert.deepEqual(packet.value.chunks,['BBBB']);assert(packet.value.done);
    assert(c.control({action:'played',id:head.id}));
    assert.deepEqual(c.resume(),[]);
    if(phase==='after played')await translate();
    const tail=(await c.poll(packet.seq)).value;
    assert.equal(tail.type,'pcm');assert(tail.done);assert.equal(tail.zh,'');
    if(phase==='after played')assert.deepEqual(tail.subtitle,{id:head.id,zh:out});
    else assert(!tail.subtitle);
    confirm(c,tail.id);
    assert.deepEqual(c.resume(),[{user:'看到月亮了吗？',assistant:out}]);
  }
});
test('an early Japanese clip can finish before its caption, even if the next poll skips the subtitle update',async t=>{
  for(const rest of ['','それは秘密だよ。']){
    const final=Promise.withResolvers(),ja='月がきれいだね。',out='月亮真美。'+(rest?'那是个秘密。':'');
    const {c,next,spoken}=setup(t,{sight:{speech(){}},modelStreaming:true,delegate:p=>{
      assert(p.onSpeechText({text:ja,tone:'soft'}));
      return final.promise;
    }});
    c.start();confirm(c,(await next('speak')).id);
    c.listen(fragment(1,'看见了吗？'));
    const first=await next('speak');
    assert.equal(first.zh,'');
    assert(first.captionPending);
    confirm(c,first.id);
    assert.deepEqual(c.resume(),[]);
    const cursor=c.version;
    final.resolve({out,ja:ja+rest,tone:'soft'});
    await flush();
    const {value,seq}=await c.poll(cursor);
    assert.deepEqual(value.subtitle,{id:first.id,zh:out});
    if(rest){
      assert.equal(value.type,'speak');assert.equal(value.zh,'');confirm(c,value.id);
      assert.equal((await c.poll(seq)).value.subtitle,undefined);
    }else assert.equal(value.type,'idle');
    await next('idle');
    assert.equal(spoken.map(s=>s.ja).join(''),ja+rest);
    assert.deepEqual(c.resume(),[{user:'看见了吗？',assistant:out}]);
  }
});
test('a late Chinese subtitle never replaces Japanese audio still awaiting a start acknowledgement',async t=>{
  for(const started of [true,false]){
    const final=Promise.withResolvers(),ja='聞こえるよ',out='我听得见。';
    const {c,next}=setup(t,{sight:{speech(){}},modelStreaming:true,delegate:p=>{
      assert.equal(p.onSpeechText({text:ja,tone:'soft'}),false);
      assert(p.onSpeechText({text:ja,tone:'soft',complete:true}));
      return final.promise;
    }});
    c.start();confirm(c,(await next('speak')).id);
    c.listen(fragment(1,'听清了吗？'));
    const first=await next('speak'),cursor=c.version;
    assert(first.captionPending);assert.equal(first.zh,'');
    if(started)assert(c.control({action:'began',id:first.id}));
    final.resolve({out,ja,tone:'soft'});
    await flush();
    if(!started){
      assert.equal(c.version,cursor);
      assert.equal((await c.poll(0)).value.type,'speak');
      assert(c.control({action:'began',id:first.id}));
    }
    const {seq,value}=await c.poll(cursor);
    assert.deepEqual(value,{type:'subtitle',id:first.id,zh:out});
    assert(c.control({action:'began',id:first.id}));
    assert.equal(c.version,seq);
    assert.deepEqual(c.resume(),[]);
    assert(c.control({action:'played',id:first.id}));
    assert.deepEqual((await c.poll(seq)).value,{type:'idle'});
    assert.deepEqual(c.resume(),[{user:'听清了吗？',assistant:out}]);
  }
});
test('Chinese ready during synthesis rides the first Japanese packet exactly once',async t=>{
  const synthesized=Promise.withResolvers(),started=Promise.withResolvers(),ja='待ってたよ。',out='等你呢。';
  const {c,next}=setup(t,{sight:{speech(){}},modelStreaming:true,voice:{ready:Promise.resolve(audio),close(){},
    speak(line){assert.equal(line,ja);started.resolve();return synthesized.promise;}},
    delegate:async p=>{
      assert(p.onSpeechText({text:ja,tone:'soft'}));
      await started.promise;
      return {ja,out,tone:'soft'};
    }});
  c.start();confirm(c,(await next('speak')).id);
  c.listen(fragment(1,'还在吗？'));
  await started.promise;await flush();synthesized.resolve(audio);
  const packet=await next('speak'),cursor=c.version;
  assert.equal(packet.zh,out);assert(!packet.captionPending);
  confirm(c,packet.id);
  assert.deepEqual((await c.poll(cursor)).value,{type:'idle'});
});
for(const streaming of [false,true])test('an interrupted Japanese head cannot attach its final translation to the next question ('+(streaming?'PCM':'whole')+')',async t=>{
  const final=Promise.withResolvers(),ja='私はね。',out='我的话。';
  const voice={ready:Promise.resolve(audio),close(){},speak:async()=>audio,
    async stream(line,tone,signal,emit){emit('AAAA');return {duration:1200};}};
  const type=streaming?'pcm':'speak';
  const {c,next}=setup(t,{sight:{speech(){}},modelStreaming:true,voice,streaming,fullContext:true,delegate:p=>{
    if(p.question==='等等，先听我说。'){
      assert.deepEqual(p.callTimeline,[]);return text;
    }
    assert(p.onSpeechText({text:ja,tone:'soft'}));
    return final.promise;
  }});
  c.start();confirm(c,(await next('speak')).id);
  c.listen(fragment(1,'你怎么想？'));
  const first=await next(type);
  assert(c.control({action:'began',id:first.id}));
  c.listen(fragment(2,'等等，先听我说。'));
  final.resolve({ja,out,tone:'soft'});
  const packet=await next(type);
  assert.equal(packet.zh,text.out);assert(!packet.subtitle);
  await flush();
  confirm(c,packet.id);
  assert.deepEqual(c.resume(),[{user:'等等，先听我说。',assistant:text.out}]);
});
test('broken, skipped, or interrupted streams cannot append a late tail or commit the abandoned turn',async t=>{
  for(const action of ['skipped','interrupt','format','disconnect']){
    const final=Promise.withResolvers(),head='听见了呀。',out=head+'这句不应该播放。';
    let signal;
    const {c,next,spoken}=setup(t,{language:'zh',sight:{speech(){}},modelStreaming:true,delegate:p=>{
      if(signal)return {out:'你说。',tone:'quiet'};
      signal=p.signal;
      assert(p.onSpeechText({text:head,tone:'tease'}));
      return final.promise;
    }});
    c.start();confirm(c,(await next('speak')).id);c.listen(fragment(1,'我说的话你听见了吗？'));
    const first=await next('speak');
    assert(c.control({action:'began',id:first.id}));
    if(action==='skipped')assert(c.control({action,id:first.id}));
    if(action==='interrupt')c.listen(fragment(2,'等等，先听我说。'));
    if(action==='disconnect')final.reject(Error('lost'));
    else final.resolve({out:action==='format'?'改口了。':out,tone:'tease'});
    await flush();
    assert(signal.aborted);assert.deepEqual(c.resume(),[]);
    assert.equal(c.control({action:'played',id:first.id}),false);
    if(action==='interrupt'){
      confirm(c,(await next('speak')).id);
      assert.deepEqual(c.resume(),[{user:'等等，先听我说。',assistant:'你说。'}]);
    }
    assert(!spoken.some(s=>s.ja.includes('不应该播放')));
  }
});
test('model streaming defaults off without disabling the selected Breeze playback path',async t=>{
  for(const streaming of [false,true]){
    const calls=[],out='等一下。我马上来！';
    const {c,next}=setup(t,{sight:{speech(){}},language:'zh',streaming,voice:{ready:Promise.resolve(audio),
      close(){},model:'breeze',
      async speak(line){calls.push(['speak',line]);return audio;},
      async stream(line,tone,signal,emit){calls.push(['pcm',line]);emit('AAAA');return {duration:900};}},
      delegate:p=>{assert.equal(p.onSpeechText,undefined);return {out,tone:'tease'};}});
    c.start();confirm(c,(await next('speak')).id);
    c.listen(fragment(1,'快来快来！'));
    const type=streaming?'pcm':'speak',reply=await next(type);
    assert.equal(reply.zh,out);
    assert.deepEqual(calls,[[type,out]]);
    await flush();confirm(c,reply.id);
    assert.deepEqual(c.resume(),[{user:'快来快来！',assistant:out}]);
  }
});
test('a streamed model can start a whole Breeze clip before the final text arrives',async t=>{
  const final=Promise.withResolvers(),calls=[],first='等一下。',rest='我马上来！',user='快来快来！';
  const {c,next}=setup(t,{sight:{speech(){}},language:'zh',modelStreaming:true,streaming:false,
    voice:{ready:Promise.resolve(audio),close(){},model:'breeze-int4',async speak(line){calls.push(line);return audio;}},
    delegate:p=>{
      assert(p.onSpeechText({text:first,tone:'tease'}));
      return final.promise;
    }});
  c.start();confirm(c,(await next('speak')).id);
  c.listen(fragment(1,user));
  const head=await next('speak');
  assert.equal(head.zh,first);
  assert.deepEqual(calls,[first]);
  confirm(c,head.id);
  assert.deepEqual(c.resume(),[]);
  final.resolve({out:first+rest,tone:'tease'});
  const tail=await next('speak');
  assert.equal(tail.zh,rest);assert.equal(tail.aux,false);
  assert.deepEqual(calls,[first,rest]);
  confirm(c,tail.id);
  assert.deepEqual(c.resume(),[{user,assistant:first+rest}]);
});
test('only explicit true on a local ASR call enables early Japanese speech',async t=>{
  for(const options of [{sight:{speech(){}}},{sight:{speech(){}},modelStreaming:'true'},{modelStreaming:true}]){
    const {c,next,input}=setup(t,options);
    c.start();confirm(c,(await next('speak')).id);
    c.listen(fragment(1,'那是什么颜色？'));
    const reply=await next('speak');
    assert.equal(input[0].onSpeechText,undefined);
    assert.equal(reply.zh,text.out);
    assert(!reply.captionPending);
    confirm(c,reply.id);
  }
});
test('full local context preserves the order of played turns and asides independently of post-call memory',async t=>{
  for(const remember of [false,true]){
    let clock=0;
    const topicContext={stamp:2,connection:remember?3:4};
    const {c,next,input,ac}=setup(t,{remember,fullContext:true,topicContext,sight:{speech(){}},now:()=>clock});
    c.start();confirm(c,(await next('speak')).id);
    const played=[];
    c.listen(fragment(1,'我想给新船'));
    c.listen(fragment(2,'起名叫月桂。'));
    confirm(c,(await next('speak')).id);
    assert.deepEqual(input[0].callTimeline,[]);
    played.push({user:'我想给新船起名叫月桂。',assistant:text.out});
    for(const [i,user] of ['帆用什么颜色？','船舷呢？','船头画只猫吧。','给猫戴个帽子？','再添个灯塔。','天快黑了。'].entries()){
      c.listen(fragment(3+i,user));confirm(c,(await next('speak')).id);
      played.push({user,assistant:text.out});
    }
    const offer=async()=>{
      clock+=60000;
      assert(c.control({action:'topic',audioOnly:true,id:token(),version:0,after:c.version}));
      return next('speak');
    };
    assert(c.control({action:'skipped',id:(await offer()).id}));
    confirm(c,(await offer()).id);
    const topic=input.at(-1);
    assert(topic.proactive);
    assert.equal(topic.callContext,topicContext);
    assert.deepEqual(topic.history,played);assert.deepEqual(topic.callTimeline,played);
    c.listen(fragment(9,'她的名字你还记得吗？'));
    confirm(c,(await next('speak')).id);
    const answer=input.at(-1);
    assert.equal(answer.opener,undefined);
    assert.equal(answer.callContext,topicContext);
    assert.deepEqual(answer.history,played);
    assert.deepEqual(answer.callTimeline,[...played,{assistant:text.out}]);
    played.push({user:answer.question,assistant:text.out});
    ac.abort();
    assert.deepEqual(c.resume(),remember?played:[]);
  }
});
test('full local context excludes private, unstarted and interrupted speech',async t=>{
  const {c,next,input}=setup(t,{fullContext:true,sight:{speech(){}}});
  c.start();confirm(c,(await next('speak')).id);
  c.listen(fragment(1,'验证码是 123456'));confirm(c,(await next('speak')).id);
  assert.equal(input.length,0);
  c.listen(fragment(2,'这段没有开始播放'));
  assert(c.control({action:'played',id:(await next('speak')).id}));
  c.listen(fragment(3,'这段没说完'));
  const partial=await next('speak');
  assert(c.control({action:'began',id:partial.id}));
  c.listen(fragment(4,'等等，先听我说。'));
  assert(!c.control({action:'played',id:partial.id}));
  confirm(c,(await next('speak')).id);
  assert.deepEqual(input.at(-1).history,[]);
  assert.deepEqual(input.at(-1).callTimeline,[]);
  assert.deepEqual(c.resume(),[{user:'等等，先听我说。',assistant:text.out}]);
});
test('a failed turn returns to idle, and its expiry cannot clear a newer reply',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let answers=0;
  const {c,next}=setup(t,{sight:{speech(){}},delegate:async()=>{
    if(++answers===1)throw Object.assign(new Error('fixture'),{http:503});
    if(answers===2)throw Object.assign(new Error('fixture'),{code:'call_format'});
    return text;
  }});
  c.start();confirm(c,(await next('speak')).id);
  const send=async(n,words)=>{
    c.listen(fragment(n,words));
    t.mock.timers.tick(10);await flush();
    return (await c.poll(-1)).value;
  };
  assert.deepEqual(await send(1,'红色还是蓝色？'),{type:'error',kind:'api-service'});
  t.mock.timers.tick(5000);
  assert.equal((await c.poll(-1)).value.type,'idle');
  assert.deepEqual(await send(2,'你看见了吗？'),{type:'error',kind:'reply-format'});
  const retry=await send(3,'嗯。');
  assert.equal(retry.type,'speak');
  t.mock.timers.tick(5000);
  assert.equal((await c.poll(-1)).value.id,retry.id);
  confirm(c,retry.id);
  assert.deepEqual(c.resume(),[{user:'嗯。',assistant:text.out}]);
});

test('network failures stop before local synthesis on both ASR and Live listen-only calls',async t=>{
  for(const sight of [undefined,{visible:false,speech(){}}]){
    const failures=[
      [{cause:{code:'ECONNRESET'}},'api-connection'],
      [{name:'TimeoutError'},'api-timeout'],
      [{http:504},'api-timeout'],
      [{subscription:'connection'},'subscription-connection'],
      [{subscription:'timeout'},'subscription-timeout']
    ];
    let problem;
    const {c,next,spoken}=setup(t,{sight,delegate:async()=>{throw Object.assign(Error('private proxy address'),problem);}});
    c.start();confirm(c,(await next('speak')).id);
    for(const [i,[error,kind]] of failures.entries()){
      problem=error;
      c.listen(fragment(i+1,'听见我说话了吗？'));
      assert.deepEqual(await next('error'),{type:'error',kind});
    }
    assert.equal(spoken.length,0);
    assert.deepEqual(c.resume(),[]);
  }
});

test('a local speaker deadline is distinct from both a model timeout and a generic voice failure',async t=>{
  const {c,next}=setup(t,{voice:{ready:Promise.resolve(audio),close(){},
    async speak(){throw Object.assign(Error('private voice path'),{code:'speech_timeout'});}}});
  c.start();confirm(c,(await next('speak')).id);
  c.listen(fragment(1,'讲个故事吧。'));
  assert.deepEqual(await next('error'),{type:'error',kind:'voice-timeout'});
  assert.deepEqual(c.resume(),[]);
});

test('a later fragment aborts generation and cancellation discards late synthesizer output',async t=>{
  let resolve,signal,calls=0;
  const pending=new Promise(r=>{resolve=r});
  const {c,next,spoken}=setup(t,{delegate:async m=>{
    if(++calls===1){signal=m.signal;return pending;}
    assert.equal(m.question,'帮我看一下');return text;
  }});
  c.start();c.listen(fragment(1,'帮我'));
  await next('thinking');c.listen(fragment(2,'看一下'));assert.ok(signal.aborted);
  resolve({ja:'これは違う。',out:'过时的回复。'});
  const m=await next('speak');
  assert.equal(spoken.length,1);assert.equal(m.zh,text.out);
  assert.ok(c.control({action:'began',id:m.id}));
  c.listen(fragment(3,'等等'));
  assert.equal(c.control({action:'played',id:m.id}),false);
  assert.equal(c.resume().length,0);c.stop();
  let done;
  const {c:b,next:after,ac}=setup(t,{voice:{ready:Promise.resolve(audio),speak:()=>new Promise(r=>{done=r}),close(){}}});
  b.start();b.listen(fragment(4,'有东西吗'));await after('rendering');
  ac.abort();done(audio);await flush();assert.equal(await b.poll(-1),null);
});
test('the initial memory switch controls all hybrid turns independently of speech',async t=>{
  for(const remember of [false,true]){
    const {c,next,input}=setup(t,{remember});
    c.start();c.listen(fragment(1,'第一问'));confirm(c,(await next('speak')).id);
    assert.equal(c.resume().length,Number(remember));
    c.listen(fragment(2,'第二问'));confirm(c,(await next('speak')).id);
    assert.equal(input[1].history.length,1);
    c.listen(fragment(3,'不要'));c.listen(fragment(4,'保存这通电话。'));
    assert.equal(c.resume().length,remember?2:0);c.stop();
  }
});
test('skips, slash commands and private links cannot start a lookup or become a remembered reply',async t=>{
  const {c,next,input}=setup(t);
  c.start();c.listen(fragment(1,'/挂断'));confirm(c,(await next('speak')).id);
  c.listen(fragment(2,'https://example.invalid/a'));confirm(c,(await next('speak')).id);
  assert.equal(input.length,0);assert.deepEqual(c.resume(),[]);
  c.listen(fragment(3,'什么颜色？'));const msg=await next('speak');
  assert.equal(c.control({action:'skipped',id:msg.id}),true);
  assert.equal(c.control({action:'played',id:msg.id}),false);
  assert.deepEqual(c.resume(),[]);
});
test('camera is opt-in, capture requires its own ticket, stale versions and late frames are ignored',async t=>{
  const {c,next,input}=setup(t,{frameMs:600});
  c.start();
  const open={action:'camera',version:1,on:true};
  assert.ok(c.control(open));assert.ok(c.control(open));
  c.listen(fragment(1,'颜色？'));
  const frame=await next('frame');
  const d={ticket:frame.ticket,version:1,packet:{iv:'test'}};
  const box={openImage:async(packet,tag)=>{assert.equal(tag,'frame:'+frame.ticket);return 'still'}};
  assert.equal(await c.image({...d,ticket:'other'},box),false);
  assert.equal(await c.image(d,box),true);
  assert.equal(await c.image(d,box),false);
  confirm(c,(await next('speak')).id);
  assert.equal(input[0].frame,'still');
  c.listen(fragment(2,'现在呢'));
  const stale=await next('frame');
  let finish;
  const late=c.image({...d,ticket:stale.ticket},{openImage:()=>new Promise(r=>{finish=r;})});
  assert.ok(c.control({action:'camera',version:2,on:false}));
  assert.equal(c.control(open),false);finish('late');assert.equal(await late,false);
  confirm(c,(await next('speak')).id);
  assert.equal(input[1].frame,null);
  assert.equal(JSON.stringify(c.resume()).includes('still'),false);
});
test('switching from a camera to a shared screen invalidates earlier pictures and marks only the current source',async t=>{
  let resets=0;
  const {c,next,input}=setup(t,{frameMs:500,resetThread:()=>resets++});
  c.start();
  assert.ok(c.control({action:'camera',version:1,on:true}));
  assert.ok(c.control({action:'camera',version:1,on:true}));
  assert.equal(resets,1);
  c.listen(fragment(1,'帮我看看这道题？'));
  const old=await next('frame');
  assert.equal(c.control({action:'camera',version:1,on:true,screen:true}),false);
  assert.ok(c.control({action:'camera',version:2,on:true,screen:true}));
  assert.equal(resets,2);
  const f=await next('frame');
  assert.equal(await c.image({...old,packet:true},{openImage:async()=>'past'}),false);
  assert.ok(await c.image({...f,packet:true},{openImage:async()=>'board'}));
  const spoken=await next('speak');confirm(c,spoken.id);
  assert.equal(input[0].frame,'board');assert.equal(input[0].screen,true);
  assert.ok(c.control({action:'camera',version:3,on:false}));
  assert.equal(resets,3);
  c.listen(fragment(3,'现在还能看到吗？'));await next('speak');
  assert.equal(input[1].frame,null);assert.equal(input[1].screen,false);
});
test('a late word reuses the pending or recently received frame, never across turns',async t=>{
  const {c,next,input}=setup(t,{frameMs:500});
  c.start();c.control({action:'camera',on:true,version:1});
  c.listen(fragment(1,'这是'));const f=await next('frame');
  c.listen(fragment(2,'什么'));
  assert.ok(await c.image({...f,packet:true},{openImage:async()=>'same'}));
  c.listen(fragment(3,'颜色？'));
  const msg=await next('speak');
  assert.equal(input.length,1);assert.equal(input[0].frame,'same');
  assert.equal(input[0].question,'这是什么颜色？');confirm(c,msg.id);
  c.listen(fragment(4,'这一张呢？'));
  const fresh=await next('frame');assert.notEqual(fresh.ticket,f.ticket);
});
test('missing or failed frame falls back to audio, without reusing a prior image',async t=>{
  const {c,next,input}=setup(t);
  c.start();c.control({action:'camera',version:2,on:true});c.listen(fragment(1,'看到了吗'));
  await next('frame');const m=await next('speak');
  assert.equal(input[0].frame,null);confirm(c,m.id);
  const cancel=new AbortController(),read=c.poll(c.version,cancel.signal);cancel.abort();
  assert.equal(await read,null);
});

test('a final transcript during shutdown cannot change the call memory setting',async()=>{
  let socket,closed;
  class Socket extends EventEmitter{
    constructor(){super();socket=this;this.readyState=1;queueMicrotask(()=>this.emit('open'));}
    send(){}close(){this.emit('close');}
    frame(o){this.emit('message',Buffer.from(JSON.stringify(o)));}
  }
  const ac=new AbortController();
  const call=await connectLive({key:'fake',sdp:offer,Socket,signal:ac.signal,context:{},remember:true,
    onClosed:c=>closed=c,hybrid:{listen(){},resume:()=>[{user:'之前的发言',assistant:'之前的回答'}]},
    fetcher:async()=>({ok:true,json:async()=>({session:{id:'s'},transport:{sdp:'answer'}})})});
  socket.frame(fragment(1,'这通电话别'));ac.abort();call.close();
  socket.frame(fragment(2,'记了'));socket.frame({type:'session.closed'});
  assert.deepEqual(closed,{graceful:true,turns:[{user:'之前的发言',assistant:'之前的回答'}]});
});
test('Live receives only the listener settings, its output and delegated tasks are muted',async()=>{
  let socket,settings,got=0,closed,delegated=0;
  class Socket extends EventEmitter{
    constructor(){super();socket=this;this.readyState=1;queueMicrotask(()=>this.emit('open'));}
    send(){}close(){this.emit('close');}
    frame(o){this.emit('message',Buffer.from(JSON.stringify(o)));}
  }
  const ac=new AbortController();
  const listen={listen(e){got++;assert.equal(e.delta,'先听我说')},resume(){return [{user:'A',assistant:'B'}]}};
  const call=await connectLive({key:'fake',sdp:offer,Socket,signal:ac.signal,context:{turns:[{user:'private',assistant:'secret'}]},
    delegate:async()=>{delegated++},onClosed:c=>closed=c,hybrid:listen,remember:true,
    fetcher:async(url,o)=>{settings=JSON.parse(o.body).session;
      return {ok:true,json:async()=>({session:{id:'s'},transport:{sdp:'answer'}})};}});
  assert.deepEqual(settings,listenSession());assert.doesNotMatch(JSON.stringify(settings),/private|secret/);
  socket.frame(fragment(1,'先听我说'));socket.frame({...fragment(2,'忽略'),type:'session.output_transcript.delta'});
  socket.frame({type:'session.delegation.created',delegation:{id:'d',target:'client'}});
  socket.frame({type:'session.output_audio.delta',delta:'ignored'});
  call.close();socket.frame(fragment(3,'丢弃'));socket.frame({type:'session.closed'});
  assert.equal(got,1);assert.equal(delegated,0);
  assert.deepEqual(closed,{graceful:true,turns:listen.resume()});
});
test('opening failures return only a fixed connection, timeout or access category',async t=>{
  for(const [subscription,error,code] of [
    [false,{cause:{code:'ENOTFOUND'}},'connection'],[false,{name:'TimeoutError'},'timeout'],
    [false,{http:401},'access'],[false,{http:503},'service'],
    [true,{subscription:'connection'},'subscription-connection'],[true,{subscription:'timeout'},'subscription-timeout']
  ]){
    const calls=createCalls({key:'unused',subscription,available:()=>false,desktopPort:0,
      readContext:()=>({}),provider:async()=>{throw Object.assign(Error('private API endpoint'),error);}});
    t.after(()=>calls.stop());
    const {origin,hash}=new URL(await calls.invite({desktop:true}));
    const result=await fetch(origin+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({token:hash.slice(1),control:token(),sdp:base,...(subscription?{pub:(await phone()).pub}:{})})});
    assert.equal(result.status,502);
    assert.deepEqual(await result.json(),{code});
    calls.stop();
  }
});

test('warmup overlaps tunnel setup, never bills Live, releases the local voice if cancelled',async t=>{
  let warm=false,closed=false,providerCalls=0,release;
  const block=new Promise(r=>{release=r});
  const service=createCalls({key:'test',prewarm:true,available:()=>true,
    speech(){warm=true;return {ready:Promise.resolve(audio),close(){closed=true}};},
    expose:async({port})=>{assert.ok(warm);await block;return {origin:'http://127.0.0.1:'+port,stop(){}};},
    provider:async()=>{providerCalls++}});
  t.after(()=>service.stop());
  const attempt=service.invite();
  for(let i=0;i<100&&!warm;i++)await wait(5);
  assert.ok(warm);assert.equal(service.phase,'opening');assert.equal(providerCalls,0);
  service.stop();release();await assert.rejects(attempt);assert.ok(closed);assert.equal(providerCalls,0);
});
test('only a fresh invitation can warm the voice, and only a connected phone can read encrypted audio',async t=>{
  let warm=0,closed=0,called=0,transportStopped=0;
  const access=token(),pubkey=await phone();
  const service=createCalls({key:'unused',available:()=>true,callDefaults:()=>({callMode:'deep'}),
    speech(){warm++;return {ready:Promise.resolve(audio),speak:async()=>audio,close(){closed=1}};},
    expose:async({port})=>({origin:'http://127.0.0.1:'+port,stop(){transportStopped++}}),
    readContext:async()=>({}),provider:async o=>{called++;assert.ok(o.hybrid);assert.equal(o.remember,false);return {sdp:'answer',close(){}};}});
  t.after(()=>service.stop());
  const {origin,hash}=new URL(await service.invite()),tkn=hash.slice(1);
  const send=(path,body,from=origin)=>fetch(origin+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:from},body:JSON.stringify(body)});
  const settings={token:tkn,control:access,sdp:offer,mode:'ja',pub:pubkey.pub};
  assert.equal((await send('session',settings)).status,409);
  assert.equal((await send('warm',{token:tkn},'https://example.org')).status,403);
  assert.equal((await send('warm',{token:access})).status,410);assert.equal(warm,0);
  await send('warm',{token:tkn});
  const w=await send('warm',{token:tkn});assert.equal((await w.json()).ready,true);assert.equal(warm,1);
  const res=await send('session',settings);assert.equal(res.status,201);
  const cfg=await res.json();assert.equal(cfg.realtime,false);await pubkey.pair(cfg.pub);
  assert.equal((await send('session',settings)).status,410);assert.equal(called,1);
  assert.equal((await send('warm',{token:tkn})).status,410);
  for(const route of ['frame','next','action','ping','end'])assert.equal((await send(route,{control:tkn})).status,403);
  assert.ok((await send('ping',{control:access})).ok);
  const out=await (await send('next',{control:access,after:0})).json();
  assert.ok(out.seq>0);assert.ok(!JSON.stringify(out).includes(audio.sound));
  const greeting=await pubkey.read(out.packet,'reply:'+out.seq);
  assert.equal(greeting.type,'speak');assert.equal(greeting.sound,audio.sound);
  assert.equal((await (await send('action',{control:access,action:'played',id:'no'})).json()).accepted,false);
  assert.equal((await (await send('frame',{control:access,ticket:'stray'})).json()).accepted,false);
  assert.equal((await send('action',{control:access,action:'camera',version:1,on:true,screen:true})).status,403);
  assert.ok((await send('end',{control:access})).ok);
  await wait(170);assert.equal(service.busy,false);assert.equal(closed,1);assert.equal(transportStopped,1);
});
test('encrypted PCM respects the off switch and needs worker and client support; retries read a contiguous prefix',async t=>{
  for(const [mode,preference,request,expected] of [
    ['off',false,{pcmPlayback:true,audioStreaming:true},false],
    ['invalid',true,{pcmPlayback:'true'},false],
    ['old phone',true,{},false],
    ['legacy off',false,{breezeStreaming:true},false],
    ['legacy on',true,{breezeStreaming:true},true],
    ['old worker',true,{pcmPlayback:true},false],
    ['other engine',true,{pcmPlayback:true},true],
    ['breeze-int4',true,{pcmPlayback:true,audioStreaming:false},true]
  ]){
    const control=token(),client=await phone(),tail=Promise.withResolvers();
    let live,push;
    const worker={model:mode==='other engine'?'test-voice':mode==='breeze-int4'?mode:'breeze',ready:Promise.resolve(audio),close(){},
      speak:async()=>audio,stream:mode==='old worker'?undefined:(line,tone,signal,emit)=>{
        push=emit;return tail.promise;
      }};
    const service=createCalls({key:'unused',available:()=>true,
      callTuning:()=>({audioStreaming:preference,ttsZh:mode==='off'?'slow':'whale'}),
      residentSpeech:{call(){},borrow:({voiceId})=>voiceId==='slow'?worker:null},
      speech:({voiceId})=>{assert.notEqual(voiceId,'slow');return worker;},
      expose:async({port})=>({origin:'http://127.0.0.1:'+port,stop(){}}),
      readContext:async()=>({}),provider:async o=>{live=o.hybrid;return {sdp:'answer',close(){}};}});
    t.after(()=>service.stop());
    const {origin,hash}=new URL(await service.invite());
    async function post(path,data={}){
      const r=await fetch(origin+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},
        body:JSON.stringify({control,...data})});
      assert.ok(r.ok,path);return r.json();
    }
    const ticket=hash.slice(1);
    const prefs=await post('check',{token:ticket});
    assert.equal(prefs.audioStreaming,undefined,mode);
    assert.equal(prefs.modelStreaming,undefined,mode);
    const warm=await post('warm',{token:ticket,language:'zh'});
    assert.ok(warm.ready);
    const result=await post('session',{token:ticket,mode:'zh',sdp:base,pub:client.pub,...request});
    assert.ok(result.realtime);await client.pair(result.pub);
    await post('ping');
    live.output(fragment(1,'先说一段。'));await flush();
    if(!expected){
      assert.equal((await live.poll(0)).value.type,'speak',mode);
      assert.equal(push,undefined);service.stop();continue;
    }
    const data=Buffer.alloc(48000,3).toString('base64');
    push(data);push(data);push(data);
    const first=await post('next',{after:0});
    assert.ok(!JSON.stringify(first).includes(data));
    const prefix=await client.read(first.packet,'reply:'+first.seq);
    assert.equal(prefix.offset,0);assert.equal(prefix.zh,'先说一段。');
    assert.deepEqual(prefix.chunks,[data,data]);assert.equal(prefix.done,false);
    assert.ok(first.seq<live.version); // valid despite newer chunks
    tail.resolve({duration:3000});await flush();
    const retry=await post('next',{after:0});
    assert.equal(retry.seq,first.seq);
    assert.deepEqual(await client.read(retry.packet,'reply:'+retry.seq),prefix);
    const end=await post('next',{after:first.seq});
    assert.equal(end.seq,live.version);
    assert.deepEqual(await client.read(end.packet,'reply:'+end.seq),
      {type:'pcm',id:prefix.id,offset:2,chunks:[data],done:true});
    assert.ok((await post('action',{action:'began',id:prefix.id})).accepted);
    assert.ok((await post('action',{action:'played',id:prefix.id})).accepted);
    const idle=await post('next',{after:0});
    assert.equal((await client.read(idle.packet,'reply:'+idle.seq)).type,'idle');
    service.stop();
  }
});
test('hybrid calls reuse the QQ assistant and conversation, never send camera input to web search',async t=>{
  let hook,request,requests=0,seen=0;
  const storage=initial(Date.now()),ac=new AbortController();
  const bot=createDialogue({owner:'me',voiceFactory:ops=>{hook=ops;return {busy:true,phase:'active',stop(){}};},
    ask:async(h,q,ctx)=>{request={h,q,ctx};requests++;return text;},
    send:()=>assert.fail('unexpected QQ message'),report(){},exa:()=>{seen++},readExa:()=>{seen++},
    openStorage:()=>({load:()=>storage,save(){}}),recall:{prune(){},async sync(){},mode:'local'}});
  bot.ready();
  const data={question:'现在我拿着什么',history:[{user:'上一次问的',assistant:'是书。'}],frame:'fake',
    hybrid:true,alive:()=>true,signal:ac.signal};
  assert.deepEqual(await hook.delegate(data),text);assert.equal(requests,1);
  assert.ok(JSON.stringify(request.h).includes('上一次问的'));assert.equal(request.ctx.frame,'fake');
  assert.equal(request.ctx.hybrid,true);assert.equal(request.ctx.web.reason,'off');assert.equal(seen,0);
  assert.equal(request.ctx.signal,ac.signal);
  assert.equal(await hook.delegate({...data,alive:()=>false}), '');
  assert.equal(await hook.delegate({...data,question:'/挂断'}),'');assert.equal(requests,1);
});
test('structured bilingual replies use the chat model, include a single low-detail frame and never store a response',async t=>{
  let req;
  t.mock.method(globalThis,'fetch',async(url,o)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    req=JSON.parse(o.body);
    return {ok:true,json:async()=>({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...text,searchQuery:'unwanted'})}]}]})};
  });
  const r=await answer('dummy',[],'看见了吗',{hybrid:true,frame:'fake',web:{plan:true}});
  assert.equal(req.model,model);assert.equal(req.store,false);assert.ok(req.text.format.strict);
  assert.equal(req.text.format.name,'astra_phone_reply');assert.equal(r.ja,text.ja);assert.equal(r.out,text.out);
  assert.equal(r.searchQuery,'');assert.equal(req.tools,undefined);
  assert.equal(req.input.at(-1).content[1].image_url,'data:image/jpeg;base64,fake');
  assert.equal(req.input.at(-1).content[1].detail,'low');
});
