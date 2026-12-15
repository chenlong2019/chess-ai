// A second implementation of the XQR1 proof check. Sample uniformly within
// each class and each kind of vertex. Reconstruct concrete games, including
// mirrored and colour-exchanged versions, and test both live readers.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,writeFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {drawReason} from '../src/xiangqi/engine/draw.js';
import {moveKey,NON_CAPTURE_LIMIT,repetitionBans} from '../src/xiangqi/engine/repetition.js';
import {opposite,orient,readBoard} from '../src/xiangqi/endgame/library.ts';
import {createTablebase,orderedTableMoves,tableIndex} from '../src/xiangqi/endgame/tablebase.ts';
import {blockSize,loadTable,sparseTable} from './tablebase-format.mjs';

const resolver=registerHooks({resolve(specifier,ctx,next){
  if (specifier.startsWith('.') && ctx.parentURL) for (const ext of ['.ts','.js']) {
    if (existsSync(new URL(specifier+ext,ctx.parentURL))) return next(specifier+ext,ctx);
  }
  return next(specifier,ctx);
}});
const {advanceBoard,legalTargetsFor}=await import('../src/xiangqi/studyInput.ts');
const {decodeSetup,validateSetup}=await import('../src/xiangqi/setup.ts');
resolver.deregister();
const {values}=parseArgs({options:{dir:{type:'string'},out:{type:'string'},samples:{type:'string'},
  class:{type:'string',multiple:true}}});
