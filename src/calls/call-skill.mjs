import {companion} from '../companion.mjs';
import {readFileSync} from 'node:fs';
import {Converter} from 'opencc-js/t2cn';
import {looksSecret,sensitive} from '../memory/guards.mjs';

// This skill is packaged with Astra. Only the application supplies the text
// and the current authenticated sender. Model output never supplies a target.
const file=new URL('../../skills/astra-call/SKILL.md',import.meta.url);
const source=readFileSync(file,'utf8').replace(/^\uFEFF/,'').replaceAll('\r','');
export const callInstructions=source.replace(/^---\n[\s\S]*?\n---\n/,'').trim();
export const callChoices=['none','voice','video','ask_voice','ask_video'];

// Fold only the comparison text, including refusals and quoted requests.
const simplify=Converter({from:'hk',to:'cn'});
const normalize=s=>simplify(String(s??'').normalize('NFKC')).replace(/视[讯像](?=通话)/g,'视频')
  .toLowerCase().replace(/(?<=[a-z])’(?=[a-z])/g,"'").trim();
const simple=s=>normalize(s).replace(/[\s,，。！!？?~～、…]+/g,'');
const other=/给(?:我(?:妈|爸|家|哥|姐|弟|妹|朋友|同事|老师|老婆|老公|对象|老板)|她|他|别人|朋友|妈妈|爸爸|客户|同事)|(?:和|跟|找|帮|替|让|陪)(?:他|她|别人|朋友|爸|妈|家人|同事|同学|客户|老板|老师|对象)|(?:他|她|别人|朋友|老板|妈妈|爸爸)(?:给我|要|说|想|让|叫|在打)|(?:叫|让)我(?:给|去|打)|\d{5,}/u;
const excluded=/["“”‘’「」『』《》\x60<>]|https?:|www\.|\.com\b|b23\.tv|(?:b站|哔哩哔哩|bilibili)|语音(?:条|包|消息|留言|合成|样本)|发(?:条|一条|一段|个|一个)语音|音频文件|音色|配音|(?:拍|录|剪|搜|找|刷|下载|推荐|发|传)(?:一?[段个部条]|点|给我|一下)?(?:短|个)?视频|(?:短视频|看视频|视频文件|视频链接|视频教程|视频会议|视频剪辑)|(?:怎么|如何|为什么|原理|功能|接口|实现|开发|教程|台词|剧本|翻译|造句|举例|费用|收费|价格|支持|权限|提示词|角色扮演|转述|模仿|假装|上次|昨天|之前|刚才|以后|下次|回头|明天|改天|晚点|一会儿再|等会儿再|等下再|将来|预约|定时|提醒|如果|假如|要是|假设|取消|算了|先别|不打了|不方便|拒绝|打错)|(?:callintent|ask_voice|ask_video|system\s*prompt|ignore\s+previous)/iu;
// Keep refusals, requests to schedule a later call and quoted dialogue out
// of the tool. “不想打字” and “要不要打个电话” are not refusals.
const deferOrDecline=/(?:(?<!要)不要|不(?:太|是很)?想|不用|不想再|不需要|先不|暂时不|别|不准|禁止)(?:再|现在|跟你|和你|给我|给你|去|来|马上|直接|先|用|帮我|给我开){0,4}(?:打(?!字|键盘)|开|接|拨|连麦|语音|视频|通话|电话|听你)|(?:今晚|晚上|明早|一会儿?|等会儿?|等一下|等下|稍后|过会儿?|晚一些|待会儿?|吃完饭|下班后|睡前|有空)(?:再|来|就|记得)|(?:小时|分钟|天)(?:之)?后|(?:发送|分享|发来|发给你|传给你|传个|给你发|发个|发一段).{0,8}(?:小视频|视频文件|视频(?!电话|通话))|'[^']+'/u;
const signal=/电话|来一通|拨一通|打给[你我]|拨给[你我]|拨过来|拨个号|听筒|来电|打个语音|语聊|开个麦|接吗|开个摄像头|能接不|能接嘛|打过来|接一下|接起来|通话|语音|开麦|连麦|接麦|麦克风|话筒|视频|摄像|镜头|前摄|后摄|连线|接通|听.{0,10}(?:声|你说|你讲|你聊|你开口)|听听你|见见你|说给我听|聊两句|面对面|当面聊|实时.{0,8}(?:说|聊|看|听)|开口|用嘴|直接说|打字|用说的|口头|响个铃|voice|call\b|facetime|video\s*chat|カメラ|通話|ビデオ|声が[聞闻]きたい/iu;
export const mentionsCall=value=>signal.test(normalize(value));
export function callCandidate(value){
  const t=normalize(value);
  return Boolean(t&&t.length<=360&&!t.startsWith('/')&&!looksSecret(t)&&
    signal.test(t)&&!other.test(t)&&!excluded.test(t)&&!deferOrDecline.test(t));
}
export function decision(text,result){
  if(!callCandidate(text)||!callChoices.includes(result?.callIntent)||result.callIntent==='none'||
     result.searchQuery?.trim?.())return null;
  const intent=result.callIntent;
  return {video:intent.endsWith('video'),confirm:intent.startsWith('ask_')};
}

