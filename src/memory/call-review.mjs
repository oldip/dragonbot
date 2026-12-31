import {createHash} from 'node:crypto';
import {batches,limits,validSummary} from './context.mjs';
import {learn,localTime,savedTurns,sensitive} from './memory.mjs';
import {mergeFollowUps} from './follow-ups.mjs';

const reviewPolicy={...limits,batchTokens:24_000,summaryChars:720};
const safe=s=>typeof s==='string'&&!!s.trim()&&!sensitive(s)&&
  !/trycloudflare\.com|data:(?:audio|image)\/|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/i.test(s);
export function callTurns(turns,display=text=>text){
  if(!Array.isArray(turns))return [];
  return savedTurns(turns.filter(t=>safe(t?.user)&&safe(t?.assistant))
    .map(({user,assistant})=>({user:display(user),assistant:display(assistant),source:'call'})));
}

// The encrypted vault already contains the text. Keep just its range and a
// fingerprint so a restart can never mistake adjacent QQ messages for a call.
const signature=turns=>createHash('sha256').update(JSON.stringify(turns.map(t=>[t.user,t.assistant]))).digest('hex');
export function callTicket(start,turns,at,allowFollow){
  return {start,turns:turns.length,at,allowFollow:!!allowFollow,signature:signature(turns)};
}
function validRange(entry){
  return Number.isSafeInteger(entry?.at)&&entry.at>=0&&entry.at<=8.64e15&&
    Number.isSafeInteger(entry.turns)&&entry.turns>0;
}
export function recoverCall(entry,session,digest){
  if(!validRange(entry)||!Number.isSafeInteger(entry.start)||entry.start<0)return [];
  const offset=entry.start-(digest?.turns||0);
  if(offset<0||offset+entry.turns>session.length)return [];
  const turns=callTurns(session.slice(offset,offset+entry.turns));
  return turns.length===entry.turns&&signature(turns)===entry.signature?turns:[];
}
export function readCallSummary(value){
  if(!validRange(value)||!validSummary(value.text,reviewPolicy)||!safe(value.text))return null;
  return {text:value.text.trim(),at:value.at,turns:value.turns};
}

// Retrieve from the same local index as QQ. Prefer explicit corrections, then
// sample the whole batch. Only retrieval is sampled, never the review input.
async function related(draft,batch,recall,signal,changes){
  if(!draft.notes.length)return [];
  const queries=new Set();
  for(const {user} of batch){
    if(/改成|改了|更正|说错|换成|换了|不再|以前|现在最|其实|纠正|不喜欢|不喝|改叫|instead|update/i.test(user))
      queries.add(user);
    if(queries.size===4)break;
  }
  const text=batch.map(t=>t.user).join(' ');
  const width=Math.min(text.length,210),count=Math.min(6,Math.ceil(text.length/width));
  for(let i=0;i<count;i++){
    const start=Math.round(i*(text.length-width)/Math.max(1,count-1));
    queries.add(text.slice(start,start+width));
  }
  const selected=new Map();
  const include=({ref,text})=>{
    const note=draft.notes[ref-1];
    if(note?.text===text&&safe(text))selected.set(ref,{ref,text,pinned:!!note.pinned});
  };
  for(const q of queries){
    signal.throwIfAborted();
    const matches=await recall.search(draft,q,{explicit:true});
    for(const match of matches)include(match);
    if(selected.size>=20)break;
  }
  // Let later batches correct memories proposed earlier in the same call.
  for(const note of changes.keys())include({ref:draft.notes.indexOf(note)+1,text:note.text});
  return [...selected.values()];
}

function sourceOf(candidate,batch){
  if(!Number.isInteger(candidate?.turn)||!safe(candidate.quote))return '';
  const user=batch[candidate.turn-1]?.user;
  return user&&candidate.quote.trim().length>=2&&user.includes(candidate.quote.trim())?user:'';
}

// Reuse QQ's evidence, sensitivity, deduplication and pinned-note
// rules. Resolve references by object identity, never by a stale array index.
function insert(draft,{source,text,quote,before},at){
  const replace=before?draft.notes.indexOf(before)+1:0;
  if(before&&(!replace||before.pinned))return null;
  const selected=before?[{ref:replace,text:before.text}]:[];
  return learn(draft,source,{notes:[{text,quote,replace}]},at,selected,'call')?draft.notes.at(-1):null;
}

export async function prepareCallReview({data,turns,at,recall,reviewCall,signal,policy=reviewPolicy}){
  // The foreground may pin, replace or delete a memory during model I/O.
  // Use a separate list and vector cache until the entire review succeeds.
  const index=data.vectorIndex;
  const draft={notes:[...data.notes],enabled:true,followUps:[],
    vectorIndex:index&&{version:index.version,rows:{...index.rows}}};
  const changes=new Map();
  let summary=null;
  for(const batch of batches(turns,policy)){
    const notes=await related(draft,batch,recall,signal,changes);
    signal.throwIfAborted();
    const result=await reviewCall({time:localTime(at),turns:batch,previous:summary?.text||'',notes,signal});
    signal.throwIfAborted();
    summary=readCallSummary({text:result?.summary,turns:turns.length,at});
    if(!summary||!Array.isArray(result.notes)||result.notes.length>12)throw new Error('invalid call review');
    const originals=new Map(notes.map(n=>[n.ref,draft.notes[n.ref-1]]));
    for(const n of result.notes){
      const source=sourceOf(n,batch);
      if(!source||!safe(n.text)||!['fact','moment'].includes(n.kind)||!Number.isInteger(n.replace))continue;
      const before=originals.get(n.replace);
      if(n.replace&&!before)continue;
      const edit={source,text:n.text,quote:n.quote,kind:n.kind,before};
      const inserted=insert(draft,edit,at);
      if(!inserted)continue;
      if(changes.has(before)){
        edit.before=changes.get(before).before;
        changes.delete(before);
      }
      changes.set(inserted,edit);
    }
    for(const follow of Array.isArray(result.followUps)?result.followUps:[]){
      const source=sourceOf(follow,batch);
      if(source&&safe(follow.topic))learn(draft,source,{followUps:[follow]},at,[],'call');
    }
  }
  if(!summary)throw new Error('empty call review');
  if(changes.size)await recall.sync(draft);
  return {summary,edits:[...changes.values()],followUps:draft.followUps,index:draft.vectorIndex};
}

// Run synchronously on the QQ write queue. The caller saves this whole copy
// once. No model quote, draft reference, or embedding of a deleted note is kept.
export function applyCallReview(data,result,allowFollow,now,excludedTopics){
  const next={...data,notes:[...data.notes],callSummary:result.summary};
  for(const edit of result.edits)insert(next,edit,result.summary.at);
  if(result.index&&(!next.vectorIndex||next.vectorIndex.version===result.index.version)){
    next.vectorIndex={version:result.index.version,rows:{...result.index.rows,...next.vectorIndex?.rows}};
  }
  if(allowFollow)mergeFollowUps(next,result.followUps,now,excludedTopics);
  return next;
}
