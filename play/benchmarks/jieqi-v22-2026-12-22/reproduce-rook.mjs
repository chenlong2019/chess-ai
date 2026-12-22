// Reproduce the same visible board with all legal identities of the red piece
// captured face down. A fixed depth isolates the original seventh-ply reversal.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as old from '../../../modules/jieqi-engine/release/v2.1.0/jieqi.mjs';
import * as current from '../../../modules/jieqi-engine/release/v2.2.0/jieqi.mjs';
import { assertRookChoice, capturedKinds, rookUnderCannon } from '../../../modules/jieqi-engine/tests/rookSafety.mjs';

const native = (version, request) => {
  const name = process.platform === 'win32' ? 'jieqi-ai.exe' : 'jieqi-ai';
  const path = fileURLToPath(new URL(`../../../modules/jieqi-engine/release/v${version}/${name}`, import.meta.url));
  const override = version === '2.2.0' ? process.env.JIEQI_V22_EXE : process.env.JIEQI_V21_EXE;
  const r = JSON.parse(execFileSync(override || path, ['--analyze'], { input: request, windowsHide: true, timeout: 65000 }));
  assert.equal(r.engineVersion, version);
  assert.equal(r.depth, 7);
  return r;
};
const rows = [];
for (const kind of capturedKinds) {
  const save = current.saveGame(rookUnderCannon(kind));
  const p = current.positionForAI(current.restoreGame(save));
  const options = { maxDepth: 7, timeMs: 60000 };
  const input = current.nativeInput(p, options);
  assert.equal(input, old.nativeInput(old.positionForAI(old.restoreGame(save)), options));
  const before = native('2.1.0', input), after = native('2.2.0', input);
  assert.deepEqual(before.best, { from: 49, to: 47 });
  assertRookChoice(after);
  for (const r of [before, after]) {
    const [horse, escape, pawn] = [51, 31, 47].map(to => r.candidates.find(c => c.from === 49 && c.to === to));
    assert.ok([horse, escape, pawn].every(c => c.depth === 7));
    assert.deepEqual(pawn.branches[0].reply, { from: 53, to: 47 });
    rows.push({ kind, engine: r.engineVersion, horse: Math.round(horse.score), escape: Math.round(escape.score), pawn: Math.round(pawn.score) });
  }
  if (process.argv.includes('--js')) {
    const js = current.analyze(p, { maxDepth: 7, now: () => 0 });
    assertRookChoice(js);
    assert.equal(js.candidates.length, after.candidates.length);
    for (const [i, c] of js.candidates.entries()) {
      const other = after.candidates[i];
      assert.deepEqual([c.from, c.to, c.depth, c.branches.length], [other.from, other.to, other.depth, other.branches.length]);
      assert.ok(Math.abs(c.score - other.score) < 1e-7);
      for (const [j, b] of c.branches.entries()) {
        const entry = other.branches[j];
        assert.deepEqual([b.revealed, b.reply, b.check], [entry.revealed, entry.reply, entry.check]);
        assert.ok(Math.abs(b.score - entry.score) < 1e-7 && Math.abs(b.probability - entry.probability) < 1e-7);
      }
    }
    console.log(`${kind} 的 JS 与 C++ 第七层所有候选、分支和应手一致`);
  }
}
console.table(rows);
