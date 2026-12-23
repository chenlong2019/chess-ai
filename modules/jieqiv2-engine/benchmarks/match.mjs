import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { playMove, restoreGame, saveGame, NO_CAPTURE_LIMIT } from '../../jieqi-engine/rules.ts';
import { positionForAI } from '../../jieqi-engine/ai/probability.ts';
import { nativeInput as jq1 } from '../../jieqi-engine/ai/native.ts';
import { opening, results, round } from './series.mjs';
import { observe, nativeInput } from '../js/engine.ts';
import { batch } from './process.mjs';

const integer = (s, lo, hi) => {
  const n = Number(s);
  assert.ok(Number.isSafeInteger(n) && n >= lo && n <= hi, `参数不在 ${lo} 至 ${hi} 之间`);
  return n;
};
const options = { open: { type: 'boolean' }, trace: { type: 'boolean' } };
for (const key of ['a', 'b', 'seed', 'jobs', 'ms', 'iterations', 'pairs', 'exploration', 'risk', 'depth', 'qdepth',
  'prior-weight', 'baseline-prior-weight', 'baseline-exploration', 'search-seed', 'a-exe', 'b-exe']) {
  options[key] = { type: 'string' };
}
const { values } = parseArgs({ options });
const pairs = integer(values.pairs ?? 2, 1, 10000), jobs = integer(values.jobs ?? 2, 1, 16);
const seed = integer(values.seed ?? 20261222, 1, 0xffffffff - pairs);
assert.ok(!(values.iterations && values.ms), '每次实验只指定一种预算');
const iterations = values.ms ? 0 : integer(values.iterations ?? 128, 1, 10000000);
const ms = iterations ? 0 : integer(values.ms, 1, 60000);
const a = values.a ?? 'tactical', b = values.b ?? 'basic';
const budget = iterations ? ['--iterations', String(iterations)] : ['--ms', String(ms)];
function settings(name, tune) {
  if (name === 'legacy') {
    assert.ok(ms && !tune && !values['baseline-exploration'] && !values['baseline-prior-weight'] && !values['b-exe'],
      '旧引擎仅支持作为固定时间对手，请使用 --b legacy --ms N');
    return budget;
  }
  assert.ok(['tactical', 'basic', 'static'].includes(name), `未知策略 ${name}`);
  const args = [...budget];
  if (values['search-seed']) args.push('--seed', String(integer(values['search-seed'], 0, 0xffffffff)));
  if (name === 'basic') args.push('--basic');
  if (name === 'static') args.push('--local-depth', '0', '--quiescence', '0');
  if (tune) for (const [key, flag] of Object.entries({ depth: '--local-depth', qdepth: '--quiescence', exploration: '--exploration', risk: '--risk', 'prior-weight': '--prior-weight' })) {
    if (values[key] !== undefined) args.push(flag, values[key]);
  }
  if (!tune && values['baseline-prior-weight']) args.push('--prior-weight', values['baseline-prior-weight']);
  if (!tune && values['baseline-exploration']) args.push('--exploration', values['baseline-exploration']);
  return args;
}
const settingsA = settings(a, true), settingsB = settings(b, false);
const totals = [0, 1].map(() => ({ moves: 0, elapsed: 0, samples: 0, nodes: 0, branches: 0, simulations: 0,
  localNodes: 0, timeOverruns: 0, noSimulation: 0, illegal: 0 }));
const scores = [], versions = [];
async function match(index, workers) {
  const dealId = seed + Math.floor(index / 2);
  const side = index % 2 ? 'black' : 'red';
  let game = opening(dealId, values.open);
  const trace = [];
  while (!game.result && game.moves.length < 31 * NO_CAPTURE_LIMIT) {
    const who = Number(game.turn !== side);
    const legacy = who === 1 && b === 'legacy';
    const input = legacy ? jq1(positionForAI(game), { timeMs: ms }) : nativeInput(observe(game));
    const data = await workers[who].search(input);
    const stats = totals[who];
    if (legacy) assert.equal(data.engineVersion, '2.2.0');
    else assert.equal(data.engine, 'jieqiv2');
    const version = legacy ? data.engineVersion : data.version;
    assert.ok(version && (!versions[who] || versions[who] === version), '对局过程中引擎版本发生变化');
    versions[who] = version;
    if (iterations) assert.equal(data.simulations, iterations);
    const next = data.best && playMove(game, data.best.from, data.best.to);
    if (!next) ++stats.illegal;
    assert.ok(next, `非法着法 seed=${dealId} ply=${game.moves.length}`);
    ++stats.moves;
    for (const key of ['samples', 'simulations', 'nodes', 'branches', 'localNodes']) stats[key] += data[key] ?? 0;
    stats.elapsed += data.elapsedMs;
    stats.timeOverruns += Number(ms > 0 && data.elapsedMs > ms);
    stats.noSimulation += Number(!legacy && !data.simulations);
    if (values.trace) trace.push([data.simulations, data.nodes, data.depth, Number(data.elapsedMs.toFixed(3))]);
    game = next.game;
  }
  assert.ok(game.result);
  const record = saveGame(game);
  assert.equal(saveGame(restoreGame(record)), record);
  const { winner, reason } = game.result;
  const point = winner === null ? 0.5 : winner === side ? 1 : 0;
  scores[index] = point;
  console.log(JSON.stringify({ index, seed: dealId, side, point, winner, reason, plies: game.moves.length,
    ...(values.trace && { record: JSON.parse(record), trace }) }));
}
let index = 0;
await Promise.all(Array.from({ length: Math.min(jobs, 2 * pairs) }, async () => {
  const workers = [batch(settingsA, false, false, values['a-exe']), batch(settingsB, false, b === 'legacy', values['b-exe'])];
  try { while (index < 2 * pairs) await match(index++, workers); }
  finally { await Promise.all(workers.map(worker => worker.close())); }
}));
console.log(JSON.stringify({ pairs, seed, jobs, open: !!values.open, a, b, versions, settingsA, settingsB, ...results(scores),
  metrics: totals.map((t, i) => {
    const time = { moves: t.moves, meanMs: round(t.elapsed / t.moves), timeOverruns: t.timeOverruns, illegal: t.illegal };
    if (i === 1 && b === 'legacy') return { ...time, version: '2.2.0', meanSearchNodes: round(t.nodes / t.moves) };
    return { ...time, samplesPerMove: round(t.samples / t.moves), meanTreeNodes: round(t.nodes / t.moves),
      meanBranching: round(t.branches / t.nodes), simulationsPerSecond: round(t.simulations * 1000 / t.elapsed),
      meanLocalNodes: round(t.localNodes / t.moves), noSimulation: t.noSimulation };
  }) }));
