import { inflateSync } from 'fflate';
import { canMove } from '../engine/ChessPieceRule.js';
import { isAttackingPiece } from '../engine/draw.js';
import { bothStoppedPressure, moveKey, NON_CAPTURE_LIMIT, repetitionBans } from '../engine/repetition.js';
import type { PieceColor } from '../types';
import type { Advice, History, Outcome } from './library';

// XQT2 uses the same material, canonical coordinates and one-byte values as
// modules/xiangqi-engine/src/tablebase.cpp. A slot is never addressed by hash.
type Pages = {slots:number; checksum:number; blocks:[number,string,18?][]};
type Table = Pages & {bounds?:Pages};
export type TablePack = {version:number; blockSize:number; tables:Record<number,Table>};
type SparseTable = {slots:number; checksum:number; rankChecksum?:number; blocks:[number,number,number,string][]};
export type StudyTablePack = {version:number; tables:Record<number,SparseTable>};
export interface TableResult {
  outcome: Outcome;
  /** Plies to the next capture or terminal, not necessarily plies to mate. */
  distance: number | null;
}
export type TableAdvice = Advice & TableResult;
const blockSize=16384;
const draw=122, ruleWin=170, ruleLoss=210, end=250;
const moverSafe=252, otherSafe=253;

// The two one-sided regions survive a quiet prefix if that player has
// already broken pressure since any doubled diagram. A clean exercise and
// its first child cannot have a doubled diagram. They may still lack a win.
export function hasSafety(value:number, mover:boolean) {
  if (value<draw) return false;
  return mover ? value<ruleLoss || value===moverSafe :
    value<ruleWin || (value>=ruleLoss && value<end) || value===otherSafe;
}
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const decode=new Int16Array(128).fill(-1);
for (let i=0;i<alphabet.length;i++) decode[alphabet.charCodeAt(i)]=i;
function base64(text:string) {
  if (!text || text.length%4 || text.length>2*blockSize) throw Error('无效的压缩块');
  const n=text.length-(text.endsWith('==')?2:text.endsWith('=')?1:0);
  const bytes=new Uint8Array(Math.floor(n*6/8));
  let value=0, bits=0, j=0;
  for (let i=0;i<n;i++) {
    const b=decode[text.charCodeAt(i)];
    if (!(b>=0)) throw Error('无效的分块编码');
    value=(value<<6)|b;
    bits+=6;
    if (bits>=8) {bits-=8;bytes[j++]=value>>bits;}
  }
  return bytes;
}
function unpackData(encoded:string,size:number,checksum:number,seed:number,stride?:number) {
  if (!Number.isInteger(size) || size<=0 || size>blockSize) throw Error('无效的分块长度');
  const raw=inflateSync(base64(encoded),{out:new Uint8Array(size+1)});
  if (raw.length!==size) throw Error('解压后的分块长度不符');
  let data=raw;
  if (stride!==undefined) {
    if (stride!==18) throw Error('无效的残局表排列方式');
    data=new Uint8Array(size);
    let k=0;
    for (let i=0;i<stride;i++) for (let j=i;j<size;j+=stride) data[j]=raw[k++];
  }
  let hash=seed;
  for (let i=0;i<data.length;i++) hash=Math.imul(hash^data[i],16777619);
  if (data.length!==size || (hash>>>0)!==checksum) throw Error('残局表校验失败');
  return data;
}
function unpack(table:Pages,id:number,index:number,parent=0) {
  const [checksum,encoded,stride]=table.blocks[index];
  return unpackData(encoded,Math.min(blockSize,table.slots-index*blockSize),checksum,
    2166136261^id^(index<<16)^table.checksum^parent,stride);
}
// Each sparse record is a 32-bit offset, the XQT2 slot, and (when present)
// its XQR1 bound. Missing offsets never imply a quiet, safe continuation.
function offsetAt(data:Uint8Array,i:number) {
  return data[i]|data[i+1]<<8|data[i+2]<<16|data[i+3]<<24;
}
function unpackStudy(table:SparseTable,id:number,index:number) {
  const [last,count,checksum,text]=table.blocks[index];
  const stride=table.rankChecksum===undefined?5:6;
  const data=unpackData(text,count*stride,checksum,2166136261^id^(index<<16)^table.checksum^last^(table.rankChecksum??0));
  let before=index?table.blocks[index-1][0]:-1;
  for (let i=0;i<count;i++) {
    const offset=offsetAt(data,i*stride);
    if (offset<=before || offset>=table.slots || !data[i*stride+4]) throw Error('残局表补充索引无效');
    before=offset;
  }
  if (before!==last) throw Error('残局表补充分块范围不符');
  return data;
}

