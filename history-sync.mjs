import {canonicalBoard} from './board.mjs';
export const isHistoryId=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
// Match the server's validated shape, including its default values/order.
export function historyBoardJson(board){
 return JSON.stringify(canonicalBoard(board));
}
export async function historyId(board,crypto=globalThis.crypto){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(historyBoardJson(board)));
 return [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
export function boardRoute(location){
 const base=location.pathname.startsWith('/whiteboard/staging/')?'/whiteboard/staging/':'/whiteboard/';
 const pathId=location.pathname.slice(base.length);
 const candidate=new URLSearchParams(location.search).get('id')||pathId;
 return {base,id:isHistoryId(candidate)?candidate:null};
}
export function individualBoardUrl(location,id){
 if(!isHistoryId(id))throw Error('invalid history ID');
 return new URL(boardRoute(location).base+id,location.href).href;
}
