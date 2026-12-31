import {spawn} from 'node:child_process';
import {isAbsolute} from 'node:path';
const MiB=1024*1024;
const maxFile=10*MiB,maxBatch=18*MiB;
export class PictureError extends Error {}
const bad=()=>new PictureError('这张图没能读到。试着重新发一遍原图，或换成 JPG、PNG、WebP、GIF。');
const large=()=>new PictureError('图片有点大。单张最多 10 MB，一条消息最多 4 张、合计 18 MB。可以拆开发。');
export function pictures(msg){
  const a=Array.isArray(msg.attachments)?msg.attachments:[];
  return a.filter(v=>/^(?:image(?:\/|$)|photo$|sticker$|gif$)/i.test(v?.content_type??'')||
    /\.(?:png|jpe?g|gif|webp)$/i.test(v?.filename??'')||/\.(?:png|jpe?g|gif|webp)(\?|$)/i.test(v?.url??''));
}
function mediaUrl(source){
  const u=new URL(/^\/\//.test(source)?'https:'+source:source);
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port)throw bad();
  const h=u.hostname;
  if(!['multimedia.nt.qq.com.cn','multimedia.nt.qq.com','grouptalk.c2c.qq.com','gchat.qpic.cn','c2cpicdw.qpic.cn','q.qlogo.cn'].includes(h)&&
    !/\.(qpic\.cn|gtimg\.cn|gtimg\.com|qlogo\.cn)$/.test(h))throw bad();
  u.protocol='https:';
  return u;
}
export async function downloadQQ(item,limit,token,request,cancel){
  let url=mediaUrl(item.url);
  const timeout=AbortSignal.timeout(15000);
  const signal=cancel?AbortSignal.any([cancel,timeout]):timeout;
  let authorized=false;
  for(let attempt=0;attempt<4;attempt++){
    // No QQ token on redirects or third-party hosts. Try signed URLs as-is first.
    const canAuth=url.hostname==='multimedia.nt.qq.com.cn'&&url.pathname==='/download';
    const headers=authorized&&canAuth?{Authorization:'QQBot '+await token()}:{};
    const res=await request(url,{headers,redirect:'manual',signal});
    if(res.status>=300&&res.status<400&&res.headers.get('location')){
      await res.body?.cancel();
      url=mediaUrl(new URL(res.headers.get('location'),url).href);authorized=false;continue;
    }
    if(!res.ok||!res.body||/^text\/|^application\/json/i.test(res.headers.get('content-type')??'')){
      await res.body?.cancel();
      if(canAuth&&!authorized&&[200,401,403].includes(res.status)){authorized=true;continue;}
      throw bad();
    }
    if(Number(res.headers.get('content-length'))>limit){await res.body.cancel();throw large();}
    const data=[];let n=0;
    for await (const chunk of res.body){
      n+=chunk.length;
      if(n>limit)throw large();
      data.push(chunk);
    }
    return Buffer.concat(data,n);
  }
  throw bad();
}
function imageType(b){
  if(b.length<12)throw bad();
  if(b.readUInt16BE(0)===0xffd8&&b[2]===255)return 'jpeg';
  if(b.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'png';
  if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'webp';
  if(/^GIF8[79]a$/.test(b.toString('ascii',0,6)))return 'gif';
  throw bad();
}
function countFrames(b){
  const table=v=>v&128?3*(2<<(v&7)):0;
  const pixels=b.readUInt16LE(6)*b.readUInt16LE(8);
  if(!pixels||pixels>12000000)throw large();
  let count=0,i=13+table(b[10]);
  while(i<b.length){
    const kind=b[i++];
    if(kind===0x3b)break;
    if(kind===0x21)i++;
    else if(kind===0x2c){
      if(i+9>b.length)throw bad();
      if(b.readUInt16LE(i+4)*b.readUInt16LE(i+6)>12000000)throw large();
      count++;
      if(count>800||count*pixels>220000000)throw large();
      i+=10+table(b[i+8]); // descriptor, optional palette, LZW code size
    }else throw bad();
    while(i<b.length&&b[i])i+=b[i]+1;
    i++;
  }
  if(!count)throw bad();
  return count;
}
const asData=(type,b)=>'data:image/'+type+';base64,'+b.toString('base64');
async function gifFrames(buf,exe){
  const count=countFrames(buf);
  if(count===1)return [asData('gif',buf)];
  if(!exe||!isAbsolute(exe))throw new PictureError('这台电脑暂时找不到 FFmpeg，动图可以先发截图。');
  const indices=[...new Set([0,Math.round((count-1)/3),Math.round((count-1)*2/3),count-1])];
  const select=indices.map(i=>'eq(n\\,'+i+')').join('+');
  const filter='select='+select+',scale=w=min(960\\,iw):h=min(960\\,ih):force_original_aspect_ratio=decrease';
  const out=await new Promise((resolve,reject)=>{
    const child=spawn(exe,['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','pipe',
      '-threads','1','-f','gif','-ignore_loop','1','-i','pipe:0','-vf',filter,'-fps_mode','vfr',
      '-frames:v',String(indices.length),'-threads','1','-q:v','3','-c:v','mjpeg','-f','image2pipe','pipe:1'],
      {stdio:['pipe','pipe','ignore'],windowsHide:true,timeout:10000,env:{SystemRoot:process.env.SystemRoot}});
    const chunks=[];let size=0;
    child.on('error',reject);
    child.stdin.on('error',()=>{});
    child.stdout.on('data',chunk=>{
      size+=chunk.length;
      if(size>8*MiB)child.kill();else chunks.push(chunk);
    });
    child.on('close',code=>code===0?resolve(Buffer.concat(chunks)):reject(bad()));
    child.stdin.end(buf);
  });
  const frames=[];let start=0;
  for(let i=1;i<out.length;i++)if(out[i-1]===255&&out[i]===217){
    frames.push(asData('jpeg',out.subarray(start,i+1)));start=i+1;
  }
  if(frames.length!==indices.length)throw bad();
  return frames;
}
export async function readPictures(items,{token,request=fetch,ffmpeg=process.env.ASTRA_FFMPEG}={}){
  if(items.length>4)throw large();
  let remaining=maxBatch;
  const content=[];
  try{
    for(const [i,item] of items.entries()){
      const limit=Math.min(maxFile,remaining);
      if(Number(item.size)>limit)throw large();
      const bytes=await downloadQQ(item,limit,token,request);
      remaining-=bytes.length;
      const type=imageType(bytes);
      const frames=type==='gif'?await gifFrames(bytes,ffmpeg):[asData(type,bytes)];
      const label='第 '+(i+1)+' 张'+(frames.length>1?'动图，以下 '+frames.length+' 帧按时间顺序排列。':'图。');
      content.push({type:'input_text',text:label},...frames.map(image_url=>({type:'input_image',image_url,detail:'auto'})));
    }
    return content;
  }catch(e){
    if(e instanceof PictureError)throw e;
    throw bad();
  }
}
