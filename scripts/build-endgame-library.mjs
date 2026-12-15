import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { afterMove, compactStudy, createLibrary, indexStudies, opposite, readBoard, referenceOutcome } from '../src/xiangqi/endgame/library.ts';
import { inspectHintPosition } from '../src/xiangqi/engine/chess-ai.js';

const {values} = parseArgs({options:{file:{type:'string'}, 'solve-ms':{type:'string', default:'5000'},
  'extra-ms':{type:'string',default:'500'}, out:{type:'string'}}});
const file = values.file ?? process.env.CBL_ENDGAME_FILE;
const ms = Number(values['solve-ms']);
const extra = Number(values['extra-ms']);
if (!file || [ms,extra].some(n=>!Number.isInteger(n) || n < 0 || n > 60000)) {
  throw Error('npm run endgame:build -- --file <残局.cbl> [--solve-ms 0..60000] [--extra-ms 0..60000] [--out <library.json>]');
}
const builtin = fileURLToPath(new URL('../src/xiangqi/endgame/positions.json', import.meta.url));
const output = resolve(values.out ?? builtin);
const samePath = (a,b)=>process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (samePath(output,resolve(file))) throw Error('输出路径不能覆盖原始 CBL 文件');
if (samePath(output,builtin) && !ms) throw Error('跳过求解时请用 --out 指定其他文件，以免清除内置验证结果');
const exe = process.env.CHESS_ENDGAME_EXE ?? fileURLToPath(new URL(
  '../modules/xiangqi-engine/build/release/chess-endgame' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
if (ms && !existsSync(exe)) throw Error('请先运行 npm run engine:build，或使用 --solve-ms 0 跳过精确验证');

// Resolve the same extensionless imports as Metro, only while loading the existing CBL decoder.
const resolver = registerHooks({resolve(s, context, next) {
  if (s.startsWith('.') && context.parentURL) {
    for (const ext of ['.ts','.js']) if (existsSync(new URL(s + ext, context.parentURL))) return next(s + ext, context);
  }
  return next(s, context);
}});
const {decodeCbl} = await import('../src/xiangqi/cbl.ts');
resolver.deregister();
const bytes = readFileSync(file);
const {games, title, sections = 0} = decodeCbl(bytes);
const studies = games.flatMap(({body,plies}, i) => plies ? [compactStudy(JSON.parse(body), i + 1)] : []);
if (!studies.length) throw Error('没有带参考着法的残局');
const pack = {version:1, name:title, sha256:createHash('sha256').update(bytes).digest('hex'), studies};
const library = createLibrary(pack);
const small = new Map();
const five = new Map();
const index = indexStudies(studies, (id, number, line, ply) => {
  if (!ply || library.byId.has(id) || small.has(id) || five.has(id)) return;
  const count = id.slice(1).replace(/[0/]/g,'').length;
  if (count <= 4) small.set(id, {number, line, ply});
  if (count === 5 && extra) five.set(id, {number, line, ply});
});
const proofs = {};

async function verify() {
  // Keep the solved graph alive across all replies to the same root. Never use
  // a heuristic evaluation, a timeout, or the book result as a proof.
  const child = spawn(exe, [], {windowsHide:true, stdio:['pipe','pipe','inherit']});
  const done = new Promise(resolve=>{
    child.on('error',e=>resolve(e.message));
    child.on('close',code=>resolve(code === 0 ? null : `求解器退出码 ${code}`));
  });
  child.stdin.on('error',()=>child.kill());
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function solve(setup, turn, budget, previous, code) {
    const first = previous ? opposite(turn) : turn;
    child.stdin.write([setup, +(turn === 'black'), budget, previous ?? setup, +(first === 'black'), code ?? '-'].join(' ') + '\n');
    const {value} = await lines.next();
    if (value === 'limit') return null;
    const result = /^ok (none|[0-8]\d[0-8]\d) (-?\d+) \d+ \d+ \d+ [01]$/.exec(value);
    if (!result) throw Error('求解器返回异常 ' + value);
    return {best:result[1], outcome:Math.sign(Number(result[2]))};
  }
  try {
    const starts = library.problems.filter(p => p.pieces <= 5).map(p => p.id);
    const material = id=>id.slice(1).replace(/[0/]/g,'').split('').sort().join('');
    // Keep comparable diagrams together for reuse of a solved graph. A
    // timeout on any reply disqualifies a derived question immediately.
    const extras = [...five.keys()].sort((a,b)=>material(a).localeCompare(material(b),'en'));
    let visited = 0;
    for (const id of [...starts, ...small.keys(), ...extras]) {
      const source = small.get(id) ?? five.get(id);
      const budget = five.has(id) ? extra : ms;
      if (five.has(id) && ++visited%100 === 0) console.log(`Five-piece diagrams ${visited}/${extras.length}, results ${Object.keys(proofs).length}`);
      const study = library.byId.get(id)?.study;
      const setup = id.slice(1), turn = id[0] === 'r' ? 'red' : 'black';
      const number = source?.number ?? study.number;
      const legal = inspectHintPosition(readBoard(setup), turn === 'red').moves;
      if (source && legal.length < 2) continue;
      const root = await solve(setup, turn, budget);
      if (!root) { if (!source) console.log(`#${number} limit`); continue; }
      if (source && root.outcome < 0) continue;
      const moves = {};
      for (const {fx,fy,tx,ty,capture} of legal) {
        const code = `${fx}${fy}${tx}${ty}`;
        // A capture resets both the no-capture clock and repetition history.
        const reply = await solve(afterMove(setup, code), opposite(turn), budget, capture ? undefined : setup, capture ? undefined : code);
        if (reply) moves[code] = -reply.outcome || 0;
        else if (source) break;
      }
      if (moves[root.best] === undefined) { if (!source) console.log(`#${number} unconfirmed best`); continue; }
      if (moves[root.best] !== root.outcome || Math.max(...Object.values(moves)) !== root.outcome) {
        throw Error(`第 ${number} 局的根结果与逐着验证不一致`);
      }
      if (study && referenceOutcome(study) !== undefined && root.outcome !== referenceOutcome(study)) {
        console.warn(`第 ${number} 局的原谱标注与求解结果不符`);
      }
      const complete = Object.keys(moves).length === legal.length;
      if (source && (!complete || !Object.values(moves).some(value => value < root.outcome))) continue;
      proofs[id] = {...root, moves, complete, source};
      if (!source) console.log(`#${number} ${root.outcome} ${Object.keys(moves).length}/${legal.length}`);
    }
  } finally {
    child.stdin.end();
    await lines.return();
    const problem = await done;
    if (problem) throw Error(problem);
  }
}
if (ms) await verify();
// One JSON row per study, with no original commentary, author names or local paths.
const header = ['version','name','sha256'].map(key=>`"${key}":${JSON.stringify(pack[key])}`).join(',');
const rows = studies.map(s => JSON.stringify(s)).join(',\n');
const solved = Object.entries(proofs).map(([id,value])=>`${JSON.stringify(id)}:${JSON.stringify(value)}`).join(',\n');
const json = `{${header},"studies":[\n${rows}\n],"proofs":{\n${solved}\n}}\n`;
const verifiedTests = createLibrary(JSON.parse(json)).verified.length;
if (samePath(output,builtin) && !verifiedTests) throw Error('没有可判分的精确题，请用 --out 先检查生成结果');
const temp = output + `.${process.pid}.tmp`;
writeFileSync(temp, json, {flag:'wx'});
renameSync(temp,output);
console.log(JSON.stringify({output, sections, diagrams:games.length - studies.length, studies:studies.length,
  problems:library.problems.length, positions:index.total, withMoves:index.positions.size, plies:index.plies,
  pairs:index.pairs, solved:Object.values(proofs).filter(p => !p.source).length,
  verifiedTests, bytes:Buffer.byteLength(json)}));
