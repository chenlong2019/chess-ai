// Consolidate previously completed experiments. Refuse mixed packs, wrong
// controls, unverified teacher moves, stale reports and mismatched trials.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {createLibrary, indexStudies, readBoard} from '../src/xiangqi/endgame/library.ts';
import {createTablebase,tableIndex} from '../src/xiangqi/endgame/tablebase.ts';
import {grade,summarize} from '../src/xiangqi/endgame/training.ts';
import {loadTable} from './tablebase-format.mjs';

const {values}=parseArgs({options:{build:{type:'string'},dir:{type:'string'},out:{type:'string'}}});
const base=resolve(values.build??'modules/xiangqi-engine/build');
const dir=resolve(values.dir??process.env.CHESS_TABLEBASE_DIR??resolve(base,'tablebases'));
const out=resolve(values.out??resolve(base,'tb-summary.json'));
const load=(name,root=base)=>JSON.parse(readFileSync(resolve(root,name)));
const hash=(...buffers)=>buffers.reduce((h,b)=>h.update(b),createHash('sha256')).digest('hex');
const lib=resolve('src/xiangqi/endgame');
const bytes=name=>readFileSync(resolve(lib,name+'.json'));
const packBytes=bytes('positions'),pack=JSON.parse(packBytes),packSha256=hash(packBytes);
const library=createLibrary(pack),questions=library.verified;
const ids=new Set(questions.map(p=>p.id));
const exe=resolve(base,'release/chess-cpp'+(process.platform==='win32'?'.exe':''));
const cppSha=hash(readFileSync(process.env.CHESS_CPP_EXE??exe));
const count=(rows,predicate)=>rows.filter(predicate).length;
const tables=load('report.json',dir),dense=bytes('tablebase-data'),supplement=bytes('tablebase-studies');
assert.equal(tables.version,2);
assert.equal(new Set(tables.tables.map(t=>t.id)).size,226);
assert.equal(tables.tables.length,226);
assert.equal(tables.bytes,dense.length);
const core=JSON.parse(dense),extra=JSON.parse(supplement);
const reader=createTablebase(core,extra);
const blocks=reader.verify();
const offline=new Set(tables.offline);
const stats={};
let mainBytes=0,rankBytes=0;
for (const [size,classes] of [[2,1],[3,6],[4,42],[5,177]]) {
  const rows=tables.tables.filter(t=>t.pieces===size);
  assert.equal(rows.length,classes);
  const sum=key=>rows.reduce((total,r)=>total+r[key],0);
  for (const r of rows) {
    assert.equal(r.wins+r.draws+r.losses+r.pending,r.valid);
    if (r.pieces<5) assert.equal(r.pending,0);
    const length=statSync(resolve(dir,r.name+'.xqt')).size;
    assert.equal(length,16+r.slots+4*Math.ceil(r.slots/tables.blockSize));
    mainBytes+=length;
    assert.ok(r.cycles>=0 && r.cycles<=r.ranked && r.ranked<=r.rules && r.rules<=r.losses+r.wins);
    const path=resolve(dir,r.name+'.xqr');
    assert.equal(existsSync(path),r.ranked>0);
    if (r.ranked) {
      const size=statSync(path).size;
      assert.equal(size,length+4);
      rankBytes+=size;
    } else assert.equal(r.rankChecksum,0);
    loadTable(dir,r);
    const table=core.tables[r.id]??extra.tables[r.id];
    assert.equal(!!core.tables[r.id],offline.has(r.name));
    if (table) {
      assert.equal(table.checksum,r.checksum,`过期的离线包 ${r.name}`);
      assert.equal(table.bounds?.checksum??table.rankChecksum,r.ranked?r.rankChecksum:undefined,`过期的规则证明 ${r.name}`);
    }
  }
  stats[size]={classes,fullyResolved:count(rows,r=>!r.pending),denseClasses:count(rows,r=>offline.has(r.name)),
    ...Object.fromEntries(['slots','valid','wins','draws','losses','pending','rules','ranked','cycles','edges'].map(k=>[k,sum(k)])),
    proved:sum('valid')-sum('pending')};
}
const sparseSlots=Object.values(extra.tables).reduce((n,t)=>n+t.blocks.reduce((sum,b)=>sum+b[1],0),0);
const audit=load('tb-cycle-audit.json');
const ranked=tables.tables.filter(r=>r.ranked);
assert.equal(audit.classes.length,ranked.length);
for (const r of ranked) {
  const checked=audit.classes.find(c=>c.name===r.name);
  for (const k of ['ranked','cycles','rankChecksum','checksum']) assert.equal(checked[k],r[k],r.name);
  assert.equal(checked.sampled,Math.min(audit.samples,r.cycles)+Math.min(audit.samples,r.ranked-r.cycles));
  assert.equal(checked.games,checked.sampled*4);
  assert.equal(checked.forbidden,checked.checks+checked.chases);
  assert.equal(checked.queries,checked.games+checked.withHistory);
}
for (const [k,v] of Object.entries(audit.total)) assert.equal(v,audit.classes.reduce((n,row)=>n+row[k],0));
const store={version:tables.version,blockSize:tables.blockSize,diskBytes:mainBytes+rankBytes,mainBytes,rankBytes,bySize:stats,
  ruleAudit:{classes:ranked.length,samplesPerGroup:audit.samples,...audit.total},
  manifestSha256:hash(JSON.stringify(tables.tables.map(({name,id,slots,checksum,rankChecksum})=>({name,id,slots,checksum,rankChecksum})))),
  pendingByClass:tables.tables.filter(r=>r.pending).sort((a,b)=>b.pending-a.pending).map(({name,pending})=>[name,pending])};
