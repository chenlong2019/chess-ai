// Paired, single-thread control experiment. The same diagram is searched with
// and without an offline teacher move. The engine gets neither score nor label.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const {values}=parseArgs({options:{library:{type:'string'},controls:{type:'string'},engine:{type:'string'},out:{type:'string'},
  nodes:{type:'string'},'time-ms':{type:'string'},reverse:{type:'boolean'}}});
const base=resolve('modules/xiangqi-engine/build');
const exe=values.engine??process.env.CHESS_CPP_EXE??resolve(base,'release/chess-cpp'+(process.platform==='win32'?'.exe':''));
const timed=values['time-ms']!==undefined;
const budget=Number(timed?values['time-ms']:values.nodes??4096);
if ((timed && values.nodes!==undefined) || !Number.isSafeInteger(budget) || budget<(timed?50:128) || (timed && budget>60000))
  throw Error('请只指定一种对照预算，--time-ms 50..60000 或 --nodes N');
const pack=readFileSync(values.library??'src/xiangqi/endgame/positions.json');
const {proofs}=JSON.parse(pack);
const controls=JSON.parse(readFileSync(values.controls??resolve(base,'teacher-controls.json')));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
if (controls.inputSha256!==digest(pack)) throw Error('题库与教师对照报告不匹配，请对当前题库重新运行 --controls');
const rows=[],seen=new Set(),requests=[],order=[];
for (const {key,scores,status,grade} of controls.results) {
  if (!grade) throw Error('需要 --controls 对照报告，不能传入未解局面报告');
  if (status!=='stable') continue;
  const [board,side,origin,first,moves]=key.split(' ');
  assert.equal(`${board} ${side} ${board} ${side} -`,key);
  assert.equal(board,origin);assert.equal(first,side);assert.equal(moves,'-');
  assert.match(side,/^[01]$/);
  const id=(side==='0'?'r':'b')+board, answer=proofs[id], teacher=scores[1].move;
  assert.ok(answer?.complete && !seen.has(id));
  seen.add(id);
  assert.match(teacher,/^[0-8]\d[0-8]\d$/);
  assert.equal(scores[0].move,teacher);
  assert.equal(grade.target,answer.outcome);
  assert.equal(grade.achieved,answer.moves[teacher]);
  const index=rows.length;
  rows.push({id,teacher,target:answer.outcome,teacherPreserved:grade.preserved});
  for (const arm of (index%2!==Number(!!values.reverse)?['ordered','baseline']:['baseline','ordered'])) {
    const query=[String(requests.length),'search',board,side==='0'?'red':'black','32',String(timed?budget:1000),'1',
      '--no-root-graph','--no-exchange-probe','--fresh-table'];
    if (!timed) query.push('--nodes',String(budget));
    if (arm==='ordered') query.push('--endgame-hint',teacher);
    order.push({index,arm});
    requests.push(query.join('\t'));
  }
}
if (!requests.length) throw Error('没有满足稳定条件的对照题');
const output=execFileSync(exe,['serve'],{input:requests.join('\n')+'\n',encoding:'utf8',windowsHide:true,
  env:{...process.env,CHESS_CPP_STABLE_ROOT:'1'},maxBuffer:8*1024*1024}).trim().split(/\r?\n/);
assert.equal(output.length,requests.length);
for (const [i,line] of output.entries()) {
  const match=/^bestmove ([0-8]\d[0-8]\d) score (-?\d+) depth (\d+) nodes (\d+) ms (\d+) threads 1(?: proven [01])?$/.exec(line);
  assert.ok(match,line);
  const {index,arm}=order[i],row=rows[index], code=match[1];
  const result=proofs[row.id].moves[code];
  assert.ok(Number.isInteger(result));
  assert.ok(timed || +match[4]<=budget,line);
  row[arm]={code,score:+match[2],depth:+match[3],nodes:+match[4],ms:+match[5],result,preserved:result===row.target};
}
function summarize(cases) {
  function arm(name) {
    const sum=k=>cases.reduce((n,r)=>n+r[name][k],0);
    return {preserved:sum('preserved'),nodes:sum('nodes'),ms:sum('ms'),depthSum:sum('depth')};
  }
  const count=predicate=>cases.filter(predicate).length;
  return {positions:cases.length,baseline:arm('baseline'),ordered:arm('ordered'),teacher:count(r=>r.teacherPreserved),
    movesChanged:count(r=>r.baseline.code!==r.ordered.code),chosenTeacher:count(r=>r.ordered.code===r.teacher),
    gained:count(r=>!r.baseline.preserved && r.ordered.preserved),lost:count(r=>r.baseline.preserved && !r.ordered.preserved)};
}
const summary={all:summarize(rows),wins:summarize(rows.filter(r=>r.target===1)),draws:summarize(rows.filter(r=>r.target===0))};
const config={teacher:controls.config,engineSha256:digest(readFileSync(exe)),packSha256:digest(pack),
  ...(timed?{timeMs:budget}:{nodes:budget}),reverse:!!values.reverse,threads:1,exchange:false,graph:false,freshTable:true};
if (values.out) writeFileSync(values.out,JSON.stringify({config,summary,rows},null,2)+'\n');
console.log(JSON.stringify({config,summary},null,2));
