// Measure real match coverage without changing any stored game or replaying a
// move chosen by the table. Run from the repository root with Node 24.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { INITIAL_RED_BOTTOM_BOARD } from '../src/xiangqi/engine/chess-ai.js';
import { drawReason, reversibleHistory } from '../src/xiangqi/engine/draw.js';
import { moveKey, repetitionBans } from '../src/xiangqi/engine/repetition.js';
import { createLibrary, lookupEndgame, opposite, studyRecord } from '../src/xiangqi/endgame/library.ts';
import { createTablebase, tableIndex } from '../src/xiangqi/endgame/tablebase.ts';
import { loadTable } from './tablebase-format.mjs';

const {values}=parseArgs({options:{dir:{type:'string'},out:{type:'string'},offline:{type:'boolean'},
  unresolved:{type:'string'},audit:{type:'boolean'},'without-teacher':{type:'boolean'}}});
const resolver=registerHooks({resolve(specifier,ctx,next){
  if (specifier.startsWith('.') && ctx.parentURL) for (const ext of ['.ts','.js']) {
    if (existsSync(new URL(specifier+ext,ctx.parentURL))) return next(specifier+ext,ctx);
  }
  return next(specifier,ctx);
}});
const {advanceBoard,legalTargetsFor}=await import('../src/xiangqi/studyInput.ts');
const {decodeSetup,encode}=await import('../src/xiangqi/setup.ts');
const {recordLine}=await import('../src/xiangqi/recordFormat.ts');
const {proveTableMove,quickTableMove}=await import('../src/xiangqi/endgame/ruleProof.ts');
resolver.deregister();
const initial=INITIAL_RED_BOTTOM_BOARD.map(row=>row.map(p=>p.toString(16)).join('')).join('/');
const matches=new Map();
const files=globSync('play/**/*.json').filter(f=>/pair-\d+-red-[ab]\.json$/i.test(f)).sort();
for (const file of files) {
  const record=JSON.parse(readFileSync(file));
  if (record.format!=='xiangqi-record' || record.setup!==initial || record.initialTurn!=='red' || !record.moves?.length) continue;
  matches.set(JSON.stringify(record.moves),record);
}
if (!matches.size) throw Error('在 play 目录中未找到标准开局的自弈记录');
const pack=readFileSync('src/xiangqi/endgame/tablebase-data.json');
const extra=readFileSync('src/xiangqi/endgame/tablebase-studies.json');
const tb=createTablebase(JSON.parse(pack),JSON.parse(extra));
const libraryBytes=readFileSync('src/xiangqi/endgame/positions.json');
const library=JSON.parse(libraryBytes);
const book=createLibrary(library);
const dir=resolve(values.dir ?? process.env.CHESS_TABLEBASE_DIR ?? 'modules/xiangqi-engine/build/tablebases');
const exe=process.env.CHESS_TABLEBASE_EXE ?? resolve('modules/xiangqi-engine/build/release/chess-tablebase'+(process.platform==='win32'?'.exe':''));
const cpp=!values.offline && existsSync(exe) && existsSync(resolve(dir,'KK.xqt'));
if ((values.unresolved || values.audit) && !cpp) throw Error('导出教师样本或复核前，请先构建 C++ 引擎及本机残局表');
const tiny=[], studies=[];
let skipped=0,checked=0,forced=0;
function replay(key,g,rows,firstPly=0) {
  let pieces=decodeSetup(g.setup),turn=g.initialTurn;
  const history=[];
  for (const [ply,[side,x,y,u,v]] of g.moves.entries()) {
    assert.equal(side,turn);
    const board=encode(pieces), rules=board.slice().reverse(), bans=repetitionBans(history,pieces,board,turn);
    if (drawReason(board,turn,history) || bans.has(moveKey(x,y,u,v))) {if(rows===tiny) skipped++;break;}
    let n=0;
    for (const p of pieces) if (p.color===turn) {
      n+=legalTargetsFor(rules,p.at,bans).length;
      if (n>1) break;
    }
    if (!n) {if(rows===tiny) skipped++;break;}
    if (n===1) {if(rows===tiny) forced++;}
    else {
      if(rows===tiny) checked++;
      if (pieces.length<=5 && ply>=firstPly) {
        const start=performance.now();
        const hit=tb.probe(board,turn,history,[...bans.keys()]);
        const ms=performance.now()-start;
        const quick=!hit && rows===tiny ? quickTableMove(tb.readSlot,board,turn,history,[...bans.keys()]) : undefined;
        const localMs=performance.now()-start;
        const {origin,first,moves}=reversibleHistory(board,turn,history);
        const signature=board.map(row=>row.map(p=>p.toString(16)).join('')).join('/');
        const line=`${signature} ${Number(turn==='black')} ${origin} ${Number(first==='black')} ${moves.join('')||'-'}`;
        const index=tableIndex(board,turn);
        const local=hit??lookupEndgame(book,board,turn,history,[...bans.keys()]);
        const audit=((values.audit && rows===tiny) || values.unresolved) && !hit
          ? {board,turn,history:history.slice(history.length-moves.length)}:undefined;
        rows.push({game:key,ms,line,hit,local,quick,localMs,audit,offlineWithRules:!!(hit||quick),
          id:index.id,men:pieces.length,banned:!!bans.size,quiet:moves.length});
      }
    }
    const step=advanceBoard({pieces,turn},{row:y,col:x},{row:v,col:u});
    history.push(step.snapshot);pieces=step.pieces;turn=opposite(turn);
  }
}
for (const [key,g] of matches) replay(key,g,tiny);
function probe(lines) {
  if (!lines.length) return [];
  const responses=execFileSync(exe,['probe',dir],{input:lines.join('\n')+'\n',encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
  assert.equal(responses.length,lines.length);
  return responses;
}
const hintsFile=resolve(dir,'teacher-hints.json');
const hints=cpp && !values['without-teacher'] && existsSync(hintsFile)?JSON.parse(readFileSync(hintsFile)).hints:{};
function crossCheck(rows) {
  const start=performance.now();
  const responses=probe(rows.map(row=>row.line));
  const ms=performance.now()-start;
  responses.forEach((response,i)=>{
    const row=rows[i];
    if (row.banned) return;
    if (row.hit && existsSync(resolve(dir,names.get(row.id)+'.xqt'))) {
      assert.equal(response,`ok ${row.hit.code} ${row.hit.outcome} ${row.hit.distance??0}`,row.line);
    }
    assert.match(response,/^(miss|ok [0-8]\d[0-8]\d (-1|0|1) \d+)$/,row.line);
    row.full=response.startsWith('ok ');
    if (row.full && row.quick) assert.equal(+response.split(' ')[2],row.quick.outcome,row.line);
  });
  const misses=rows.filter(r=>!r.banned && !r.full && !r.hit);
  const checking=performance.now();
  // Establish the same node-limited proof baseline before ordering with any
  // teacher move. Avoid feeding already certified positions back into training.
  const checks=probe(misses.map(r=>r.line+' prove'));
  const checkMs=performance.now()-checking;
  const withHint=[];
  for (const [i,reply] of checks.entries()) {
    const row=misses[i];
    if (!row.local && !row.quick && hints[row.line]) withHint.push(row);
    if (reply==='miss') continue;
    const proof=/^proof ([0-8]\d[0-8]\d) (-1|0|1) (\d+)$/.exec(reply);
    assert.ok(proof && +proof[3]>=1 && +proof[3]<=2048,reply);
    row.plainProof=+proof[3];
    row.plainOutcome=+proof[2];
    row.witness=proof[1];
    if (row.quick) assert.equal(row.quick.outcome,row.plainOutcome,row.line);
    row.proof=row.plainProof;
  }
  const teacherStarted=performance.now();
  const ordered=probe(withHint.map(r=>r.line+' prove hint='+hints[r.line]));
  const teacherMs=performance.now()-teacherStarted;
  for (const [i,reply] of ordered.entries()) {
    const row=withHint[i];
    if (row.plainProof) assert.equal(reply,checks[misses.indexOf(row)],'教师候选不能改变规则复核的结果或预算');
    else assert.ok(reply==='miss' || reply.startsWith('hint '),'教师候选不能生成精确证明');
    row.proof=undefined;
    if (reply==='miss') continue;
    if (reply.startsWith('hint ')) {
      assert.equal(reply,'hint '+hints[row.line]);
      row.teacher=true;
      continue;
    }
    const proof=/^proof ([0-8]\d[0-8]\d) (-1|0|1) (\d+)$/.exec(reply);
    assert.ok(proof && +proof[3]>=1 && +proof[3]<=2048,reply);
    if (row.plainProof) assert.equal(+proof[2],row.plainOutcome,row.line);
    else row.teacherAssisted=true;
    row.proof=+proof[3];
  }
  for (const row of rows) {
    row.proofLost=!!row.plainProof && !row.proof;
    row.offlineAndStudies=row.offlineWithRules || row.local?.outcome!==undefined;
    row.confirmed=!!(row.full || row.offlineAndStudies || row.proof);
  }
  return {direct:ms,checks:checkMs,checked:misses.length,withTeacher:teacherMs,teacherCandidates:withHint.length};
}
function summarize(rows) {
  const result={positions:rows.length,games:new Set(rows.map(row=>row.game)).size};
  const count=key=>{
    const hits=rows.filter(row=>row[key]);
    return {positions:hits.length,games:new Set(hits.map(row=>row.game)).size,withHistory:hits.filter(r=>r.quiet>0).length};
  };
  return {...result,offline:count('hit'),offlineProofs:count('quick'),offlineWithRules:count('offlineWithRules'),
    ...(cpp?{offlineAndStudies:count('offlineAndStudies'),extended:count('full'),
    unassistedProofs:count('plainProof'),proofOnly:count('proof'),confirmed:count('confirmed'),
    teacherAssistedProofs:count('teacherAssisted'),proofsLost:count('proofLost'),teacherOnly:count('teacher')}:{})};
}
const timings=tiny.filter(r=>r.hit).map(r=>r.ms).sort((a,b)=>a-b);
const percentile=p=>timings.length?timings[Math.ceil(timings.length*p)-1]:null;
const names=new Map(cpp?execFileSync(exe,['list'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/).map(s=>{
  const [name,id]=s.split(' ');return [+id,name];
}):[]);
const fullMs=cpp ? crossCheck(tiny) : undefined;
function auditRules() {
  // Check the C++ thresholds with a second algorithm (JS interval minimax)
  // and JS repetition adjudication. Only the verified XQT leaves are shared.
  const small=new Map();
  let active,large;
  function read(board,turn) {
    const idx=tableIndex(board,turn);
    if (!idx) return 0;
    const {id,offset,slots}=idx;
    const load=()=>loadTable(dir,{name:names.get(id),id,slots});
    if (slots>729000) {
      if (active!==id) {large=load();active=id;}
    } else if (!small.has(id)) small.set(id,load());
    return (slots>729000?large:small.get(id)).at(offset);
  }
  const cases=tiny.filter(r=>r.plainProof).sort((a,b)=>a.id-b.id);
  const result={positions:cases.length,agreed:0,witnesses:0,unresolved:0};
  for (const row of cases) {
    const {board,turn,history}=row.audit;
    const answer=proveTableMove(read,board,turn,history,[],{nodes:65536,first:row.witness});
    if (!answer) {result.unresolved++;continue;}
    assert.equal(answer.outcome,row.plainOutcome,row.line);
    result.agreed++;
    if (answer.code===row.witness) result.witnesses++;
  }
  return result;
}
if (values.unresolved) {
  // Reconstruct all prefixes including variation forks. Never pass a recorded
  // continuation, actual game result or test answer to the external teacher.
  for (const study of library.studies) {
    const record=studyRecord(study);
    for (let i=-1;i<(record.variations?.length??0);i++) {
      const {moves}=recordLine(record,i);
      if (study.setup.replace(/[0/]/g,'').length>moves.length+5) continue;
      replay(study.number,{...record,moves},studies,i<0?0:record.variations[i].start);
    }
  }
  crossCheck(studies);
  const unique=new Map(),checkedKeys=new Set();
  for (const row of [...tiny,...studies]) {
    if (row.full || row.plainProof || row.hit || row.local?.outcome!==undefined || row.banned ||
        row.men!==5 || checkedKeys.has(row.line)) continue;
    checkedKeys.add(row.line);
    // A live phone query has a time cap. A teacher manifest must be stable on
    // slow and fast computers, including when replaying study variations.
    const audit=row.audit;
    if (proveTableMove(tb.readSlot,audit.board,audit.turn,audit.history,[],{nodes:128})) continue;
    const [board,side,origin,first,codes]=row.line.split(' ');
    const turn=side==='0'?'red':'black', material=names.get(row.id);
    unique.set(row.line,{id:createHash('sha256').update(row.line).digest('hex'),board,turn,material,
      source:typeof row.game==='number'?'study':'match',quietPlies:row.quiet,
      reversible:{origin,first:first==='0'?'red':'black',moves:codes.match(/.{4}/g)??[]}});
  }
  const candidates=[...unique.values()];
  const fresh=probe(candidates.map(r=>`${r.board} ${Number(r.turn==='black')} ${r.board} ${Number(r.turn==='black')} -`));
  for (const [i,row] of candidates.entries()) {
    row.reason=fresh[i].startsWith('ok ')?'history':existsSync(resolve(dir,row.material+'.xqt'))?'unresolved':'absent';
  }
  writeFileSync(values.unresolved,JSON.stringify(candidates,null,2)+'\n');
  console.log(`导出 ${candidates.length} 个未命中局面，其中实战 ${candidates.filter(r=>r.source==='match').length} 个`);
}
const fallbackTimes=tiny.filter(r=>!r.hit).map(row=>row.localMs).sort((a,b)=>a-b);
const report={node:process.version,packBytes:pack.length+extra.length,sha256:createHash('sha256').update(pack).update(extra).digest('hex'),
  packSha256:createHash('sha256').update(libraryBytes).digest('hex'),
  gamesSha256:createHash('sha256').update([...matches.keys()].sort().join('\n')).digest('hex'),
  querySha256:createHash('sha256').update(tiny.map(r=>r.line).sort().join('\n')).digest('hex'),
  teacherHints:Object.keys(hints).length,
  games:matches.size,checked,forced,stopped:skipped,small:summarize(tiny),
  perSize:Object.fromEntries([3,4,5].map(n=>[n,summarize(tiny.filter(row=>row.men===n))])),
  perMaterial:Object.fromEntries([...new Set(tiny.map(row=>row.id))].map(id=>[names.get(id)??id,summarize(tiny.filter(row=>row.id===id))])),
  hitMs:{median:percentile(.5),p95:percentile(.95),max:percentile(1)},
  offlineMissMs:{median:fallbackTimes[Math.floor(fallbackTimes.length/2)],p95:fallbackTimes[Math.floor(fallbackTimes.length*.95)],max:fallbackTimes.at(-1)},
  serviceBatchMs:fullMs,audit:values.audit?auditRules():undefined};
if (values.out) writeFileSync(values.out,JSON.stringify(report,null,2)+'\n');
console.log(report);