const coverage=load('tb-coverage-final.json');
assert.equal(coverage.sha256,hash(dense,supplement));
assert.equal(coverage.packSha256,packSha256);
assert.equal(coverage.small.teacherAssistedProofs.positions,0);
assert.equal(coverage.small.proofsLost.positions,0);
assert.equal(coverage.audit.positions,coverage.small.proofOnly.positions);
assert.equal(coverage.audit.agreed,coverage.audit.positions);
let hits=0,sparseHits=0,overlap=0,graph=0;
for (const [id] of indexStudies(pack.studies).positions) {
  const board=readBoard(id.slice(1)),turn=id[0]==='r'?'red':'black';
  const answer=reader.probe(board,turn);
  if (!answer) continue;
  hits++;
  if (!core.tables[tableIndex(board,turn).id]) sparseHits++;
  const proof=pack.proofs[id];
  if (!proof) continue;
  assert.equal(proof.outcome,answer.outcome);
  if (proof.complete) assert.equal(proof.moves[answer.code],answer.outcome);
  overlap++;
  if (!proof.tablebase) graph++;
}
const mobile={blocks,denseBytes:dense.length,sparseBytes:supplement.length,sparseClasses:Object.keys(extra.tables).length,
  sparseSlots,studyHits:hits,sparseHits,overlap,graph};
const practice=load('tb-practice-stats.json');
assert.equal(practice.packSha256,packSha256);
assert.equal(practice.verified,questions.length);
assert.equal(practice.black,count(questions,p=>p.study.turn==='black'));
assert.equal(practice.draw,count(questions,p=>p.proof.outcome===0));
assert.equal(practice.original,count(questions,p=>!p.proof.source));
const studies={originals:library.problems.length,all:library.byId.size,initialProved:count(library.problems,p=>p.proof),
  allMovesProved:count(library.problems,p=>p.proof?.complete),onlySuccessors:Object.keys(pack.successors??{}).length,
  ...practice};

const comparison=load('teacher-controls-deep.json'),low=load('teacher-controls.json');
const hints=load('teacher-hints.json',dir),live=load('teacher-report.json'),estimates=load('practice-estimates-report.json');
const published=load('teacher-scores.json',lib);
assert.equal(published.sha256,pack.sha256);
assert.equal(estimates.sha256,pack.sha256);
assert.equal(estimates.inputSha256,hash(readFileSync(resolve(base,'tb-practice-candidates.json'))));
assert.equal(live.inputSha256,hash(readFileSync(resolve(base,'tb-positions.json'))));
for (const run of [low,comparison]) {
  assert.equal(run.inputSha256,packSha256);
  const seen=new Set();
  for (const row of run.results) {
    const [board,side]=row.key.split(' ');
    const id=(side==='0'?'r':'b')+board;
    assert.ok(ids.has(id) && !seen.has(id));seen.add(id);
    const score=row.scores.at(-1);
    if (!score.unusable) {
      const answer=grade(library.byId.get(id),score.move,0);
      assert.equal(answer.actual,row.grade.achieved);
      assert.equal(answer.verdict==='kept',row.grade.preserved);
    }
  }
  assert.equal(seen.size,ids.size);
}
for (const data of [hints,live,estimates,published]) assert.deepEqual(data.config,comparison.config);
assert.equal(low.config.teacherSha256,comparison.config.teacherSha256);
assert.equal(coverage.teacherHints,Object.keys(hints.hints).length);
assert.deepEqual(hints.hints,Object.fromEntries(live.results.filter(r=>r.status==='stable').map(r=>[r.key,r.scores[1].move])));
const expected={};
for (const r of estimates.results) {
  const question=library.byId.get(r.id);
  assert.equal(grade(question,r.code,0).actual,undefined);
  if (r.status==='stable') (expected[r.id]??={})[r.code]=[r.scores[0].unit,...r.scores.map(s=>s.value)];
}
assert.equal(practice.reviewMoves,estimates.results.length);
assert.deepEqual(published.estimates,expected);
const teacher={config:live.config,live:live.summary,feedback:estimates.summary,
  controls:[low,comparison].map(r=>({budgets:r.config.budgets,...r.summary.controls})),
  controlsMisses:[low,comparison].map(r=>r.results.filter(t=>t.grade.preserved===false).map(t=>{
    const [board,side]=t.key.split(' '),q=library.byId.get((side==='0'?'r':'b')+board);
    return {number:q.study.number,source:q.proof.source,move:t.scores.at(-1).move,status:t.status,...t.grade};
  }))};

