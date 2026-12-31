// Short-lived desktop helper. No QQ login, transcript, tools or memory vault.
import {createInterface} from 'node:readline';
import {avatarLibrary} from './calls/avatar.mjs';
import {chatCandidate,listModels,modelListFailure} from './chat/provider.mjs';
import {parseCompanion,flash,deepseekWindow} from './companion.mjs';
import {networkFailure} from './subscription/network.mjs';

delete process.env.OPENAI_API_KEY;
delete process.env.DEEPSEEK_API_KEY;
async function handle(req){
  if(['proxyRead','proxySave','proxyTest'].includes(req?.action)){
    const {proxyAction}=await import('./subscription/proxy-check.mjs');
    return proxyAction(req);
  }
  if(req?.action==='subscription'){
    const {checkSubscription}=await import('./subscription/codex.mjs');
    return checkSubscription();
  }
  if(req?.action==='avatars'){
    try{
      return {models:avatarLibrary().models.map(({id,label})=>({id,label}))};
    }catch{return {models:[]};}
  }
  if(req?.action==='models'){
    let ids;
    try{ids=await listModels({protocol:req.protocol,endpoint:req.endpoint},req.credential);}
    catch(e){return modelListFailure(e);}
    if(req.protocol==='deepseek')return {models:ids.map(id=>({id,label:id===flash?'DeepSeek Flash':'DeepSeek V4 Pro',
      images:id===flash,window:deepseekWindow}))};
    return {ids,chatCount:req.protocol==='openai'?ids.filter(chatCandidate).length:0};
  }
  if(req?.action==='validate'){
    const profile=parseCompanion(req.profile);
    return {ok:true,endpoint:profile.customEndpoint||profile.endpoint};
  }
  return {error:'invalid'};
}
const input=createInterface({input:process.stdin,terminal:false});
let preview;
for await(const line of input){
  if(preview)break;
  let result;
  try{
    const req=JSON.parse(line.replace(/^\uFEFF/,''));
    if(req?.action==='preview'){
      const {openAvatarPreview}=await import('./calls/avatar-studio.mjs');
      preview=await openAvatarPreview(undefined,req.avatar);
      result=preview?{url:preview.url}:{error:'missing'};
    }else result=await handle(req);
  }
  catch(e){
    result={error:networkFailure(e)??([401,403].includes(e.http)?'auth':e.http?'http':e.message==='profile'?'profile':
      e.message==='endpoint'?'endpoint':'failed')};
  }
  process.stdout.write(JSON.stringify(result)+'\n');
  // A live stdin ties this read-only window to its parent. The desktop
  // releases the helper as soon as the first WebGL frame has been painted.
  if(!preview)break;
}
preview?.close();
