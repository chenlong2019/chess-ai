import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { playMove, saveGame } from '../../jieqi-engine/rules.ts';
import { kinds } from '../../jieqi-engine/ai/probability.ts';
import { observe, nativeInput } from '../js/engine.ts';
import { opening, results, round } from './series.mjs';
import { executable } from './process.mjs';

/** Offline only. Reconstruct both players' views after every move using two separate referees. */
export function replay(record, seed) {
  const input = [Number(!!record.open), ...record.deal.map(k => kinds.indexOf(k)), record.moves.length, ...record.moves.flat()];
  const rows = execFileSync(executable('jq2-bench'), ['--replay'], {
    input: input.join(' ') + '\n', encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout: 30000,
  }).trimEnd().split(/\r?\n/);
  assert.equal(rows.length, 2 * (record.moves.length + 1));
  let game = opening(seed, !!record.open);
  assert.deepEqual(game.deal, record.deal, `发牌与种子 ${seed} 不符`);
  let line = 0;
  for (let ply = 0; ply <= record.moves.length; ++ply) {
    for (const viewer of ['red', 'black']) {
      assert.equal(rows[line++], nativeInput(observe(game, viewer)).trimEnd(), `seed=${seed} ply=${ply} viewer=${viewer}`);
    }
    const move = record.moves[ply];
    if (move) {
      const next = playMove(game, ...move);
      assert.ok(next, `非法着法 seed=${seed} ply=${ply}`);
      game = next.game;
    }
  }
  assert.deepEqual(JSON.parse(saveGame(game)), record);
  return game;
}

export function verifiedSeries(path) {
  const entries = readFileSync(path, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const summary = entries.pop();
  const { pairs, seed, open, metrics, settingsA } = summary;
  assert.ok(Number.isInteger(pairs) && pairs > 0 && entries.length === 2 * pairs);
  assert.ok(Number.isSafeInteger(seed) && seed > 0 && seed + pairs <= 0xffffffff);
  assert.equal(typeof open, 'boolean');
  assert.ok(['--iterations', '--ms'].includes(settingsA[0]));
  const limit = Number(settingsA[1]);
  assert.ok(Number.isSafeInteger(limit) && limit > 0);
  const iterations = settingsA[0] === '--iterations' ? limit : 0;
  assert.ok(summary.b !== 'legacy' || !iterations);
  if (summary.versions) {
    assert.equal(summary.versions.length, 2);
    for (const version of summary.versions) assert.match(version, /^\d+\.\d+\.\d+$/);
    if (summary.b === 'legacy') assert.equal(summary.versions[1], metrics[1].version);
  }
  const overruns = [0, 0], boundary = [0, 0], empty = [0, 0];
  const plies = [0, 0], points = [], durations = [0, 0], visits = [0, 0];
  assert.deepEqual(summary.settingsB.slice(0, 2), settingsA.slice(0, 2));
  for (const [i, item] of entries.sort((a, b) => a.index - b.index).entries()) {
    assert.ok(item.record && item.trace, '请使用 --trace 生成可验证棋谱');
    assert.equal(item.index, i);
    assert.equal(item.side, i % 2 ? 'black' : 'red');
    assert.equal(item.seed, seed + Math.floor(i / 2));
    assert.equal(!!item.record.open, open);
    const game = replay(item.record, item.seed);
    assert.deepEqual(game.result, { winner: item.winner, reason: item.reason });
    assert.equal(item.plies, game.moves.length);
    assert.equal(item.trace.length, item.plies);
    for (const [ply, [simulations, nodes, depth, ms]] of item.trace.entries()) {
      const player = (i + ply) % 2;
      ++plies[player];
      if (iterations) assert.equal(simulations, iterations);
      if (player === 1 && summary.b === 'legacy') assert.equal(simulations, null);
      else assert.ok(Number.isInteger(simulations) && simulations >= 0);
      if (!iterations) {
        overruns[player] += Number(ms > limit);
        // Each logged time was rounded to 0.001 ms. Exactly-on-limit values can fall on either side.
        boundary[player] += Number(ms === limit);
      }
      empty[player] += Number(simulations === 0);
      durations[player] += ms;
      visits[player] += nodes;
      assert.ok(Number.isInteger(nodes) && nodes >= 0 && Number.isInteger(depth) && depth >= 0 && Number.isFinite(ms) && ms >= 0);
    }
    const score = !game.result.winner ? 0.5 : Number(item.side === game.result.winner);
    assert.equal(item.point, score);
    points.push(score);
  }
  assert.deepEqual(plies, metrics.map(m => m.moves));
  for (const [i, m] of metrics.entries()) {
    assert.equal(m.illegal, 0);
    assert.ok(Number.isInteger(m.timeOverruns) && m.timeOverruns >= overruns[i] &&
      m.timeOverruns <= overruns[i] + boundary[i], `选手 ${i} 的超时次数与棋谱不一致`);
    if (i !== 1 || summary.b !== 'legacy') assert.equal(m.noSimulation, empty[i]);
    assert.ok(Math.abs(m.meanMs - durations[i] / plies[i]) <= 0.0011);
    assert.ok(Math.abs((m.meanTreeNodes ?? m.meanSearchNodes) - visits[i] / plies[i]) <= 0.00051);
  }
  const scores = results(points);
  for (const [key, value] of Object.entries(scores)) assert.deepEqual(summary[key], value);
  const moves = plies[0] + plies[1];
  const report = { path, pairs, moves, views: 2 * (moves + 2 * pairs), timeOverruns: metrics.map(m => m.timeOverruns), ...scores };
  return { report, entries, summary };
}

export function verify(path) {
  return verifiedSeries(path).report;
}

// Pool scores by opening, never by averaging aggregate confidence intervals.
export function combine(paths) {
  assert.ok(paths.length >= 2, '合并统计需要至少两份逐手记录');
  const deals = new Set(), points = [], runs = [];
  const plies = [0, 0], elapsed = [0, 0], longestMs = [0, 0], timeOverruns = [0, 0];
  let config;
  for (const path of paths) {
    const { report, entries, summary } = verifiedSeries(path);
    const { a, b, versions, open, settingsA, settingsB } = summary;
    assert.ok(versions, '合并统计需要引擎版本记录');
    const options = { a, b, versions, open, settingsA, settingsB };
    config ??= options;
    assert.deepEqual(options, config, '引擎版本、开局模式和策略参数必须相同');
    runs.push(report);
    for (let i = 0; i < 2; ++i) timeOverruns[i] += report.timeOverruns[i];
    for (const game of entries) {
      if (game.index % 2 === 0) {
        const key = game.record.deal.join(',');
        assert.ok(!deals.has(key), `开局重复，种子 ${game.seed}`);
        deals.add(key);
      }
      points.push(game.point);
      for (const [ply, row] of game.trace.entries()) {
        const player = (game.index + ply) % 2;
        ++plies[player];
        elapsed[player] += row[3];
        longestMs[player] = Math.max(longestMs[player], row[3]);
      }
    }
  }
  const moves = plies[0] + plies[1];
  return { ...config, runs, pairs: deals.size, moves, views: 2 * (moves + points.length), plies,
    meanMs: elapsed.map((ms, i) => round(ms / plies[i])), longestMs, timeOverruns, ...results(points) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  assert.ok(args.length, '用法 node benchmarks/verify.mjs [--combine] <trace.jsonl> [...]');
  if (args[0] === '--combine') console.log(JSON.stringify(combine(args.slice(1)), null, 2));
  else for (const path of args) console.log(JSON.stringify(verify(path)));
}
