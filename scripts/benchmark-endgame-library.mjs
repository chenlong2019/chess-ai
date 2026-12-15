import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createLibrary, readBoard } from '../src/xiangqi/endgame/library.ts';
import { grade, poolFor, selectQuestions, summarize } from '../src/xiangqi/endgame/training.ts';
import { chineseChessAI, inspectHintPosition, moveToString } from '../src/xiangqi/engine/chess-ai.js';

const {values} = parseArgs({options:{engine:{type:'string',default:'js'}, suite:{type:'string',default:'verified'},
  count:{type:'string',default:'10'}, seed:{type:'string',default:'1'}, 'time-ms':{type:'string',default:'200'},
  out:{type:'string'}, library:{type:'string'}}});
const {engine,suite} = values;
const count = Number(values.count), seed = Number(values.seed), timeMs = Number(values['time-ms']);
if (!['js','cpp'].includes(engine) || !['verified','book','win','draw'].includes(suite) ||
    !Number.isSafeInteger(count) || count < 1 || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
    !Number.isInteger(timeMs) || timeMs < 50 || timeMs > 60000) {
  throw Error('npm run endgame:test -- --engine js|cpp --suite verified|book|win|draw --count N --seed N --time-ms 50..60000 [--out report.json]');
}
const bytes = readFileSync(values.library ?? new URL('../src/xiangqi/endgame/positions.json', import.meta.url));
const pack = JSON.parse(bytes);
const library = createLibrary(pack);
const questions = selectQuestions(poolFor(library, suite), count, seed);
if (!questions.length) throw Error('当前题组为空，请检查题库或改用 --suite book');
const exe = process.env.CHESS_CPP_EXE ?? fileURLToPath(new URL(
  '../modules/xiangqi-engine/build/release/chess-cpp' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
if (engine === 'cpp' && !existsSync(exe)) throw Error('请先运行 npm run engine:build');

// Accept only the diagram, side and budget. No answer reference, opening book,
// network, local lookup, tablebase or five-to-four-piece exchange oracle.
function search(setup, turn, board) {
  if (engine === 'cpp') {
    const result = execFileSync(exe, ['search',setup,turn,'32',String(timeMs),'1','--no-root-graph','--no-exchange-probe','--fresh-table'],
      {encoding:'utf8', windowsHide:true, timeout:timeMs + 10000, env:{...process.env, CHESS_CPP_STABLE_ROOT:'1'}});
    const match = /^bestmove ([0-8]\d[0-8]\d) score (-?\d+) depth (\d+) nodes (\d+) ms (\d+)/.exec(result);
    if (!match) throw Error('无法解析引擎结果 ' + result);
    return {code:match[1], score:+match[2], depth:+match[3], nodes:+match[4], elapsedMs:+match[5]};
  }
  const start = performance.now();
  const move = chineseChessAI(board, turn === 'red', {maxDepth:32,timeLimit:timeMs,book:false,blindTest:true,
    nullMove:true,softTimeLimit:4200,aspiration:timeMs>=3000});
  if (!move || move.book) throw Error('JS 未返回独立搜索结果');
  return {code:`${move.fx}${move.fy}${move.tx}${move.ty}`,score:move.score,depth:move.depth,
    nodes:move.finalindex,elapsedMs:Math.round(performance.now() - start)};
}

const rows = questions.map(question => {
  const {turn, setup, number} = question.study;
  const board = readBoard(setup);
  const result = search(setup, turn, board);
  const move = inspectHintPosition(board, turn === 'red').moves.find(m => `${m.fx}${m.fy}${m.tx}${m.ty}` === result.code);
  if (!move) throw Error(`第 ${number} 局返回了不合法着法 ${result.code}`);
  return {number, turn, setup, name:moveToString(move), ...result, ...grade(question, result.code, result.elapsedMs),
    source:question.proof?.source, recorded:question.firstMoves, provenBest:question.proof?.best};
});
const summary = {...summarize(rows), averageDepth:+(rows.reduce((total,r) => total + r.depth,0) / rows.length).toFixed(2),
  nodes:rows.reduce((total,r) => total + r.nodes,0)};
const report = {version:1, library:pack.name, sha256:pack.sha256, packSha256:createHash('sha256').update(bytes).digest('hex'),
  engineSha256:createHash('sha256').update(readFileSync(engine==='cpp'?exe:new URL('../src/xiangqi/engine/chess-ai.js',import.meta.url))).digest('hex'),
  sourceGames:new Set(questions.map(p=>p.study.number)).size, distinctDiagrams:new Set(questions.map(p=>p.symmetryKey)).size,
  engine, suite, seed, timeMs, threads:1,
  books:false, graph:false, exchange:false, freshTable:true, summary, rows};
if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(values.out ? {...report, rows:undefined, output:values.out} : report, null, 2));
