import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combine, verify } from '../benchmarks/verify.mjs';
import { opening, results } from '../benchmarks/series.mjs';
import { executable } from '../benchmarks/process.mjs';
import { nativeInput, observe, playMove } from '../js/engine.ts';

const runner = fileURLToPath(new URL('../benchmarks/match.mjs', import.meta.url));
const exporter = fileURLToPath(new URL('../benchmarks/training.mjs', import.meta.url));
const run = args => execFileSync(process.execPath, args, {
  windowsHide: true, encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024,
});

test('paired games reproduce across worker counts, replay, and export only pre-move examples', t => {
  const dir = mkdtempSync(join(tmpdir(), 'jq2-trace-'));
  t.after(() => {
    assert.equal(dirname(dir), resolve(tmpdir()));
    assert.ok(dir.startsWith(join(tmpdir(), 'jq2-trace-')));
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, 'matches.jsonl');
  const args = [runner, '--a', 'static', '--b', 'basic', '--pairs', '2', '--iterations', '48', '--seed', '879234', '--trace'];
  const games = text => text.trim().split(/\r?\n/).slice(0, -1).map(JSON.parse).sort((a, b) => a.index - b.index);
  writeFileSync(path, run([...args, '--jobs', '2']));
  const report = verify(path);
  const records = games(readFileSync(path, 'utf8'));
  assert.deepEqual(records.map(g => g.record), games(run([...args, '--jobs', '1'])).map(g => g.record));
  const data = ['train', 'test'].map(split => run([exporter, path, '--split', split]).trim().split(/\r?\n/).map(JSON.parse));
  assert.equal(data.flat().length, report.moves);
  for (const [pair, rows] of data.entries()) {
    let row = 0;
    for (const item of records.slice(2 * pair, 2 * pair + 2)) {
      let g = opening(item.seed, false);
      for (const [from, to] of item.record.moves) {
        const outcome = !item.winner ? 0 : item.winner === g.turn ? 1 : -1;
        assert.deepEqual(rows[row++], { input: nativeInput(observe(g)).trimEnd(), target: { from, to, outcome } });
        g = playMove(g, from, to).game;
      }
    }
    assert.equal(rows.length, row);
  }
  const other = join(dir, 'new-openings.jsonl');
  writeFileSync(other, run(args.map(a => a === '879234' ? '879236' : a)));
  const joined = combine([path, other]);
  const all = [...records, ...games(readFileSync(other, 'utf8'))];
  assert.equal(joined.pairs, 4);
  assert.equal(joined.moves, all.reduce((n, g) => n + g.plies, 0));
  assert.deepEqual(joined.pairedApprox95, results(all.map(g => g.point)).pairedApprox95);
  assert.throws(() => combine([path, path]), /开局重复/);
  const clean = readFileSync(path, 'utf8');
  writeFileSync(path, clean.replace('"timeOverruns":0', '"timeOverruns":1'));
  assert.throws(() => verify(path), /超时次数/);
  writeFileSync(path, clean.replace('"seed":87923', '"seed":77923'));
  assert.throws(() => verify(path));
});

test('versioned executables get the same strategy seed and reproduce both colors on an open deal', () => {
  const text = run([runner, '--a-exe', executable(), '--b-exe', executable(), '--open', '--trace',
    '--a', 'tactical', '--b', 'tactical', '--pairs', '1', '--seed', '55', '--search-seed', '17',
    '--iterations', '64', '--jobs', '2']);
  const [first, second, summary] = text.trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(summary.open, true);
  assert.equal(summary.score, 0.5);
  assert.ok(summary.versions[0] && summary.versions[0] === summary.versions[1]);
  assert.deepEqual(summary.settingsA, ['--iterations', '64', '--seed', '17']);
  assert.deepEqual(summary.settingsA, summary.settingsB);
  assert.notEqual(first.side, second.side);
  assert.deepEqual(first.record, second.record);
  const counters = game => game.trace.map(values => values.slice(0, 3));
  assert.deepEqual(counters(first), counters(second));
});
