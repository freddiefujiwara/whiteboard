import {hashBoard} from './history.mjs';
export {showHistoryArrows,hasLocalGutters,createViewerAddress} from '../../viewer-history.mjs';
export const sameBoard=(a,b)=>a&&b&&hashBoard(a)===hashBoard(b);
// A displayed figure is a history view whenever it is not the live board
// (including while no live board is known yet).
export const detachedFrom=(board,liveBoard)=>!sameBoard(board,liveBoard);

// Banner texts. The viewer decides them only from its state, in one place.
export const STATUS={
 history:'履歴表示中',live:'接続中',loading:'取得中',waiting:'接続待ち',
 fallback:'GAS予備表示中',reconnecting:'再接続中',
 snapshotLoading:'履歴取得中',snapshot:'個別の図',unavailable:'図を取得できません',
};
export const viewStatus=historyMode=>historyMode?STATUS.history:STATUS.live;
export const connectionStatus=(historyMode,rev)=>historyMode?STATUS.history:rev?STATUS.live:STATUS.loading;

export function historyTimeline(stored,liveBoard,currentBoard,rev,currentArchiveId,liveId){
 // The edited archive replaces the live slot for the same stable ID. The
 // raw live revision remains the server baseline, not a second figure.
 const liveEntry=liveBoard?(stored.find(entry=>entry.contentId&&entry.remoteId===liveId)??{board:liveBoard}):null;
 const rest=stored.filter(entry=>entry!==liveEntry&&(entry.contentId||!sameBoard(entry.board,liveBoard)));
 // Inserts newer than the live revision go in front of it. The viewer walks
 // them from oldest to newest using the next arrow, without changing live.
 const future=liveBoard?rest.filter(entry=>entry.inserted&&Number(entry.rev)>Number(rev)).sort((a,b)=>Number(b.rev)-Number(a.rev)):[];
 const older=rest.filter(entry=>!future.includes(entry));
 const entries=liveBoard?[...future,liveEntry,...older]:stored;
 return {entries,liveEntry,index:entries.findIndex(entry=>currentArchiveId?entry.remoteId===currentArchiveId:(entry===liveEntry&&sameBoard(currentBoard,liveBoard))||(!entry.contentId&&sameBoard(entry.board,currentBoard)))};
}

// Live is already known by the realtime server; other entries must have a
// verified shared archive ID rather than just a locally computed content ID.
export function sharedHistoryChoices(entries,liveEntry,liveId,retainedIds){
 const seen=new Set(),choices=[];
 for(const entry of entries){
  const id=entry===liveEntry&&liveId?liveId:retainedIds?.has(entry.remoteId)?entry.remoteId:null;
  if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)||seen.has(id)||!entry.board)continue;
  seen.add(id);choices.push({id,contentId:entry.contentId??id,board:entry.board});
  if(choices.length===20)break;
 }
 return choices;
}