const vertical=(s:number)=>s+81-18*Math.floor(s/9);
const horizontal=(s:number)=>s+8-2*(s%9);
const domains=Array.from({length:8},(_,kind)=>{
  const ordinal=new Int16Array(90).fill(-1);
  let size=0;
  for (let s=0;s<90;s++) {
    const x=s%9, y=Math.floor(s/9);
    if (kind===3 && !(((y===5 || y===9) && (x===2 || x===6)) || (y===7 && x%4===0))) continue;
    if (kind===4 && !(((y===7 || y===9) && (x===3 || x===5)) || (y===8 && x===4))) continue;
    if (kind===7 && (y>6 || (y>=5 && x%2))) continue;
    ordinal[s]=size++;
  }
  return {size,ordinal};
});

const pairsOf=(n:number)=>n*(n-1)/2;

/** The side with two or more extras is always placed at the bottom. In a
 * one-on-one ending the lower piece code comes first. Black's domain is the
 * vertical reflection of Red's. A horizontal mirror is chosen by the kings. */
export function tableIndex(board:number[][],turn:PieceColor) {
  if (board.length!==10 || (turn!=='red' && turn!=='black')) return;
  const kings=[-1,-1];
  const groups:number[][]=[[],[]];
  let count=0;
  for (let y=0;y<10;y++) {
    const row=board[y];
    if (row.length!==9) return;
    for (let x=0;x<9;x++) {
      const p=row[x];
      if (p===0) continue;
      if (++count>8 || !Number.isInteger(p) || p<1 || p>14) return;
      const side=Number(p>7),kind=p-side*7;
      const square=side ? (9-y)*9+x : y*9+x;
      if (kind===5) {
        if (kings[side]>=0 || square<63 || x<3 || x>5) return;
        kings[side]=square;
      } else groups[side].push(kind*90+square);
    }
  }
  if (kings[0]<0 || kings[1]<0) return;
  const [a,b]=groups;
  const swap=Number(b.length>a.length || (b.length===1 && a.length===1 && Math.floor(b[0]/90)<Math.floor(a[0]/90)));
  const extended=count>5;
  // The low digit has room for just one enemy piece. Reject larger armies
  // before forming the material ID, even if the concatenated digits match.
  if (groups[1-swap].length>1) return;
  const rx=kings[swap]%9, bx=kings[1-swap]%9;
  const mirror=rx>4 || (rx===4 && bx>4);
  const pair=mirror ? (5-rx)*3+5-bx : (rx-3)*3+bx-3;
  let offset=((Math.floor(kings[swap]/9)-7)*3+9-Math.floor(kings[1-swap]/9))*5+pair;
  let id=0, slots=90;
  for (let side=0;side<2;side++) {
    const group=groups[side^swap];
    if (mirror) for (let j=0;j<group.length;j++) group[j]=horizontal(group[j]);
    if (group.length>1) group.sort((a,b)=>a-b);
    for (let j=0;j<group.length;j++) {
      const entry=group[j],kind=Math.floor(entry/90);
      if (j>=2 && kind!==7 && Math.floor(group[j-2]/90)===kind) return;
      // Beyond five men only H + home defenders vs 0/1 A and the leaves
      // after H is captured are defined. No piece is dropped from the board.
      if (extended && (side ? kind!==4 : kind!==3 && kind!==4 && !(kind===2 && j===0))) return;
      const {size,ordinal}=domains[kind];
      const pos=ordinal[entry%90];
      if (pos<0) return;
      id=id*16+kind;
      if (extended && j+1<group.length && Math.floor(group[j+1]/90)===kind) {
        // Doubled guards use unordered pairs. Legacy tables retain their
        // original rectangular offsets, including unused permutations.
        const high=ordinal[group[++j]%90];
        if (high<=pos || kind===2) return;
        id=id*16+kind;
        offset=offset*pairsOf(size)+pairsOf(high)+pos;
        slots*=pairsOf(size);
      } else {
        offset=offset*size+pos;
        slots*=size;
      }
    }
    if (side && !group.length) id*=16;
  }
  return {id,offset:offset*2+(Number(turn==='black')^swap),slots,mirror,swap,extended};
}

