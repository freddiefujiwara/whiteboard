// Posting validates through the Board JSON common library, the same check
// the viewer and PPT export use, so nothing can be posted that the viewer
// would refuse to draw. Both supported schemas keep their canonical history shape.
import {validateBoard} from 'board-json';
import {canonicalBoard} from './board.mjs';

const MESSAGES=[
 [/Invalid Board JSON|schema/,'Board JSON v1 または v2 を指定してください'],
 [/orientation/,'向きの指定が不正です'],
 [/object id or type|Duplicate|Invalid board object$/,'不正なオブジェクト'],
 [/embedded image/,'不正な画像'],
];

export function validatePost(raw){
 if(typeof raw!=='string'||raw.length>200000)throw Error('JSONが大きすぎます');
 const s=JSON.parse(raw);
 if(s?.schema!==1&&s?.schema!==2)throw Error('Board JSON v1 または v2 を指定してください');
 let board;
 try{board=validateBoard(s);}
 catch(e){throw Error(MESSAGES.find(([re])=>re.test(e.message))?.[1]??'不正な位置・サイズ・色・テキスト');}
 // Canonicalization preserves the historical v1 byte order and all v2 fields.
 const canonical=canonicalBoard(board);
 // Sparse keyframes expand when canonicalized. Never submit a v2 payload
 // that exceeds the existing input budget after this expansion.
 if(canonical.schema===2&&JSON.stringify(canonical).length>200000)throw Error('JSONが大きすぎます（正規化後）');
 return canonical;
}


// A confirmed journal board is not raw editor input. A compatible direct
// API producer may have submitted larger canonical v2 JSON than the editor
// input budget. Validate it through the common bounded schema and let the
// viewer verify the canonical digest, rather than lose the saved board.
export function validateStoredBoard(board){
 return board?.schema===2?validateBoard(board):validatePost(JSON.stringify(board));
}

export function jsonForEditor(board){
 const pretty=JSON.stringify(board,null,2);
 return board.schema===2&&pretty.length>200000?JSON.stringify(board):pretty;
}
