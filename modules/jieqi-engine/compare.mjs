// Play identical deals twice, once per color. The child receives a filtered
// JQ1 position only. A fixed seed determines deals, not time-based search speed.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createGame, createOpenGame, initialRoles, NO_CAPTURE_LIMIT, playMove, restoreGame, saveGame } from './rules.ts';
import { MAX_DEPTH, positionForAI } from './ai/engine.ts';
import { nativeInput } from './ai/native.ts';
import { createAIGame, defaultAI } from './ai/match.ts';

const flag = process.argv[2];
const vs21 = flag === '--open-v21' || flag === '--hidden-v21';
const open = flag === '--open' || flag === '--open-v21';
const [pairs = 2, timeMs = 1000, seed = 20261222, jobs = 2] = process.argv.slice(open || vs21 ? 3 : 2).map(Number);
assert.ok([pairs, timeMs, seed, jobs].every(Number.isSafeInteger) && pairs > 0 && timeMs >= 1 && timeMs <= 60000 && jobs >= 1 && jobs <= 16);
const bin = process.platform === 'win32' ? 'jieqi-ai.exe' : 'jieqi-ai';
const local = dir => fileURLToPath(new URL(`${dir}/${bin}`, import.meta.url));
const current = process.env.JIEQI_CPP_EXE || ['build/release', 'build/release/Release'].map(local).find(existsSync);
const opponent = vs21 ? 'JIEQI_V21_EXE' : open ? 'JIEQI_V20_EXE' : 'JIEQI_V1_EXE';
const previous = process.env[opponent] || local(vs21 ? 'release/v2.1.0' : open ? 'release/v2.0.0' : 'release/v1.0.0');
assert.ok(current && existsSync(current) && existsSync(previous), `请指定 JIEQI_CPP_EXE 和 ${opponent} 或先构建本机版本`);
const decisions = [];
function search(game, latest) {
  const input = nativeInput(positionForAI(game), { timeMs, maxDepth: latest || open || vs21 ? MAX_DEPTH : 2 });
  return new Promise((resolve, reject) => {
    const child = execFile(latest ? current : previous, ['--analyze'], {
      timeout: timeMs + 3000, windowsHide: true, maxBuffer: 1024 * 1024,
    }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
    child.stdin.on('error', reject);
    child.stdin.end(input);
  });
}
async function match(index) {
  const side = index % 2 ? 'black' : 'red', id = seed + Math.floor(index / 2);
  let state = id;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  // V2.1 对照沿用实际人机发牌流程，保留原有 V2.0 实验的原始牌局生成方式。
  let game = vs21 ? createAIGame(open ? { ...defaultAI, open: true } : defaultAI, random)
    : (open ? createOpenGame : createGame)(random);
  const trace = [];
  // Every capture resets the clock. There can be at most 30 captures.
  while (!game.result && game.moves.length < (initialRoles.length * 2 + 1) * NO_CAPTURE_LIMIT) {
    const latest = game.turn === side;
    const { best, depth, nodes, elapsedMs, score, version, engineVersion, stats } = await search(game, latest);
    assert.equal(version === 2, latest || open || vs21, '请确认对战双方的版本');
    if (vs21) assert.equal(engineVersion, latest ? '2.2.0' : '2.1.0');
    if (open) {
      if (!vs21) assert.equal(!!engineVersion, latest, '全明对照需要使用归档 V2.0 作为对手');
      assert.equal(stats.chanceCuts, 0);
    }
    const next = playMove(game, best.from, best.to);
    assert.ok(next, `非法着法 ${JSON.stringify(best)}`);
    const hidden = game.board.filter(p => p?.hidden).length;
    if (latest) decisions.push({ depth, nodes, elapsedMs, hidden, score });
    if (process.env.JIEQI_TRACE) trace.push([best.from, best.to, depth, Math.round(score), Math.round(elapsedMs)]);
    game = next.game;
  }
  const saved = saveGame(game);
  assert.equal(saveGame(restoreGame(saved)), saved, '棋谱必须可复盘');
  const result = !game.result ? 'unfinished' : !game.result.winner ? 'draws' : game.result.winner === side ? 'wins' : 'losses';
  console.log(JSON.stringify({ seed: id, side, ...(vs21 ? { version: '2.2.0', opponent: '2.1.0' } : {}), open: game.open, plies: game.moves.length, result, reason: game.result?.reason,
    ...(trace.length ? { trace, deal: game.deal } : {}) }));
  return result;
}
let index = 0;
const totals = { wins: 0, draws: 0, losses: 0, unfinished: 0 };
await Promise.all(Array.from({ length: jobs }, async () => {
  while (index < pairs * 2) {
    const outcome = await match(index++);
    totals[outcome]++;
  }
}));
function stats(moves) {
  if (!moves.length) return null;
  const depths = {};
  for (const move of moves) depths[move.depth] = (depths[move.depth] ?? 0) + 1;
  const ms = moves.map(m => m.elapsedMs).sort((a, b) => a - b);
  const ordered = moves.map(m => m.depth).sort((a, b) => a - b);
  const median = values => (values[(values.length - 1) >> 1] + values[values.length >> 1]) / 2;
  return { moves: moves.length, depths, medianDepth: median(ordered), medianMs: Math.round(median(ms)), maxMs: Math.round(ms.at(-1)) };
}
console.log(JSON.stringify({ pairs, timeMs, seed, jobs, ...totals, total: stats(decisions),
  opening: stats(decisions.filter(m => m.hidden >= 20)), middle: stats(decisions.filter(m => m.hidden > 0 && m.hidden < 20)),
  revealed: stats(decisions.filter(m => !m.hidden)) }));