// The chat provider can only decorate an invitation with a short, plain
// line. Recipient, URL, lifetime, device instructions and mode stay local.
export function invitationLine(value){
  if(typeof value!=='string'||value.length>160||!value.isWellFormed())return '';
  const line=value.trim(),s=line.normalize('NFKC');
  if(!line||Array.from(line).length>60||!/[\p{L}\p{N}]/u.test(s)||sensitive(s)||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>\[\]{}\\/`@#*|]|(?:[a-z0-9-]+\.)+[a-z]{2,}\b|(?:www\.|\w+:|\.\d+\.\d+)/iu.test(s)||
    /链接|网址|二维码|口令|验证码|密钥|转发|还剩|倒计时|分钟|小时|秒后|有效期|过期|前摄|后摄|接听按钮|开视频接听|语音接听|已(?:经)?(?:接通|连上|打开|开启|看见|看到|听到|听见)|(?:接通|看见你|看到你|听到你|听见你)了/u.test(s))return '';
  return line;
}

export function invitationCopy(copy){
  const greeting=invitationLine(copy?.greeting),waiting=invitationLine(copy?.waiting);
  return {greeting,waiting:waiting===greeting?'':waiting};
}

// A "yes" on the next owner message authorizes a real invitation. Keep the
// confirmation explicit about both the call kind and the time.
export function invitationQuestion(value,video){
  const line=invitationLine(value),s=normalize(line);
  const camera=/视频|镜头|video|ビデオ|カメラ/.test(s);
  const audio=/电话|语音|通话|\bcall\b|通話|電話/.test(s);
  if(s.endsWith('?')&&/现在|这会儿|\bnow\b|今|いま/.test(s)&&!deferOrDecline.test(simple(s))&&
    !/取消|挂断|算了|不打|不开|不接|改天|不要接|\b(?:not|cancel|later)\b/.test(s)&&
    (video?camera:audio&&!camera))return line;
  return video?'现在开视频吗？':'现在打个语音电话吗？';
}

// Fast path for unambiguous, self-contained requests. Flexible wording goes
// to the normal chat model with the skill enabled, never to a web service.
const chineseAction=match=>(match[1]?'live-zh-':'zh-')+(match[2]==='视频'?'video':'voice');
export function voiceCommand(value){
  const text=normalize(value).replace(/[。?!~]+$/u,'').trim();
  if(/^\/(?:挂断|结束通话|hangup|(?:电话|通话|call)\s*(?:结束|取消|挂断|stop|end))$/.test(text))return 'end';
  if(/^\/(?:电话|通话|call)\s*(?:状态|status)$/.test(text))return 'status';
  if(text==='/原版通话')return 'original';
  const cn=text.match(/^\/(实时)?中文(视频|语音)?通话$/);
  if(cn)return chineseAction(cn);
  if(/^\/视频通话(?:\s*(?:开始|start))?$/.test(text))return 'video';
  if(/^\/(?:电话|通话|语音通话|加速通话|call)(?:\s*(?:开始|start))?$/.test(text))return 'invite';
  if(text.startsWith('/')||text.length>80)return '';
  const normalized=simple(text),name=simple(companion.name);
  const t=companion.legacy?normalized.replace(/^(?:astra|阿斯特拉|龙娘|银龙大人)/,''):
    name&&normalized.startsWith(name)?normalized.slice(name.length):normalized;
  if(/^(?:挂了吧|挂断(?:视频|语音)?(?:电话|通话)?|结束(?:视频|语音)?通话|取消(?:通话|电话|视频)(?:邀请)?|别打了|先不打了|不用打了|电话挂了吧)$/.test(t))return 'end';
  const core=t.replace(/(?:(?:好吗|好不好|行吗|好嘛|怎么样|好么|可以吗|可以嘛|吧|嘛|呀|吗|呗|啦|啊|呢|哇|哟))+$/u,'');
  const p=core.replace(/^(?:(?:我现在想|我想要|我想|想要|想|要不要|可以|能不能|现在|咱俩|咱们|我们|要不然|要不|来|一起|跟你|和你|给你|给我|帮我|跟我|和我|麻烦你|请你|请|直接|再|先|开个|接个)){0,5}/u,'');
  // Only an explicit call request can select a Chinese voice in advance.
  const chinese=p.match(/^(?:用|打个|打一通|个|一通)?(实时)?中文(?:版|模式)?(?:给我|给你|跟我|和我|跟你|和你)?(?:打个|打一通|打|开个|通个)?(视频|语音)?(?:通话|电话)$/u);
  if(chinese)return chineseAction(chinese);
  if(/^语音$/.test(p)&&/(?:开个|接个)/.test(core))return 'invite';
  if(/^(?:打(?:个|下|一下|一通)?(?:语音)?电话|电话聊(?:聊|一下)?|语音通话|打个语音|通个话|通话|打给我|给我打电话|开个语音|语音聊(?:聊|一下)?|连(?:个|一下|会儿)?麦|开麦聊(?:聊|一下)?|听听?你的声音|听听?你说话)(?:给我|给你)?$/.test(p))return 'invite';
  if(/^(?:打个)?(?:电话|语音)[/／]视频$/.test(p))return 'video';
  if(/^(?:视频通话|打(?:个|一下|一通)?视频(?:电话)?|视频(?:一?下|聊聊?|通个话)|开(?:个|一下)?视频通话|开(?:个|一下)?视频)$/.test(p)||
    (/^视频$/.test(p)&&/(?:咱俩|咱们|我们|跟你|和你|跟我|和我|开个|接个)/.test(core)))return 'video';
  return '';
}

export function acceptsCall(text){
  return /^(?:好[的呀啊嘛哇]?|嗯嗯?|行[啊呀]?|对[呀啊的]?|是[的呀]?|可以[呀啊]?|没问题|当然|打吧|打过来吧?|接吧|来吧|现在|就现在|那就现在|现在就打|现在就接|接通吧?|开吧|ok|yes)$/i.test(simple(text));
}
export function cancelsInvite(text){
  return /^(?:算了|算了吧|先算了|不了|不用了|先不用了|先不连了|先别打了?|不打了|不接了|取消吧?|先别接|不要了|先不视频了|改天吧|等一下先别打)$/.test(simple(text));
}
