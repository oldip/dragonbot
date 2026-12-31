import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {primary} from './companion.mjs';

const require=createRequire(import.meta.url);

export function chineseFor({id,promptPreset}){
  const astra=id===primary;
  if(!astra&&promptPreset!=='whale')return;
  const lib=astra?'opencc-js/cn2t':'opencc-js/t2cn';
  const options=astra?{from:'cn',to:'hk'}:{from:'hk',to:'cn'};
  const convert=require(lib).Converter(options);
  // Keep Japanese speech, literal QQ commands and invitation URLs intact.
  const literal=/(https?:\/\/\S+|\/(?:B站|声线) [\p{L}\d]+(?: [开关])?|\/[\p{L}\d]+(?: (?:中文|日语|状态|开|关|手动|测试|确认))?)/gu;
  function text(value){
    return value.split(literal).map((s,i)=>i%2||/[ぁ-んァ-ヿ]/u.test(s)?s:convert(s)).join('');
  }
  return {options,text,browser:readFileSync(require.resolve(lib))};
}