function ordering(name,control,timed,reverse) {
  const {config,rows,summary}=load(name);
  assert.equal(config.packSha256,packSha256);assert.equal(config.engineSha256,cppSha);
  assert.deepEqual(config.teacher,control.config);
  assert.equal(config.reverse,reverse);
  assert.equal(timed?config.timeMs:config.nodes,timed?200:4096);
  assert.ok(!config.exchange && !config.graph && config.freshTable && config.threads===1);
  const matches=control.results.filter(t=>t.status==='stable');
  assert.equal(rows.length,matches.length);
  for (const [i,row] of rows.entries()) {
    const [board,side]=matches[i].key.split(' ');
    assert.equal(row.id,(side==='0'?'r':'b')+board);
    assert.equal(row.teacher,matches[i].scores[1].move);
    for (const arm of [row.baseline,row.ordered]) {
      const answer=grade(library.byId.get(row.id),arm.code,0);
      assert.ok(answer.actual!==undefined);
      assert.equal(answer.actual,arm.result);assert.equal(answer.verdict==='kept',arm.preserved);
    }
  }
  const totals=summary.all;
  assert.equal(totals.gained,count(rows,r=>!r.baseline.preserved && r.ordered.preserved));
  assert.equal(totals.lost,count(rows,r=>r.baseline.preserved && !r.ordered.preserved));
  for (const arm of ['baseline','ordered']) assert.equal(totals[arm].preserved,count(rows,r=>r[arm].preserved));
  return {...totals,reverse};
}
const paired={nodeCap:4096,timeMs:200,controlNodes:ordering('tb-ordering-small.json',low,false,false),
  deepNodes:ordering('tb-ordering-deep4096.json',comparison,false,false),
  timed:[1,2,3].map(n=>ordering(`tb-ordering-deep200-${n}.json`,comparison,true,n===2))};
const blind={};
let sequence;
for (const engine of ['cpp','js']) {
  const r=load(`tb-blind-${engine}.json`);
  assert.equal(r.engine,engine);assert.equal(r.packSha256,packSha256);
  assert.equal(r.engineSha256,engine==='cpp'?cppSha:hash(readFileSync('src/xiangqi/engine/chess-ai.js')));
  assert.ok(r.suite==='verified' && r.seed===1 && r.threads===1 && r.timeMs===200 && r.freshTable && !r.graph && !r.books && !r.exchange);
  const order=r.rows.map(row=>row.id);
  assert.deepEqual(new Set(order),ids);assert.equal(order.length,ids.size);
  if (sequence) assert.deepEqual(order,sequence);
  sequence=order;
  const result=summarize(r.rows.map(row=>grade(library.byId.get(row.id),row.code,row.elapsedMs)));
  for (const [k,v] of Object.entries(result)) assert.equal(r.summary[k],v);
  assert.equal(result.known,ids.size);
  blind[engine]={engineSha256:r.engineSha256,...r.summary};
}
blind.orderSha256=hash(sequence.join('\n'));
const sample={...coverage};
delete sample.perMaterial;
const report={store,mobile,studies,sample,teacher,paired,blind};
mkdirSync(dirname(out),{recursive:true});
writeFileSync(out,JSON.stringify(report,null,2)+'\n');
console.log(`已核对 ${tables.tables.length} 张表、${questions.length} 道题及全部对照报告，汇总见 ${out}`);
