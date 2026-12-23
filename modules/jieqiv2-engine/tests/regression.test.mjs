import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  afterLegalMove, createPublicGame, endGame, legalTargets, opposite, playMove, publicReveals,
  replayPublicMove, restoreGame, revealsForViewer, saveGame,
} from '../../jieqi-engine/rules.ts';
import { kinds } from '../../jieqi-engine/ai/probability.ts';
import { analyze, nativeInput, observe } from '../js/engine.ts';
import { batch } from '../benchmarks/process.mjs';
import { opening } from '../benchmarks/series.mjs';
import { replay } from '../benchmarks/verify.mjs';

const cases = JSON.parse(readFileSync(new URL('mates.json', import.meta.url), 'utf8'));

function losingToKnownMate(game, from, to) {
  // A negative example needs a visible winning reply for *each* possible face.
  // The check is deliberately independent of C++ and of the actual shuffled deal.
  return (game.board[from].hidden ? kinds : [null]).every(kind => {
    const next = afterLegalMove(game, from, to, kind);
    const child = { ...next, moves: [...game.moves, { side: game.turn, check: next.check }] };
    return child.board.some((p, i) => p && !p.hidden && legalTargets(child, i).some(j =>
      afterLegalMove(child, i, j, null).result?.winner === child.turn));
  });
}

test('eight games with an avoidable mate are defended even with a short iteration budget', async t => {
  const engine = batch(['--iterations', '256'], true);
  t.after(() => engine.close());
  for (const { seed, moves } of cases) {
    let g = opening(seed, false);
    for (const move of moves.slice(0, -2)) g = playMove(g, ...move).game;
    const [from, to] = moves.at(-2);
    assert.ok(losingToKnownMate(g, from, to));
    const report = await engine.search(nativeInput(observe(g)));
    const bad = report.candidates.find(a => a.from === from && a.to === to);
    assert.ok(bad.provenLoss && bad.mateRisk === 1);
    assert.equal(losingToKnownMate(g, report.best.from, report.best.to), false, `seed ${seed}`);
    const lost = playMove(playMove(g, from, to).game, ...moves.at(-1)).game;
    assert.equal(lost.result.reason, 'mate');
    assert.equal(replay(JSON.parse(saveGame(lost)), seed).result.reason, 'mate');
  }
});

test('the JS boundary rejects forged faces, captures, time counters and mismatched keys', () => {
  const game = playMove(opening(122, false), 64, 1).game;
  const clean = observe(game);
  for (const mutate of [
    view => { view.faces[1] = 'rook'; },
    view => { view.faces[2] = 'horse'; },
    view => { view.moves[0].capturedHidden = false; },
    view => { view.ids[2] = 6; },
    view => { view.keys[0] += '?'; },
    view => { view.quietPlies++; },
    view => { view.check = !view.check; },
  ]) {
    const view = structuredClone(clean);
    mutate(view);
    assert.throws(() => nativeInput(view));
    assert.throws(() => analyze(view, { iterations: 1 }));
  }
  for (const end of ['resign', 'agreement']) {
    const final = observe(endGame(game, end));
    assert.ok(final.faces[1]);
    assert.equal(final.faces[2], null);
    assert.equal(analyze(final).best, null);
  }
});

test('a face-up game and all its views round trip through both referees', () => {
  let g = opening(723773, true);
  for (let ply = 0; ply < 40 && !g.result; ++ply) {
    const actions = g.board.flatMap((_, from) => legalTargets(g, from).map(to => [from, to]));
    g = playMove(g, ...actions[(ply * 7 + 23) % actions.length]).game;
  }
  assert.deepEqual(replay(JSON.parse(saveGame(g)), 723773).board, g.board);
});

test('multi-capture histories stay private in both room feeds and fixed-budget searches', async t => {
  const worker = batch(['--iterations', '128', '--seed', '731'], true);
  t.after(() => worker.close());
  const stable = ({ elapsedMs, ...rest }) => rest;
  const comparisons = { red: 0, black: 0 };
  let views = 0;
  for (const { seed, moves } of cases) {
    let game = opening(seed, false);
    const feeds = { red: createPublicGame(), black: createPublicGame() };
    const checked = new Set();
    for (const [from, to] of moves.slice(0, -1)) {
      const { game: next, move } = playMove(game, from, to);
      game = next;
      for (const viewer of ['red', 'black']) {
        const filtered = revealsForViewer(publicReveals(move), viewer === move.side);
        feeds[viewer] = replayPublicMove(feeds[viewer], from, to, filtered);
        assert.deepEqual(observe(feeds[viewer], viewer), observe(game, viewer));
        ++views;
      }
      const viewer = game.turn, opponent = opposite(viewer);
      if (checked.has(viewer) || game.moves.length < 10) continue;
      const original = observe(feeds[viewer]);
      const captures = original.moves.filter(e => e.capturedHidden);
      if (!captures.some(e => e.side === viewer)) continue;
      const victim = captures.find(e => e.side === opponent)?.captured;
      if (victim === undefined) continue;
      // Only the test referee sees the deal. Swap a private victim with a live
      // back of the same side but different kind. All public events must survive.
      const saved = JSON.parse(saveGame(game));
      const slot = id => id < 16 ? id : id - 1;
      const a = slot(victim);
      const swap = original.ids.find(id => id >= 0 && original.faces[id] === null &&
        (id < 16) === (victim < 16) && saved.deal[slot(id)] !== saved.deal[a]);
      if (swap === undefined) continue;
      const b = slot(swap);
      [saved.deal[a], saved.deal[b]] = [saved.deal[b], saved.deal[a]];
      const alt = restoreGame(JSON.stringify(saved));
      assert.ok(alt);
      const same = observe(alt);
      assert.deepEqual(original, same);
      assert.equal(original.faces[victim], null);
      assert.notEqual(observe(game, opponent).faces[victim], observe(alt, opponent).faces[victim]);
      const final = observe(endGame(alt, 'agreement'));
      assert.equal(final.faces[victim], saved.deal[a]);
      assert.equal(final.faces[swap], null);
      const js = view => stable(analyze(view, { iterations: 64, seed: 731 }));
      assert.deepEqual(js(same), js(original));
      const cpp = async view => stable(await worker.search(nativeInput(view)));
      assert.deepEqual(await cpp(same), await cpp(original));
      ++comparisons[viewer];
      checked.add(viewer);
    }
  }
  assert.ok(comparisons.red >= 4 && comparisons.black >= 4);
  t.diagnostic(`${views} filtered views, ${comparisons.red} red and ${comparisons.black} black private-capture swaps`);
});
