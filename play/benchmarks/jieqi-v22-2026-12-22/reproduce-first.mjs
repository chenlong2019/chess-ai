// Same deal and same engine on both sides. Change only who moves first.
// The production game remains red-to-move. This script requires the native binaries.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as rules from '../../../modules/jieqi-engine/release/v2.1.0/jieqi.mjs';

const out = new URL('first.jsonl', import.meta.url);
const binary = v => fileURLToPath(new URL(`../../../modules/jieqi-engine/release/v${v}/jieqi-ai${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url));
const engines = { '2.1.0': process.env.JIEQI_V21_EXE || binary('2.1.0'), '2.2.0': process.env.JIEQI_V22_EXE || binary('2.2.0') };
const jobs = Number(process.argv[2] ?? 4);
assert.ok(Number.isInteger(jobs) && jobs > 0 && jobs <= 16);
const configs = [];
for (let seed = 681053; seed <= 681180; ++seed) {
  for (const version of Object.keys(engines)) for (const turn of ['red', 'black']) configs.push({ seed, version, turn });
}

async function run({ seed, version, turn }) {
  let state = seed;
  const start = rules.createAIGame({ ...rules.defaultAI, open: true }, () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32));
  let g = { ...start, turn, keys: [turn + start.keys[0].slice(-90)] };
  function analyze(game) {
    const input = rules.nativeInput(rules.positionForAI(game), { maxDepth: 3, timeMs: 30000 });
    return new Promise((resolve, reject) => {
      const child = execFile(engines[version], ['--analyze'], { windowsHide: true, timeout: 35000 }, (err, stdout) => {
        if (err) return reject(err);
        try {
          const r = JSON.parse(stdout);
          assert.equal(r.engineVersion, version);
          assert.ok(r.complete && !r.stats.chanceCuts && (r.depth === 3 || r.elapsedMs < 29990));
          resolve(r);
        } catch (error) { reject(error); }
      });
      child.stdin.on('error', reject);
      child.stdin.end(input);
    });
  }
  const invert = p => p === p.toUpperCase() ? p.toLowerCase() : p.toUpperCase();
  const rotated = { ...g, turn: rules.opposite(turn), board: g.board.slice().reverse().map(p => p && { ...p, side: rules.opposite(p.side) }),
    keys: [rules.opposite(turn) + [...g.keys[0].slice(-90)].reverse().map(invert).join('')] };
  const first = await analyze(g), mirror = await analyze(rotated);
  assert.equal(first.candidates.length, mirror.candidates.length);
  for (const c of first.candidates) {
    const other = mirror.candidates.find(m => m.from === 89 - c.from && m.to === 89 - c.to);
    assert.ok(other && Math.abs(other.score - c.score) < 1e-7, `换色评分不一致 ${version} ${seed} ${turn} ${c.from}-${c.to}`);
  }
  const moves = [];
  while (!g.result) {
    const { best } = moves.length ? await analyze(g) : first;
    moves.push([best.from, best.to]);
    g = rules.playMove(g, best.from, best.to).game;
  }
  return { seed, version, turn, compared: first.candidates.length, moves, ...g.result };
}

const games = [];
let next = 0, done = 0;
async function worker() {
  while (next < configs.length) {
    const index = next++;
    try { games[index] = await run(configs[index]); }
    catch (error) { next = configs.length; throw error; }
    if (++done % 64 === 0) console.log(`已重算 ${done}/${configs.length} 盘`);
  }
}
await Promise.all(Array.from({ length: jobs }, worker));
const data = games.map(g => JSON.stringify(g)).join('\n') + '\n';
if (process.argv.includes('--write')) writeFileSync(out, data);
else assert.ok(data === readFileSync(out, 'utf8').replaceAll('\r\n', '\n'), '重算结果与存档不一致');
console.log(`已核对 ${games.length} 盘共 ${games.reduce((n, g) => n + g.moves.length, 0)} 手及全部开局候选的旋转换色分数。`);
