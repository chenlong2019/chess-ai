import type { PieceColor } from '../types';
import { createLibrary, lookupEndgame, type EndgameLookup, type EndgameLibrary, type Pack } from './library';
import { createTablebase, supportsTablebase, tableIndex, type StudyTablePack, type TablePack } from './tablebase';
import { createTableQueries } from './tableQueries';

// Metro generates this small map before dev/export. Immutable URLs also keep
// tabs opened before a deployment on their original data revision.
const catalog: {sha256:string; name:string; positions:string; maxPieces:number; tables:Record<number,string>} =
  require('../../../public/endgames-data/catalog.json');
export const pack:Pack = {version:1, name:catalog.name, sha256:catalog.sha256, studies:[]};
let library:EndgameLibrary | undefined;
let loading:Promise<void> | undefined;

const retryDownloads = new Set<string>();
async function download<T>(name:string, digest:string):Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(),12000);
  try {
    const response = await fetch(`/endgames-data/${name}-${digest}.json`,{
      signal:controller.signal, cache:retryDownloads.has(digest)?'reload':'default',
    });
    if (!response.ok) throw Error('残局数据不可用');
    const bytes = await response.arrayBuffer();
    // Web Crypto is unavailable on plain HTTP LAN previews.
    if (globalThis.crypto?.subtle) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      if (Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('')!==digest) throw Error('残局数据校验失败');
    }
    const data:T = JSON.parse(new TextDecoder().decode(bytes));
    retryDownloads.delete(digest);
    return data;
  } catch (error) {
    retryDownloads.add(digest);
    throw error;
  } finally { clearTimeout(timeout); }
}

export function prepareLibrary() {
  return loading ??= download<Pack>('positions',catalog.positions).then(data=>{
    if (data.sha256!==pack.sha256 || !data.studies?.length) throw Error('残局库版本不匹配');
    library = createLibrary(data);
    Object.assign(pack,data);
  }).catch(error=>{ loading=undefined; throw error; });
}

export function endgames() {
  if (!library) throw Error('请先加载在线残局库');
  return library;
}

const dense:TablePack = {version:2,blockSize:16384,tables:{}};
const guards:TablePack = {...dense,tables:{}};
const sparse:StudyTablePack = {version:2,tables:{}};
const tables = createTablebase(dense,sparse,()=>guards);
const { gameTablebase, localTablebase, practiceSafety } = createTableQueries(()=>tables);
export { localTablebase, practiceSafety };

type Shard = {source:'data'|'horse-guards'; table:TablePack['tables'][number]}
  | {source:'studies'; table:StudyTablePack['tables'][number]};
const requests = new Map<number,Promise<void>>();
function ensureTable(id:number) {
  const existing = requests.get(id);
  if (existing) return existing;
  const request = download<Shard>(String(id),catalog.tables[id]).then(shard=>{
    if (!shard.table?.blocks?.length) throw Error('残局表缺失');
    if (shard.source==='studies') sparse.tables[id]=shard.table;
    else if (shard.source==='data') dense.tables[id]=shard.table;
    else if (shard.source==='horse-guards') guards.tables[id]=shard.table;
    else throw Error('不支持的残局表');
  }).catch(error=>{ requests.delete(id); throw error; });
  requests.set(id,request);
  return request;
}

// A probe can follow captures into smaller tables. Enumerate each subset of
// the at most six non-king pieces, using the reader's own canonical IDs.
export async function prepareTables(board:number[][],turn:PieceColor) {
  if (!supportsTablebase(board,turn)) return;
  const ids = new Set<number>();
  const subset = board.map(row=>row.slice());
  function visit(start:number) {
    const index = tableIndex(subset,turn);
    if (index && catalog.tables[index.id]) ids.add(index.id);
    for (let i=start; i<90; i++) {
      const row=subset[Math.floor(i/9)], col=i%9, piece=row[col];
      if (!piece || piece===5 || piece===12) continue;
      row[col]=0;
      visit(i+1);
      row[col]=piece;
    }
  }
  visit(0);
  await Promise.all(Array.from(ids,ensureTable));
}

export async function localEndgame(...args:Parameters<EndgameLookup>) {
  const [board,turn,,banned] = args;
  if (banned.length || board.flat().filter(Boolean).length>Math.max(8,catalog.maxPieces)) return;
  // An unavailable shard must never stop the normal engine or stall a turn.
  // Keep in-flight downloads for the next move or a simultaneous preview.
  let timer:ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled([prepareLibrary(),prepareTables(board,turn)]),
      new Promise<void>(resolve=>{ timer=setTimeout(resolve,1200); }),
    ]);
  } finally { clearTimeout(timer); }
  return gameTablebase(...args) ?? (library && lookupEndgame(library,...args));
}
