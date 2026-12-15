// Only fully proved drills enter the verified suite. A study diagram starts
// with a clean clock, but a quiet first move stays in each reply's history.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { afterMove, createLibrary, indexStudies, readBoard } from '../src/xiangqi/endgame/library.ts';
import { inspectHintPosition } from '../src/xiangqi/engine/chess-ai.js';
import { createReviewer } from './tablebase-review.mjs';

const {values}=parseArgs({options:{dir:{type:'string'},library:{type:'string'},out:{type:'string'},
  'review-input':{type:'string'},'proof-nodes':{type:'string'},stats:{type:'string'}}});
const file=resolve(values.library??'src/xiangqi/endgame/positions.json');
const out=resolve(values.out??file);
const reports=[values['review-input'],values.stats].filter(Boolean).map(path=>resolve(path));
if (new Set(reports).size!==reports.length || reports.some(path=>[file,out].includes(path)))
  throw Error('教师输入、统计和题库需要使用不同的路径');
const root=fileURLToPath(new URL('../modules/xiangqi-engine/build/',import.meta.url));
const exe=process.env.CHESS_TABLEBASE_EXE??resolve(root,'release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
const dir=resolve(values.dir??process.env.CHESS_TABLEBASE_DIR??resolve(root,'tablebases'));
if (!existsSync(exe) || !existsSync(resolve(dir,'KK.xqt'))) throw Error('请先构建本机精确残局表');
const limit=Number(values['proof-nodes']??0);
if (!Number.isInteger(limit) || limit<0 || limit>16000000) throw Error('--proof-nodes 应为 0 到 16000000 之间的整数');
const reviewer=limit?createReviewer(exe,dir,limit,resolve(root,'tablebase-reviews')):undefined;
const pack=JSON.parse(readFileSync(file));
const before=createLibrary(pack);
const starts=new Set(before.problems.map(p=>p.id));
const roots=new Map();
indexStudies(pack.studies,(id,number,line,ply)=>{
  if (roots.has(id) || id.slice(1).replace(/[0/]/g,'').length>5) return;
  const board=id.slice(1), black=id[0]==='b';
  const {moves,attackers}=inspectHintPosition(readBoard(board),!black);
  if (!attackers || moves.length<2) return;
  roots.set(id,{board,black,moves,source:starts.has(id)?undefined:{number,line,ply}});
});
function probe(lines) {
  if (!lines.length) return [];
  const text=execFileSync(exe,['probe',dir],{input:lines.join(' prove\n')+' prove\n',encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true});
  const replies=text.trim().split(/\r?\n/);
  if (replies.length!==lines.length) throw Error('残局表返回行数不符');
  return replies.map((reply,i)=>{
    if (reply==='miss') return null;
    const m=/^(?:ok|proof) ([0-8]\d[0-8]\d) (-1|0|1) \d+$/.exec(reply);
    if (!m) throw Error('残局表查询失败 '+lines[i]+' '+reply);
    return {best:m[1],outcome:Number(m[2])};
  });
}
const diagrams=[...roots.values()].map(({board,black})=>`${board} ${+black} ${board} ${+black} -`);
const answers=probe(diagrams);
reviewer?.review(diagrams,answers);
const requests=[],requireComplete=[];
for (const [i,[id,row]] of [...roots].entries()) {
  const result=answers[i];
  const previous=pack.proofs?.[id];
  if (previous && result && previous.outcome!==result.outcome) throw Error('根结果与已有证明冲突 '+id);
  if (result?.outcome<0 && row.source) continue;
  row.result=result??previous;
  row.options=row.moves.map(({fx,fy,tx,ty,capture})=>{
    const code=`${fx}${fy}${tx}${ty}`;
    const next=afterMove(row.board,code), side=Number(!row.black);
    const reply=inspectHintPosition(readBoard(next),row.black);
    if (!reply.moves.length) return {code,outcome:1}; // Checkmate and stalemate both win.
    if (!reply.attackers) return {code,outcome:0};
    const origin=capture?`${next} ${side} -`:`${row.board} ${+row.black} ${code}`;
    const index=requests.push(`${next} ${side} ${origin}`)-1;
    if (row.source) requireComplete[index]=id;
    return {code,index};
  });
}
const children=probe(requests);
// A proved root already has a certified first move. Check the direct child
// independently where possible, and avoid re-solving this exact witness.
for (const [id,{result,options}] of roots) {
  if (!result || !options) continue;
  const best=options.find(o=>o.code===result.best);
  if (!best) throw Error('证明首着不合法 '+id);
  if (best.index!==undefined && !children[best.index]) children[best.index]={outcome:-result.outcome||0};
}
reviewer?.review(requests,children,requireComplete);
const proofs=pack.proofs??={};
const successors=pack.successors??{};
const reviews=[];
let confirmed=0,improved=0,added=0,checked=0;
for (const [id,row] of roots) {
  let {result}=row;
  const {options,source}=row;
  if (!options) continue;
  const previous=proofs[id];
  const moves={...successors[id],...previous?.moves};
  for (const option of options) {
    const {code,index}=option;
    if (index!==undefined && !children[index]) continue;
    const value=option.outcome??(-children[index].outcome||0);
    if (moves[code]!==undefined && moves[code]!==value) throw Error(`首着证明冲突 ${id} ${code}`);
    if (result && (value>result.outcome || (code===result.best && value!==result.outcome))) throw Error(`根与子局不符 ${id} ${code}`);
    moves[code]=value;
    checked++;
  }
  const missing=options.map(o=>o.code).filter(m=>moves[m]===undefined);
  if (!result && (!missing.length || Object.values(moves).includes(1))) {
    const outcome=Math.max(...Object.values(moves));
    result={outcome,best:options.find(o=>moves[o.code]===outcome).code};
  }
  if (!source) {
    if (missing.length && row.board.replace(/[0/]/g,'').length===5) reviews.push({id,moves:missing});
    if (!result) {
      // Knowing a particular reply does not establish what the mover could
      // have achieved with best play. Do not turn it into a pass/fail label.
      if (Object.keys(moves).length) successors[id]=moves;
      continue;
    }
    delete successors[id];
  }
  const complete=!missing.length;
  if (!result || (source && !complete) || moves[result.best]!==result.outcome) continue;
  if (previous?.complete) {confirmed++;continue;}
  if (source && !Object.values(moves).some(v=>v<result.outcome)) continue;
  if (previous && Object.keys(moves).length===Object.keys(previous.moves).length) continue;
  proofs[id]={best:result.best,outcome:result.outcome,moves,complete,source,tablebase:true};
  if (previous) improved++; else added++;
}
if (Object.keys(successors).length) pack.successors=successors;
else delete pack.successors;
if (values['review-input']) {
  const path=resolve(values['review-input']);
  writeFileSync(path,JSON.stringify({version:1,sha256:pack.sha256,positions:reviews},null,2)+'\n');
}
const after=createLibrary(pack);
const header=['version','name','sha256'].map(key=>`"${key}":${JSON.stringify(pack[key])}`).join(',');
const studies=pack.studies.map(s=>JSON.stringify(s)).join(',\n');
const answersJSON=Object.entries(proofs).map(([id,value])=>`${JSON.stringify(id)}:${JSON.stringify(value)}`).join(',\n');
const extra=pack.successors?`,"successors":${JSON.stringify(pack.successors)}`:'';
const text=`{${header},"studies":[\n${studies}\n],"proofs":{\n${answersJSON}\n}${extra}}\n`;
if (out!==file || text!==readFileSync(file,'utf8')) {
  const tmp=out+`.${process.pid}.tmp`;
  writeFileSync(tmp,text,{flag:'wx'});
  renameSync(tmp,out);
}
const summary={eligible:roots.size,checked,confirmed,improved,added,proofNodes:limit,offline:reviewer?.stats,reviewMoves:reviews.reduce((n,r)=>n+r.moves.length,0),
  before:before.verified.length,verified:after.verified.length,
  original:after.verified.filter(r=>!r.proof.source).length,bySize:[3,4,5].map(n=>after.verified.filter(p=>p.pieces===n).length),
  draw:after.verified.filter(p=>p.proof.outcome===0).length,black:after.verified.filter(p=>p.study.turn==='black').length,
  sources:new Set(after.verified.map(p=>p.study.number)).size,unique:new Set(after.verified.map(p=>p.symmetryKey)).size};
if (values.stats) writeFileSync(values.stats,JSON.stringify({packSha256:createHash('sha256').update(text).digest('hex'),...summary},null,2)+'\n');
console.log(summary);