// Avoid loading any pack for the opening, or for unrelated 6..8-man positions.
export function supportsTablebase(board:number[][],turn:PieceColor) {
  let pieces=0;
  for (const row of board) for (const p of row) if (p && ++pieces>8) return false;
  return pieces<=5 || !!tableIndex(board,turn);
}

type Index = NonNullable<ReturnType<typeof tableIndex>>;
export function orderedTableMoves(board:number[][],turn:PieceColor,index:Index) {
  const square=(s:number)=>{
    if (index.swap) s=vertical(s);
    return index.mirror ? horizontal(s) : s;
  };
  const rules=board.slice().reverse();
  const moves=[];
  for (let from=0;from<90;from++) {
    const x=from%9, y=Math.floor(from/9);
    if (!board[y][x] || (board[y][x]<8)!==(turn==='red')) continue;
    for (let to=0;to<90;to++) {
      const u=to%9, v=Math.floor(to/9);
      if (board[v][u]===5 || board[v][u]===12 || !canMove(rules,9-y,x,9-v,u)) continue;
      moves.push({x,y,u,v,order:square(from)*90+square(to)});
    }
  }
  return moves.sort((a,b)=>a.order-b.order);
}
function outcome(value:number): Outcome {
  if (value<draw) return value>61?1:-1;
  return value<ruleWin?0:value<ruleLoss?1:-1;
}
function distance(value:number) {
  return value>=draw ? null : value>61 ? value-61 : value-1;
}

// A truncated or unrelated suffix must not look like a fresh clock. Check the
// actual grids, including the final capture that reset the reversible line.
export function matchesTableStep(step:History[number],after:number[][],turn:PieceColor) {
  const {before,move:{from:{col:x,row:y},to:{col:u,row:v}}}=step;
  const piece=before[y]?.[x];
  if (step.turn!==(turn==='red'?'black':'red') || !piece || (piece<8)!==(step.turn==='red') ||
      after[y]?.[x]!==0 || after[v]?.[u]!==piece || !canMove(before.slice().reverse(),9-y,x,9-v,u)) return false;
  for (let r=0;r<10;r++) for (let c=0;c<9;c++) {
    if (before[r][c]!==after[r][c] && !(r===y && c===x) && !(r===v && c===u)) return false;
  }
  return true;
}

// When a diagram has already appeared twice the next visit can decide the
// game. On a draw line both sides must have broken pressure since the newest
// such pair began. A conversion strategy strictly decreases its distance, so
// it cannot run into a doubled diagram of equal or higher distance.
function quietPlies(board:number[][],turn:PieceColor,history:History,dt:number|null,read:(index:Index)=>number,ruled:boolean) {
  if (!history.length) return 0;
  const key=(board:number[][],side:PieceColor)=>side+board.map(row=>String.fromCharCode(...row)).join('');
  const current=key(board,turn);
  const mover=turn;
  const seen=new Set([current]);
  let quiet=0, latest=-1, returned=false;
  for (let i=history.length-1;i>=0;i--) {
    const step=history[i];
    if (!matchesTableStep(step,history[i+1]?.before??board,turn)) return NON_CAPTURE_LIMIT;
    if (step.before[step.move.to.row][step.move.to.col]) break;
    turn=step.turn;
    const id=key(step.before,turn);
    if (++quiet>=NON_CAPTURE_LIMIT) return NON_CAPTURE_LIMIT;
    if (id===current) {
      if (returned) return NON_CAPTURE_LIMIT;
      returned=true;
    }
    if (seen.has(id)) {
      if (latest<0) latest=i;
      if (dt!==null) {
        const index=tableIndex(step.before,turn);
        if (!index) return NON_CAPTURE_LIMIT;
        const value=read(index);
        const d=distance(value);
        if (!value || (d!==null && d>0 && d<dt)) return NON_CAPTURE_LIMIT;
      }
    }
    seen.add(id);
  }
  if (latest>=0) {
    // A caller may only have boards and moves or a stale empty ban list.
    // Rebuild identities from the reversible suffix only on a real repeat.
    const suffix=history.slice(-quiet);
    let pieces=suffix[0].before.flatMap((row,y)=>row.flatMap((p,x)=>p ?
      [{id:y*9+x,color:p<8?'red':'black',at:{row:y,col:x}}] : []));
    const line=suffix.map(({before,turn,move},i)=>{
      const step={before,turn,move,pieces,after:suffix[i+1]?.before??board,hash:key(before,turn)};
      pieces=pieces.map(p=>p.at.row===move.from.row && p.at.col===move.from.col ? {...p,at:move.to} : p);
      return step;
    });
    if ((dt===null && !ruled && !bothStoppedPressure(line.slice(latest-history.length))) ||
        repetitionBans(line,pieces,board,mover).size) return NON_CAPTURE_LIMIT;
  }
  return quiet;
}

