import {MediaFileType} from '@tencent-connect/qqbot-nodejs';
import {isVoiceAttachment} from '@tencent-connect/qqbot-nodejs/protocol';
import {downloadQQ} from './vision.mjs';
import {transcribeVoice} from './voice-note.mjs';

export function voiceAttachment(msg){
  // Quoted messages live in msgElements. Only listen to the current voice note.
  const item=msg.attachments[0];
  if(item&&(item.voice_wav_url||item.asr_refer_text||isVoiceAttachment(item)))return item;
}

export async function readVoiceAudio(item,{token,request=fetch,transcribe=transcribeVoice,model,signal}){
  const limit=10*1024*1024;
  if(Number(item.size)>limit)return '';
  for(const url of new Set([item.voice_wav_url,item.url])){
    if(!url||signal?.aborted)continue;
    let bytes;
    try{
      bytes=await downloadQQ({url},limit,token,request,signal);
      const text=(await transcribe(bytes,{model,signal})).trim();
      if(text)return text;
    }catch{
      // The converted WAV can expire separately from the original recording.
    }finally{bytes?.fill(0);}
  }
  return '';
}

// Only the local speech worker's short base64 clips are eligible for a single
// in-memory upload. Never accept a media URL, disk path or caller-supplied name.
function validClip({fmt,sound,duration}={}){
  return (fmt==='wav'||fmt==='mp3')&&Number.isFinite(duration)&&duration>=200&&duration<25000&&
    typeof sound==='string'&&sound.length>=100&&sound.length<3300000&&
    Buffer.from(sound,'base64').toString('base64')===sound;
}

// The dialogue checks ownership before calling us. Snapshot the reply anchor
// before upload so cancellation or a later message cannot retarget the clip.
export async function uploadQQVoice(bot,target,clip){
  const {scope,targetId,msgId}=target??{};
  if(scope!=='c2c'||typeof targetId!=='string'||!/^[a-zA-Z0-9_-]{1,256}$/.test(targetId)||
     typeof msgId!=='string'||!msgId||/[\s\x00-\x1f\x7f]/u.test(msgId))throw Error('invalid voice reply anchor');
  if(!clip||!validClip(clip))throw Error('invalid voice clip');

  // SDK 1.1.0 drops file_name for small voice buffers in uploadMedia().
  // The single-chat binary upload endpoint requires it. Keep the SDK's token
  // handling, but never ask the file server to send an unanchored message.
  const upload=await bot.api.post('/v2/users/'+targetId+'/files',{
    file_type:MediaFileType.VOICE,file_name:'reply.'+clip.fmt,file_data:clip.sound,srv_send_msg:false
  });
  const ticket=upload?.file_info;
  if(typeof ticket!=='string'||!ticket.trim())throw Error('missing voice upload ticket');
  return sender(bot,{scope,targetId,msgId},ticket);
}

function sender(bot,target,ticket){
  let used=false;
  return async function sendUploadedVoice(){
    if(used)throw Error('voice reply already attempted');
    used=true;
    let receipt;
    try{
      receipt=await bot.send({target,msgType:7,media:{file_info:ticket},extra:{msg_seq:1}});
    }catch(error){
      // A definitive refusal permits the caller to send text. In particular,
      // QQ's duplicate and delivery-error codes do not prove non-delivery.
      if([400,403,413,415,422].includes(error?.httpStatus)&&
         ![40054005,50055002].includes(Number(error.bizCode)))return false;
      throw error;
    }
    if(typeof receipt?.id!=='string'||!receipt.id.trim())throw Error('unconfirmed voice reply');
    return true;
  };
}
