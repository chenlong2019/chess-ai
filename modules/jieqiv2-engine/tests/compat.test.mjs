import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  createGame, createOpenGame, createPublicGame, endGame, initialRoles, legalTargets, playMove,
  publicReveals, replayPublicMove, restoreGame, revealsForViewer,
} from '../../jieqi-engine/rules.ts';
import { capturedKinds, rookUnderCannon } from '../../jieqi-engine/tests/rookSafety.mjs';
import { analyze, belief, nativeInput, observe, think } from '../js/engine.ts';
import * as original from '../../jieqi-engine/release/jieqiv2/v1.0.0/jieqiv2.mjs';
import { batch, executable } from '../benchmarks/process.mjs';

function run(input, ...args) {
  const result = spawnSync(executable(), args, { input, encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const key = ({ from, to }) => from * 90 + to;
const stable = ({ elapsedMs, ...r }) => r;
const sorted = items => items.map(key).sort((a, b) => a - b);
function legal(g) {
  return g.board.flatMap((_, from) => legalTargets(g, from).map(to => ({ from, to })));
}

test('cooperative JS preserves the v1.0.0 search across slices and can be cancelled between simulations', async () => {
  const data = ({ elapsedMs, profile, version, ...report }) => report;
  for (const game of [createGame(), createOpenGame(() => 0), rookUnderCannon('pawn')]) {
    const view = observe(game);
    const options = { iterations: 128, seed: 244 };
    const expected = data(original.analyze(view, options));
    assert.deepEqual(data(analyze(view, options)), expected);
    assert.deepEqual(data(await think(view, options)), expected);
  }
  let cancelled = false;
  const active = think(observe(createGame()), { timeMs: 1000, cancelled: () => cancelled });
  cancelled = true;
  assert.equal(await active, null);
});

test('named C++ profiles match the three original command-line policies with a fixed seed', () => {
  const input = nativeInput(observe(createGame()));
  const args = ['--analyze', '--iterations', '256', '--seed', '921'];
  for (const [name, flags] of [['basic', ['--basic']], ['static', ['--local-depth', '0', '--quiescence', '0']], ['tactical', []]]) {
    const report = run(input, ...args, '--profile', name);
    assert.equal(report.profile, name);
    assert.deepEqual(stable(report), stable(run(input, ...args, ...flags)));
  }
});

test('JQ2 never reads the deal, undo chain or a private capture belonging to another player', () => {
  const hidden = () => { throw Error('unavailable information'); };
  const a = createGame(() => 0.999), b = createGame(() => 0);
  Object.defineProperty(a, 'deal', { get: hidden });
  assert.equal(nativeInput(observe(a)), nativeInput(observe(b)));
  const options = { seed: 392, iterations: 120 };
  assert.deepEqual(stable(analyze(observe(a), options)), stable(analyze(observe(b), options)));
  const d = [...initialRoles, ...initialRoles];
  const first = restoreGame(JSON.stringify({ deal: d, moves: [[64, 1]] }));
  [d[0], d[1]] = [d[1], d[0]];
  const alt = restoreGame(JSON.stringify({ deal: d, moves: [[64, 1]] }));
  assert.notEqual(nativeInput(observe(first, 'red')), nativeInput(observe(alt, 'red')));
  Object.defineProperty(first.moves[0].captured, 'kind', { get: hidden });
  Object.defineProperty(first.moves[0], 'before', { get: hidden });
  const x = observe(first), y = observe(alt);
  assert.equal(x.faces[1], null);
  assert.deepEqual(x, y);
  assert.equal(nativeInput(x), nativeInput(y));
  assert.deepEqual(stable(analyze(x, options)), stable(analyze(y, options)));
  const args = ['--analyze', '--iterations', '120', '--seed', '392'];
  assert.deepEqual(stable(run(nativeInput(x), ...args)), stable(run(nativeInput(y), ...args)));
  const privateObs = observe(alt, 'red');
  assert.equal(belief(privateObs).black.ids.length, 14);
  assert.equal(belief(y).black.ids.length, 15);
  assert.equal(observe(endGame(alt, 'resign'), 'black').faces[1], 'rook');
  assert.equal(observe(endGame(alt, 'resign'), 'black').faces[0], null);
  assert.equal(run(nativeInput(observe(endGame(alt, 'resign')))), null);
  assert.throws(() => analyze(privateObs, options));
  const publicMove = revealsForViewer(publicReveals(alt.moves[0]), false);
  const publicGame = replayPublicMove(createPublicGame(), 64, 1, publicMove);
  assert.deepEqual(observe(publicGame), y);
});

test('C++ and the existing TypeScript referee agree on every legal candidate in covered and face-up games', async t => {
  const process = batch(['--ms', '0'], true);
  t.after(() => process.close());
  let seed = 158911, count = 0, moves = 0;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let index = 0; index < 20; ++index) {
    let g = (index % 3 ? createGame : createOpenGame)(random);
    for (let ply = 0; ply < 100; ++ply) {
      const o = observe(g), choices = legal(g);
      const report = await process.search(nativeInput(o));
      assert.deepEqual(sorted(report.candidates), sorted(choices));
      assert.equal(report.simulations, 0);
      assert.equal(report.best === null, !!g.result);
      ++count;
      moves += choices.length;
      if (g.result) break;
      assert.ok(choices.some(c => key(c) === key(report.best)));
      if (ply % 20 === 0) {
        const js = analyze(o, { iterations: 32, seed });
        assert.deepEqual(sorted(js.candidates), sorted(choices));
        assert.ok(choices.some(c => key(c) === key(js.best)));
      }
      const captures = choices.filter(m => g.board[m.to]);
      const preferred = captures.length && random() < 0.4 ? captures : choices;
      const m = preferred[Math.floor(random() * preferred.length)];
      g = playMove(g, m.from, m.to).game;
    }
  }
  assert.ok(count > 800 && moves > 12000);
  t.diagnostic(`${count} positions, ${moves} moves`);
});

test('three versions of the rook-under-cannon position choose the horse, including the short budget', async t => {
  const engines = [256, 1500].map(n => batch(['--iterations', String(n)], true));
  t.after(() => Promise.all(engines.map(e => e.close())));
  for (const taken of capturedKinds) {
    const g = rookUnderCannon(taken), o = observe(g);
    for (const engine of engines) {
      const report = await engine.search(nativeInput(o));
      assert.deepEqual(report.best, { from: 49, to: 51 }, `${taken} ${report.simulations}`);
      assert.ok(report.localNodes > 0 && report.quietNodes > 0);
      assert.ok(report.candidates.some(c => c.from === 49 && c.to === 47));
    }
  }
});

test('JS and C++ stop at an immediate mate, reject malformed observations and return legal cancellation fallback', () => {
  const o = observe(createGame());
  const input = nativeInput(o);
  for (const bad of ['JQ1 1000', input.slice(0, 36), input.trim() + ' SECRET', input.replace('JQ2 15', 'JQ2 31'),
    input.replace(' 0 -1 1 -1', ' 0 -1 0 -1')]) {
    const result = spawnSync(executable(), ['--ms', '0'], { input: bad, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 1, bad);
  }
  const stopped = analyze(o, { cancelled: () => true });
  assert.equal(stopped.simulations, 0);
  assert.ok(legalTargets(o, stopped.best.from).includes(stopped.best.to));
  const d = ['rook', 'horse', 'pawn', 'advisor', 'pawn', 'rook', 'pawn', 'horse', 'elephant', 'elephant', 'advisor', 'cannon', 'cannon', 'pawn', 'pawn',
    'rook', 'cannon', 'advisor', 'elephant', 'rook', 'advisor', 'horse', 'elephant', 'pawn', 'pawn', 'horse', 'cannon', 'pawn', 'pawn', 'pawn'];
  const g = restoreGame(JSON.stringify({deal:d, moves:[[70,7],[31,40],[84,76],[40,44],[7,8],[44,89],[64,1]]}));
  const obs = observe(g);
  for(const best of [analyze(obs, {iterations:128}).best, run(nativeInput(obs),'--iterations','128')]) {
    const finished = playMove(g,best.from,best.to).game;
    assert.equal(finished.result?.winner,'black');
    assert.equal(analyze(observe(finished),{iterations:32}).best,null);
    assert.equal(run(nativeInput(observe(finished))),null);
  }
});