// XQR1 bounds the plies to the next conversion. Each entry into a four-ply
// cycle has its own bound. Charge the first entry actually played, including
// the time spent in the loop, only once.
export function reusablePolicy(root:Index,line:History,read:(index:Index,bound?:boolean)=>number) {
  if (!line.length) return true;
  const mark=read(root,true);
  let limit=mark&63;
  if (!limit || limit>NON_CAPTURE_LIMIT) return false;
  const seen=new Set<string>();
  let tracing=!!(mark&64),before=line.length;
  for (let i=line.length-1;i>=0;i--) {
    const {before:board,turn,move:{from,to}}=line[i];
    const index=tableIndex(board,turn);
    if (!index || index.id!==root.id) return false;
    const value=read(index),prior=read(index,true),rank=prior&63;
    if (!value) return false;
    if (tracing && (prior&64) && value>=ruleWin && value<end) {
      const selected=orderedTableMoves(board,turn,index)[value-(value<ruleLoss?ruleWin:ruleLoss)];
      if (selected && selected.x===from.col && selected.y===from.row && selected.u===to.col && selected.v===to.row) {
        if (!rank || rank>NON_CAPTURE_LIMIT) return false;
        limit=rank;
        before=i;
        continue;
      }
    }
    tracing=false;
    // Other rotations of a reachable cycle can cost up to three extra plies.
    // Even one earlier visit could bring a future repetition ban forward.
    if (prior&64) {
      if (rank<=limit+3) return false;
      continue;
    }
    if (rank>limit) continue;
    const diagram=turn+board.map(row=>String.fromCharCode(...row)).join('');
    if (seen.has(diagram) && (rank || (distance(value)??0)<limit)) return false;
    seen.add(diagram);
  }
  return before+limit<=NON_CAPTURE_LIMIT;
}