const base=resolve('modules/xiangqi-engine/build');
const dir=resolve(values.dir??process.env.CHESS_TABLEBASE_DIR??resolve(base,'tablebases'));
const exe=process.env.CHESS_TABLEBASE_EXE??resolve(base,'release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
const samples=Number(values.samples??128);
assert.ok(Number.isInteger(samples) && samples>=1 && samples<=4096);
const catalog=new Map(execFileSync(exe,['list'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/).map(row=>{
  const [name,id,pieces,slots]=row.split(' ');
  return [+id,{name,id:+id,pieces:+pieces,slots:+slots}];
}));
const selected=[...catalog.values()].filter(t=>values.class?values.class.includes(t.name):existsSync(resolve(dir,t.name+'.xqr')));
assert.ok(selected.length && (!values.class || selected.length===new Set(values.class).size),'没有找到指定的规则证明');
const small=new Map();
function captureSlot(index) {
  const row=catalog.get(index.id);
  assert.ok(row.pieces<5);
  if (!small.has(index.id)) small.set(index.id,loadTable(dir,row));
  return small.get(index.id).at(index.offset);
}
const diagram=board=>board.map(rank=>rank.map(p=>p.toString(16)).join('')).join('/');
const code=({x,y,u,v})=>`${x}${y}${u}${v}`;
const key=({x,y,u,v})=>moveKey(x,y,u,v);
const outcome=v=>v>=170 && v<250 ? v<210?1:-1 : v>=1 && v<122 ? v>61?1:-1 : 0;

// Invert the mixed radices independently from the C++ layout. The ordering
// below is from the perspective of the army closest to the bottom rank.
const domains={3:[47,51,63,67,71,83,87],4:[66,68,76,84,86],
  7:[...Array(45).keys(),45,47,49,51,53,54,56,58,60,62]};
function decode(row,offset) {
  const board=Array.from({length:10},()=>Array(9).fill(0));
  let n=Math.floor(offset/2);
  for (const shift of [0,4,8,12]) {
    const type=(row.id>>shift)&15;
    if (!type) continue;
    const cells=domains[type],radix=cells?.length??90;
    const s=cells?cells[n%radix]:n%radix;
    n=Math.floor(n/radix);
    const y=Math.floor(s/9);
    board[shift?y:9-y][s%9]=shift?type:type+7;
  }
  board[7+Math.floor(n/15)][3+Math.floor(n%5/3)]=5;
  board[Math.floor(n/5)%3][3+n%5%3]=12;
  const turn=offset%2?'black':'red';
  assert.equal(tableIndex(board,turn)?.offset,offset);
  return {setup:diagram(board),turn};
}

function audit(row) {
  const counts=[0,0],chosen=[[],[]];
  let seed=(0x78fe149d^row.id)>>>0,start=0;
  const source=loadTable(dir,row,undefined,bytes=>{
    for (let i=0;i<bytes.length;i++) {
      const b=bytes[i];
      if (!b) continue;
      if (b>=128 || !(b&63) || (b&63)>NON_CAPTURE_LIMIT) throw Error(`无效证明等级 ${row.name} ${start+i}`);
      const group=Number(!!(b&64)),seen=++counts[group];
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const j=seen<=samples?seen-1:Math.floor(seen*(seed/2**32));
      if (j<samples) chosen[group][j]=start+i;
    }
    start+=bytes.length;
  });
  assert.ok(source.ranks && counts[1]>0);
  const stats={name:row.name,checksum:source.checksum,rankChecksum:source.ranks.checksum,
    ranked:counts[0]+counts[1],cycles:counts[1],sampled:chosen.flat().length,
    games:0,queries:0,withHistory:0,defences:0,captures:0,forbidden:0,checks:0,chases:0};
  const offsets=new Set(),requests=[];
  function flush() {
    if (!requests.length) return;
    const mobile=createTablebase({version:2,blockSize,tables:{}},
      {version:2,tables:{[row.id]:sparseTable(row,source,offsets)}});
    mobile.verify();
    const input=requests.map(r=>r.request+'\n').join('');
    const replies=execFileSync(exe,['probe',dir],{input,encoding:'utf8',windowsHide:true,maxBuffer:8388608}).trim().split(/\r?\n/);
    assert.equal(replies.length,requests.length);
    for (const [i,{request,expected,board,turn,line}] of requests.entries()) {
      assert.equal(replies[i],expected,request);
      // Omit the ban list deliberately. Caller-provided bans are an extra
      // restriction, never the sole source of the engine's legal moves.
      const hit=mobile.probe(board,turn,line);
      assert.equal(hit?`ok ${hit.code} ${hit.outcome} ${hit.distance??0}`:'miss',expected,request);
      stats.queries++;
      if (line.length) stats.withHistory++;
    }
    requests.length=0;offsets.clear();
  }
  function follow(setup,first) {
    stats.games++;
    let pos={board:readBoard(setup),turn:first,pieces:decodeSetup(setup)};
    validateSetup(pos.pieces,first);
    const line=[],played=[];
    let loopStart=-1,entryBound=0,sign=0;
    for (let ply=0;ply<NON_CAPTURE_LIMIT;ply++) {
      const {board,turn,pieces}=pos;
      assert.equal(drawReason(board,turn,line),null);
      const index=tableIndex(board,turn);
      assert.equal(index.id,row.id);
      const mark=source.ranks.at(index.offset),v=source.at(index.offset);
      assert.ok(mark && v>=170 && v<250);
      offsets.add(index.offset);
      if (!ply) sign=outcome(v);
      assert.equal(outcome(v),ply%2?-sign:sign);
      if ((mark&64) && loopStart<0) {
        loopStart=ply;
        entryBound=mark&63;
      }
      const bound=loopStart<0 ? mark&63 : entryBound;
      if (loopStart>=0) {
        assert.ok(mark&64 && ply-loopStart<=9);
        if (ply-loopStart===4) assert.deepEqual(board,line[loopStart].before);
      }
      const elapsed=loopStart<0?0:ply-loopStart;
      assert.ok(ply-elapsed+bound<=NON_CAPTURE_LIMIT);
      const bans=repetitionBans(line,pieces,board,turn);
      const moves=orderedTableMoves(board,turn,index),selected=moves[v-(v<210?170:210)];
      assert.ok(selected);
      const rules=board.slice().reverse();
      const legal=pieces.filter(p=>p.color===turn).flatMap(({at})=>legalTargetsFor(rules,at,bans)
        .map(to=>moveKey(at.col,at.row,to.col,to.row)));
      assert.deepEqual(moves.map(key).filter(k=>!bans.has(k)).sort(),legal.sort());
      const banned=bans.get(key(selected));
      const request=`${diagram(board)} ${Number(turn==='black')} ${setup} ${Number(first==='black')} ${played.join('')||'-'}`;
      const expected=banned?'miss':`ok ${code(selected)} ${outcome(v)} 0`;
      requests.push({request,expected,board,turn,line:line.slice()});
      let next;
      for (const m of moves) {
        if (bans.has(key(m)) || (outcome(v)>0 && m!==selected)) continue;
        if (outcome(v)<0) stats.defences++;
        const {pieces,snapshot}=advanceBoard(pos,{col:m.x,row:m.y},{col:m.u,row:m.v});
        const side=opposite(turn),child=tableIndex(snapshot.after,side);
        const capture=!!board[m.v][m.u];
        const value=capture?captureSlot(child):source.at(child.offset);
        assert.equal(outcome(value),-outcome(v),request+' '+code(m));
        const other=capture?0:source.ranks.at(child.offset);
        if (capture) stats.captures++;
        else assert.equal(child.id,row.id);
        if (m===selected && (mark&64)) assert.ok((other&64) && Math.abs((other&63)-entryBound)<=3);
        else {
          assert.ok(capture || value<122 || other,'不可复用无等级的规则胜负');
          const remaining=capture?0:other?other&63:value>61?value-61:value-1;
          assert.ok(elapsed+1+remaining<=bound,request+' '+code(m));
        }
        if (m===selected && other) next={board:snapshot.after,turn:side,pieces,snapshot};
      }
      if (banned) {
        assert.ok(loopStart>=0 && outcome(v)===-1 && elapsed<=bound);
        stats.forbidden++;
        if (banned==='长将') stats.checks++;
        else {assert.equal(banned,'长捉');stats.chases++;}
        return;
      }
      assert.ok(!bans.size);
      if (!next) {assert.equal(loopStart,-1);return;}
      played.push(code(selected));line.push(next.snapshot);pos=next;
    }
    assert.fail('策略越过限着');
  }
  for (const offset of chosen.flat()) {
    const {setup,turn}=decode(row,offset);
    for (const mirror of [false,true]) for (const swap of [false,true]) {
      const {id}=orient(setup,turn,mirror,swap);
      follow(id.slice(1),id[0]==='r'?'red':'black');
    }
    if (requests.length>=1024) flush();
  }
  flush();
  assert.ok(stats.forbidden>=chosen[1].length*4);
  console.log(row.name,stats.queries,'次双端查表',stats.defences,'种防守',stats.forbidden,'次须变着');
  return stats;
}
const classes=selected.map(audit);
const total=Object.fromEntries(Object.keys(classes[0]).slice(3).map(k=>[k,classes.reduce((n,r)=>n+r[k],0)]));
if (values.out) writeFileSync(values.out,JSON.stringify({samples,classes,total},null,2)+'\n');
console.log(total);
