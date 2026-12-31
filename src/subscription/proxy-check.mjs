import {cleanEnvironment,CodexSession,classify} from './codex.mjs';
import {normalizeProxy,resolveProxy} from './proxy.mjs';
import {readProxy,saveProxy} from './proxy-settings.mjs';
import {subscriptionText} from './text.mjs';
import {officialEndpoint} from '../companion.mjs';
import {apiRoute,networkFailure} from './network.mjs';

async function checkApi(proxy,system){
  const url=officialEndpoint+'/models';
  let source;
  try{
    const route=await apiRoute('api',url,{proxy,system});
    source=route.source;
    const start=performance.now();
    const res=await route.fetch(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(12000)});
    await res.body?.cancel().catch(()=>{});
    // No key is sent. A 401 is the expected reply to an anonymous request.
    // Region, gateway and rate-limit errors must not appear as a green test.
    if(res.status===401||res.ok)return {ok:true,proxy,source,ms:Math.round(performance.now()-start)};
    const reason=networkFailure({http:res.status})||({403:'access',429:'limit'})[res.status]||'service';
    return {ok:false,source,reason};
  }catch(error){return {ok:false,source,reason:networkFailure(error)||'connection'};}
}

// Only the local desktop helper can invoke this. Opening preferences and
// saving a choice must never run a model turn. A test never changes the file.
export async function proxyAction({action,proxy:input,target='subscription'},{root,system,find,launch}={}){
  let proxy;
  if(action==='proxyRead'){
    try{proxy=readProxy(root);}catch{return {ok:false,reason:'storage'};}
  }else{
    if(!['proxySave','proxyTest'].includes(action)||!input)return {ok:false,reason:'invalid'};
    try{proxy=normalizeProxy(input);}catch{return {ok:false,reason:'invalid'};}
  }
  if(action==='proxyTest'){
    if(target==='api')return checkApi(proxy,system);
    if(target!=='subscription')return {ok:false,reason:'invalid'};
  }
  const client=action==='proxyTest'?new CodexSession({find,launch,root}):null;
  let remote;
  try{remote=client?.remote;}catch{return {ok:false,reason:'connection'};}
  const route=remote?{source:'ssh'}:
    await resolveProxy(proxy,cleanEnvironment(),system,action==='proxyTest'?target:undefined);
  const {source}=route;
  if(action==='proxySave'){
    try{saveProxy(proxy,root);}catch{return {ok:false,reason:'storage'};}
  }
  if(action!=='proxyTest')return {ok:true,proxy,source};

  // A cached model list or an open proxy port does not prove text replies
  // work. Use the same isolated turn as a subscription call, without history.
  const start=performance.now();
  try{
    client.proxyRoute=route;
    await subscriptionText({input:'请只回复 OK'},{client,timeout:18500});
    return {ok:true,proxy,source,ms:Math.round(performance.now()-start)};
  }catch(error){
    return {ok:false,source,reason:classify(error).subscription};
  }
}
