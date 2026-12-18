import { strToU8, zipSync } from 'fflate';
import { arenaRecord, type ArenaBatch, type ArenaGame } from './arena';
import { downloadBlob } from './recordFile.web';
import { maxArenaBytes } from './arenaShare';

function exportFile(blob:Blob, filename:string) {
  const bridge=(window as Window & {ReactNativeWebView?:{postMessage:(data:string)=>void}}).ReactNativeWebView;
  if (!bridge || new URLSearchParams(location.search).get('client')!=='app') {
    downloadBlob(blob,filename);
    return;
  }
  if (blob.size > maxArenaBytes) {
    window.alert('文件超过 16 MB，请在电脑上登录同一账号导出。');
    return;
  }
  const reader=new FileReader();
  reader.onload=()=>bridge.postMessage(JSON.stringify({type:'arena-export',filename,base64:String(reader.result).split(',')[1]}));
  reader.onerror=()=>window.alert('文件读取失败，请重新导出。');
  reader.readAsDataURL(blob);
}

export function exportArenaText(text:string,filename:string,type:string) {
  exportFile(new Blob([text],{type:type+';charset=utf-8'}),filename);
}

function fileName(game:ArenaGame, ext:string) {
  return `game-${String(game.number).padStart(3,'0')}-${game.red}-vs-${game.black}.${ext}`;
}
export function downloadGame(game:ArenaGame, ext:'pgn'|'json') {
  return exportArenaText(arenaRecord(game,ext),fileName(game,ext),ext==='pgn' ? 'application/x-chess-pgn' : 'application/json');
}
export function downloadBatch(batch:ArenaBatch,suffix='') {
  const files:Record<string,Uint8Array> = {};
  for (const game of batch.games) {
    if (!game.searches.length) continue;
    for (const ext of ['pgn','json'] as const) files[fileName(game,ext)] = strToU8(arenaRecord(game,ext));
  }
  const bytes = zipSync(files,{level:1});
  exportFile(new Blob([new Uint8Array(bytes)],{type:'application/zip'}),`xiangqi-games${suffix?'-'+suffix:''}.zip`);
}