export function createTablebase(pack:TablePack,studies?:StudyTablePack,loadGuards?:()=>TablePack) {
  let guards:TablePack | undefined;
  // This cache contains uncompressed bytes only. No search tree, board or
  // outcome is retained, so a new history cannot inherit another game's move.
  const pages=new Map<number,Uint8Array>();
  function page(id:number,block:number,table:Pages|undefined,sparse?:SparseTable,parent?:number) {
    // Extended class IDs occupy up to 24 bits. Keep the page number outside
    // the bitwise (signed 32-bit) range and reserve a distinct rank-page bit.
    const key=block*0x1000000+id+(parent===undefined?0:0x8000);
    let data=pages.get(key);
    if (data) pages.delete(key);
    else {
      data=table?unpack(table,id,block,parent):unpackStudy(sparse!,id,block);
      if (pages.size>=32) pages.delete(pages.keys().next().value!);
    }
    pages.set(key,data);
    return data;
  }
  function valueAt(index:Index,bound=false) {
    const source=index.extended && loadGuards ? (guards??=loadGuards()) : pack;
    if (source.version!==2 || source.blockSize!==blockSize || NON_CAPTURE_LIMIT!==60) return 0;
    const {id,slots,offset}=index;
    if (offset<0 || offset>=slots) return 0;
    const table=source.tables[id];
    if (table) {
      const selected=bound?table.bounds:table;
      if (!selected || selected.slots!==slots) return 0;
      return page(id,Math.floor(offset/blockSize),selected,undefined,bound?table.checksum:undefined)[offset%blockSize];
    }
    const sparse=!index.extended && studies?.version===2?studies.tables[id]:undefined;
    if (!sparse || sparse.slots!==slots) return 0;
    let lo=0, hi=sparse.blocks.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (sparse.blocks[mid][0]<offset) lo=mid+1; else hi=mid;
    }
    if (lo>=sparse.blocks.length) return 0;
    const data=page(id,lo,undefined,sparse);
    const stride=sparse.rankChecksum===undefined?5:6;
    if (bound && stride===5) return 0;
    lo=0;hi=data.length/stride;
    while (lo<hi) {
      const mid=(lo+hi)>>>1, candidate=offsetAt(data,mid*stride);
      if (candidate===offset) return data[stride*mid+(bound?5:4)];
      if (candidate<offset) lo=mid+1; else hi=mid;
    }
    return 0;
  }
  function solve(board:number[][],turn:PieceColor,history:History,banned?:readonly number[]):TableAdvice | undefined {
    if (banned?.length) return;
    const root=tableIndex(board,turn);
    if (!root || !board.some(row=>row.some(isAttackingPiece))) return;
    const value=valueAt(root);
    if (!value || value>=end || value===1) return;
    const dt=distance(value);
    const quiet=quietPlies(board,turn,history,dt,valueAt,value>=ruleWin);
    if (quiet>=NON_CAPTURE_LIMIT || quiet+(dt??0)>NON_CAPTURE_LIMIT) return;
    if (value>=ruleWin && quiet && !reusablePolicy(root,history.slice(-quiet),valueAt)) return;
    const result=outcome(value);
    const moves=orderedTableMoves(board,turn,root);
    function answer({x,y,u,v}:typeof moves[number]):TableAdvice {
      return {key:moveKey(x,y,u,v),code:`${x}${y}${u}${v}`,outcome:result,distance:dt};
    }
    if (value>=ruleWin) {
      const k=value-(value<ruleLoss?ruleWin:ruleLoss);
      return moves[k] && answer(moves[k]);
    }
    let rank=Infinity, best:TableAdvice | undefined;
    const child=board.map(row=>row.slice());
    for (const move of moves) {
      const {x,y,u,v}=move;
      const capture=board[v][u];
      child[y][x]=0;
      child[v][u]=board[y][x];
      const index=tableIndex(child,turn==='red'?'black':'red');
      child[y][x]=board[y][x];
      child[v][u]=capture;
      if (!index) return;
      const next=valueAt(index);
      if (!next) return;
      if (next>=end || (!capture && next>=ruleWin) || outcome(next)!==-result) continue;
      if (dt!==null) {
        if ((capture ? 1 : 1+distance(next)!)===dt) return answer(move);
      } else {
        // Preserve the draw certificate. Prefer captures, then the smallest
        // upper bound on consecutive forcing moves, at every decision.
        if (capture) return answer(move);
        if (next<rank) {best=answer(move);rank=next;}
      }
    }
    return best;
  }
  return {
    // Internal input to the independent history solver. Bytes include bounds
    // and unknown slots. Only probe() returns a playable table answer.
    readSlot(board:number[][],turn:PieceColor) {
      try {
        const index=tableIndex(board,turn);
        return index ? valueAt(index) : 0;
      } catch { return 0; }
    },
    // For diagnostics only. An individual byte is never a game result.
    readBound(board:number[][],turn:PieceColor) {
      try {
        const index=tableIndex(board,turn);
        return index ? valueAt(index,true) : 0;
      } catch { return 0; }
    },
    probe(board:number[][],turn:PieceColor,history:History=[],banned?:readonly number[]):TableAdvice | undefined {
      try {return solve(board,turn,history,banned);} catch {return undefined;}
    },
    /** A complete integrity sweep for the offline build and regression tests. */
    verify() {
      if (pack.version!==2 || pack.blockSize!==blockSize) throw Error('不支持的残局表版本');
      let blocks=0;
      for (const [key,table] of Object.entries(pack.tables)) {
        for (const pages of table.bounds?[table,table.bounds]:[table]) {
          if (pages.slots!==table.slots || pages.blocks.length!==Math.ceil(pages.slots/blockSize)) throw Error('分块数量不符');
          let hash=2166136261;
          for (let i=0;i<pages.blocks.length;i++) {
            const data=unpack(pages,Number(key),i,pages===table?0:table.checksum);
            for (let j=0;j<data.length;j++) hash=Math.imul(hash^data[j],16777619);
            blocks++;
          }
          if ((hash>>>0)!==pages.checksum) throw Error('残局表整表校验失败');
        }
      }
      if (studies) {
        if (studies.version!==2) throw Error('不支持的残局表补充索引版本');
        for (const [key,table] of Object.entries(studies.tables)) {
          if (pack.tables[Number(key)] || !table.blocks.length) throw Error('重复或空的补充表');
          for (let i=0;i<table.blocks.length;i++) {unpackStudy(table,Number(key),i);blocks++;}
        }
      }
      if (loadGuards) blocks+=createTablebase(guards??=loadGuards()).verify();
      return blocks;
    },
  };
}
