// Posting validates through the Board JSON common library, the same check
// the viewer and PPT export use, so nothing can be posted that the viewer
// would refuse to draw. Whiteboard posting stays on schema 1 for now: the
// history ID, the journal and the server accept v1 boards only, and
// enabling schema 2 there is a separate, approved step.
import {validateBoard} from './vendor/board-json/index.mjs';
import {canonicalBoard} from './board.mjs';

const MESSAGES=[
 [/Invalid Board JSON|schema/,'Board JSON v1 を指定してください'],
 [/orientation/,'向きの指定が不正です'],
 [/object id or type|Duplicate|Invalid board object$/,'不正なオブジェクト'],
 [/embedded image/,'不正な画像'],
];

export function validatePost(raw){
 if(typeof raw!=='string'||raw.length>200000)throw Error('JSONが大きすぎます');
 const s=JSON.parse(raw);
 if(s?.schema!==1)throw Error('Board JSON v1 を指定してください');
 let board;
 try{board=validateBoard(s);}
 catch(e){throw Error(MESSAGES.find(([re])=>re.test(e.message))?.[1]??'不正な位置・サイズ・色・テキスト');}
 // The common canonical form is the Whiteboard v1 form; rebuilding it here
 // keeps the history ID derived from one place (board.mjs).
 return canonicalBoard(board);
}
