import {boardDimensions} from './board-size.mjs';
import {canonicalBoard,canonicalObject} from './board.mjs';
export function validatePost(raw){
 if(typeof raw!=='string'||raw.length>200000)throw Error('JSONが大きすぎます');
 const s=JSON.parse(raw);
 if(!s||s.demo!==true||s.schema!==1||!Array.isArray(s.objects)||s.objects.length>50)throw Error('Board JSON v1 を指定してください');
 boardDimensions(s);
 const seen=new Set();
 const objects=s.objects.map(o=>{
  if(!o||typeof o.id!=='string'||!/^[\w-]{1,40}$/.test(o.id)||seen.has(o.id)||!['rect','text','line','image'].includes(o.type))throw Error('不正なオブジェクト');
  seen.add(o.id);
  const {id,type,x,y,w,h,color='#214267',text='',src}=o;
  if([x,y,w,h].some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1800)||w<=0||h<=0||!/^#[0-9a-f]{6}$/i.test(color)||typeof text!=='string'||text.length>200)throw Error('不正な位置・サイズ・色・テキスト');
  if(type==='image'&&(typeof src!=='string'||src.length>120000||!/^data:image\/(png|jpeg|webp);base64,[0-9A-Za-z+/]+=*$/.test(src)))throw Error('不正な画像');
  return canonicalObject(o);
 });
 return canonicalBoard(s,objects);
}
