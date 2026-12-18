import type { ArenaBatch, ArenaConfig, ArenaGame } from './arena';

// This database is separate from the player's library. IndexedDB structured
// cloning preserves repetition hashes (bigint) and the judge's ban maps.
export type ArenaStatus = 'idle' | 'running' | 'paused' | 'stopped' | 'failed' | 'done';
type Metadata = {id:string;config:ArenaConfig;status:ArenaStatus;error:string};
let connection:Promise<IDBDatabase> | undefined;
function database() {
  return connection ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const request = indexedDB.open('xiangqi-arena',1);
    request.onupgradeneeded = ()=>request.result.createObjectStore('latest');
    request.onsuccess = ()=>resolve(request.result);
    request.onerror = ()=>reject(request.error);
  });
}

export async function readArena() {
  const db = await database();
  const data = await new Promise<[Metadata,...ArenaGame[]]>((resolve,reject)=>{
    const request = db.transaction('latest').objectStore('latest').getAll();
    request.onsuccess = ()=>resolve(request.result as [Metadata,...ArenaGame[]]);
    request.onerror = ()=>reject(request.error);
  });
  const [meta,...games] = data;
  if (!meta || !games.length) return;
  const batch:ArenaBatch = {config:meta.config,games};
  return {batch,error:meta.error,status:meta.status==='running'?'paused' as const:meta.status};
}

// Atomically save only the changing game(s), including the previous result
// at a round boundary. An older tab must not overwrite a newer batch.
export async function saveArena(batch:ArenaBatch,status:ArenaStatus,error:string,previous?:ArenaBatch) {
  const db = await database();
  const {games,config} = batch;
  const id = games[0].review.id;
  return new Promise<void>((resolve,reject)=>{
    const tx = db.transaction('latest','readwrite');
    const store = tx.objectStore('latest');
    const check = store.get(0);
    check.onsuccess = ()=>{
      if (previous?.games[0].review.id!==id) store.clear();
      else if (check.result?.id!==id) { tx.abort(); return; }
      store.put({id,config,status,error} satisfies Metadata,0);
      games.forEach((game,i)=>{
        if (game!==previous?.games[i]) store.put(game,game.number);
      });
    };
    tx.onabort = ()=>reject(tx.error ?? Error('另一个页面已经开始新测试'));
    tx.oncomplete = ()=>resolve();
  });
}
