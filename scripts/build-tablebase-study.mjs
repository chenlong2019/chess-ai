// Supplement the dense mobile pack with genuine XQT2 slots around diagrams in
// the original CBL. No recorded move, result, exercise answer, teacher output
// or benchmark game supplies a slot value or selects the engine's response.
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { indexStudies, opposite, readBoard } from '../src/xiangqi/endgame/library.ts';
import { createTablebase, orderedTableMoves, tableIndex } from '../src/xiangqi/endgame/tablebase.ts';
import { loadTable, sparseTable } from './tablebase-format.mjs';

const {values}=parseArgs({options:{dir:{type:'string'},library:{type:'string'},pack:{type:'string'},out:{type:'string'}}});
const base=resolve('modules/xiangqi-engine/build');
const dir=resolve(values.dir??process.env.CHESS_TABLEBASE_DIR??resolve(base,'tablebases'));
const exe=process.env.CHESS_TABLEBASE_EXE??resolve(base,'release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
const output=resolve(values.out??'src/xiangqi/endgame/tablebase-studies.json');
const core=JSON.parse(readFileSync(values.pack??'src/xiangqi/endgame/tablebase-data.json'));
const {studies}=JSON.parse(readFileSync(values.library??'src/xiangqi/endgame/positions.json'));
const list=execFileSync(exe,['list'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
const catalog=new Map(list.map(s=>{
  const [name,id,pieces,slots]=s.split(' ');
  return [+id,{name,id:+id,pieces:+pieces,slots:+slots}];
}));
const groups=new Map();
for (const [id] of indexStudies(studies).positions) {
  const setup=id.slice(1);
  if (setup.replace(/[0/]/g,'').length!==5) continue;
  const turn=id[0]==='b'?'black':'red', board=readBoard(setup);
  const index=tableIndex(board,turn);
  if (!index || core.tables[index.id]) continue;
  if (!groups.has(index.id)) groups.set(index.id,[]);
  groups.get(index.id).push({board,turn,setup,index});
}
const supplement={version:2,tables:{}};
const conversion=v=>v>61 && v<122?v-61:v>=1 && v<=61?v-1:0;
let entries=0;
for (const [id,roots] of groups) {
  const table=catalog.get(id);
  if (table?.pieces!==5) throw Error('五子材料索引不符 '+id);
  const source=loadTable(dir,table),{at,ranks}=source;
  const slots=new Set(),expanded=new Map(),followed=new Set();
  function include(board,turn,index,plies,follow) {
    const {offset}=index, value=at(offset);
    if (!value) throw Error(`非法后继 ${table.name}/${offset}`);
    slots.add(offset);
    const d=conversion(value);
    const mark=ranks?.at(offset)??0;
    const extend=follow && (d>0 || !!mark) && !followed.has(offset);
    if (!extend && (expanded.get(offset)??0)>=plies) return;
    if (extend) followed.add(offset);
    expanded.set(offset,Math.max(plies,expanded.get(offset)??0));
    const side=opposite(turn);
    let continueLine=extend && (d>1 || !!mark);
    const witness=mark?value-(value<210?170:210):-1;
    for (const [k,{x,y,u,v}] of orderedTableMoves(board,turn,index).entries()) {
      // All captures already enter dense, independently verified classes.
      if (board[v][u]) {
        if (k===witness) continueLine=false;
        continue;
      }
      const child=board.map(rank=>rank.slice());
      child[v][u]=child[y][x];child[y][x]=0;
      const next=tableIndex(child,side);
      if (!next || next.id!==id) throw Error('未吃子却变更子力');
      const after=at(next.offset);
      const chosen=continueLine && (mark ? k===witness : conversion(after)===d-1 && (value>61)!==(after>61));
      if (chosen && mark) {
        const childRank=ranks.at(next.offset);
        const sameLoop=(mark&64) && (childRank&64) && Math.abs((mark&63)-(childRank&63))<=3;
        if ((!childRank && after>=122) || (!sameLoop && ((childRank&63) || conversion(after))>=(mark&63)))
          throw Error(`循环证明的后继无效 ${table.name}/${offset}`);
      }
      include(child,side,next,Math.max(0,plies-1),chosen);
      if (chosen) continueLine=false;
    }
    if (continueLine) throw Error(`没有递减的后继 ${table.name}/${offset}`);
  }
  // Two plies allow an AI reply after an arbitrary exercise move. For a
  // decisive diagram also include the canonical path to the next conversion
  // or the first repeated vertex. The latter keeps the whole loop available.
  for (const {board,turn,index} of roots) if (at(index.offset)) include(board,turn,index,2,true);
  if (!slots.size) continue;
  supplement.tables[id]=sparseTable(table,source,slots);
  entries+=slots.size;
}
const tb=createTablebase(core,supplement);
tb.verify();
const diagrams=[...groups.values()].flat();
const input=diagrams.map(({setup,turn})=>`${setup} ${+(turn==='black')} ${setup} ${+(turn==='black')} -`).join('\n');
const expected=input?execFileSync(exe,['probe',dir],{input:input+'\n',encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/):[];
if (expected.length!==diagrams.length) throw Error('核验行数不符');
let hits=0;
for (const [i,{board,turn,setup}] of diagrams.entries()) {
  const answer=tb.probe(board,turn);
  const actual=answer?`ok ${answer.code} ${answer.outcome} ${answer.distance??0}`:'miss';
  if (actual!==expected[i]) throw Error(`补充表不一致 ${setup} ${turn} ${actual} vs ${expected[i]}`);
  if (answer) hits++;
}
const serialized=JSON.stringify(supplement)+'\n';
const tmp=output+`.${process.pid}.tmp`;
writeFileSync(tmp,serialized,{flag:'wx'});
renameSync(tmp,output);
console.log({classes:groups.size,diagrams:diagrams.length,hits,entries,bytes:Buffer.byteLength(serialized)});
