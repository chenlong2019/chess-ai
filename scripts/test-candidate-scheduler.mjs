import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Node 22 可直接剥离 TS 类型；补一个与项目现有 tablebase 测试相同的扩展名解析。
const loader = registerHooks({
  resolve(specifier, ctx, next) {
    if (specifier.startsWith('.') && ctx.parentURL) {
      for (const ext of ['.ts', '.js']) {
        if (existsSync(new URL(specifier + ext, ctx.parentURL))) return next(specifier + ext, ctx);
      }
    }
    return next(specifier, ctx);
  },
});

const { runCandidateScheduler } = await import('../src/xiangqi/candidateScheduler.ts');
const {
  pikafishCandidateResult,
  pikafishHintRows,
  pikafishQuickRows,
  pikafishRequestBody,
} = await import('../src/xiangqi/pikafishReply.ts');
loader.deregister();

const row = (move, score, depth = 1) => ({ move, score, depth });
const searchedScores = rows => rows.filter(item => item.searched).map(item => item.score);

function assertLayered(rows) {
  let pending = false;
  for (const item of rows) {
    if (!item.searched) pending = true;
    else assert.equal(pending, false, 'searched rows must precede pending rows');
  }
  const scores = searchedScores(rows);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a), 'searched region must stay sorted');
}

test('pre-aborted signal performs no quick scan, deep search or update', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await runCandidateScheduler({
    quickScan: async () => { calls++; return [row('0001', 1)]; },
    searchOne: async () => { calls++; return { score: 1, depth: 1 }; },
  }, () => { calls++; }, controller.signal);
  assert.equal(calls, 0);
});

test('quick scan publishes all shallow rows before any deep search', async () => {
  const controller = new AbortController();
  const updates = [];
  const events = [];
  await runCandidateScheduler({
    quickScan: async () => {
      events.push('quick');
      return [row('0001', 30, 8), row('1011', 20, 7), row('2022', 10, 6)];
    },
    searchOne: async move => {
      events.push('deep:' + move);
      return { score: 1, depth: 12 };
    },
  }, rows => { events.push('update'); updates.push(rows.map(item => ({ ...item }))); }, controller.signal);
  assert.equal(events[0], 'quick');
  assert.equal(events[1], 'update');
  assert.equal(updates[0].length, 3);
  assert.ok(updates[0].every(item => !item.searched));
  assert.equal(events.filter(event => event === 'update').length, 4);
});

test('full round searches every root move exactly once and inserts finished rows', async () => {
  const controller = new AbortController();
  const calls = [];
  const updates = [];
  const results = new Map([
    ['0001', { score: 5, depth: 14 }],
    ['1011', { score: 40, depth: 18 }],
    ['2022', { score: 15, depth: 16 }],
  ]);
  await runCandidateScheduler({
    quickScan: async () => [row('0001', 30, 8), row('1011', 20, 7), row('2022', 10, 6)],
    searchOne: async move => { calls.push(move); return results.get(move); },
  }, rows => updates.push(rows.map(item => ({ ...item }))), controller.signal);
  assert.deepEqual(calls, ['0001', '1011', '2022']);
  assert.deepEqual(updates.at(-1).map(item => [item.move, item.score, item.depth, item.searched]), [
    ['1011', 40, 18, true],
    ['2022', 15, 16, true],
    ['0001', 5, 14, true],
  ]);
  updates.forEach(assertLayered);
});

test('scheduler is single-flight: no second request starts before the first settles', async () => {
  const controller = new AbortController();
  let active = 0;
  let maxActive = 0;
  await runCandidateScheduler({
    quickScan: async () => [row('0001', 30), row('1011', 20), row('2022', 10)],
    searchOne: async move => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return { score: Number(move[0]) + 1, depth: 10 };
    },
  }, () => {}, controller.signal);
  assert.equal(maxActive, 1);
  assert.equal(active, 0);
});

test('one failed deep line keeps its shallow value and does not block later lines', async () => {
  const controller = new AbortController();
  const calls = [];
  const updates = [];
  await runCandidateScheduler({
    quickScan: async () => [row('0001', 30, 8), row('1011', 20, 7), row('2022', 10, 6)],
    searchOne: async move => {
      calls.push(move);
      if (move === '1011') throw Error('synthetic failure');
      return { score: 5, depth: 15 };
    },
  }, rows => updates.push(rows.map(item => ({ ...item }))), controller.signal);
  assert.deepEqual(calls, ['0001', '1011', '2022']);
  assert.equal(updates.at(-1).length, 3);
  assert.ok(updates.at(-1).every(item => item.searched));
  assert.equal(updates.at(-1).find(item => item.move === '1011').score, 20);
  assert.equal(updates.at(-1).find(item => item.move === '1011').depth, 7);
});

test('abort during a deep search prevents publishing stale result and starting the next request', async () => {
  const controller = new AbortController();
  let calls = 0;
  const updates = [];
  await runCandidateScheduler({
    quickScan: async () => [row('0001', 30), row('1011', 20)],
    searchOne: async () => {
      calls++;
      controller.abort();
      return { score: 999, depth: 99 };
    },
  }, rows => updates.push(rows.map(item => ({ ...item }))), controller.signal);
  assert.equal(calls, 1);
  assert.equal(updates.length, 1, 'only the quick snapshot may be published');
  assert.ok(updates[0].every(item => !item.searched));
});

test('generation guard stops after quick scan when the position is no longer current', async () => {
  const controller = new AbortController();
  let current = true;
  let deepCalls = 0;
  const updates = [];
  await runCandidateScheduler({
    quickScan: async () => { current = false; return [row('0001', 30)]; },
    searchOne: async () => { deepCalls++; return { score: 1, depth: 1 }; },
  }, rows => updates.push(rows), controller.signal, { isCurrent: () => current });
  assert.equal(deepCalls, 0);
  assert.equal(updates.length, 0);
});

test('abort during quick scan discards the snapshot', async () => {
  const controller = new AbortController();
  let updates = 0;
  let deepCalls = 0;
  await runCandidateScheduler({
    quickScan: async () => { controller.abort(); return [row('0001', 30)]; },
    searchOne: async () => { deepCalls++; return { score: 1, depth: 1 }; },
  }, () => { updates++; }, controller.signal);
  assert.equal(updates, 0);
  assert.equal(deepCalls, 0);
});

test('empty quick scan terminates without deep requests', async () => {
  const controller = new AbortController();
  let deepCalls = 0;
  const updates = [];
  await runCandidateScheduler({
    quickScan: async () => [],
    searchOne: async () => { deepCalls++; return { score: 1, depth: 1 }; },
  }, rows => updates.push(rows), controller.signal);
  assert.equal(deepCalls, 0);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], []);
});

test('quick scan failure propagates and never publishes a partial panel', async () => {
  const controller = new AbortController();
  let updates = 0;
  await assert.rejects(runCandidateScheduler({
    quickScan: async () => { throw Error('quick failed'); },
    searchOne: async () => ({ score: 1, depth: 1 }),
  }, () => { updates++; }, controller.signal), /quick failed/);
  assert.equal(updates, 0);
});

test('quick rows keep mixed depths, filter invalid rows and sort by score', () => {
  const rows = pikafishQuickRows({
    move: '0000', score: 0, depth: 0, elapsedMs: 1, threads: 1,
    candidates: [
      row('0001', 10, 8),
      row('1011', 30, 6),
      row('2022', -5, 7),
      row('bad', 99, 99),
      row('3033', Number.NaN, 9),
    ],
  });
  assert.deepEqual(rows.map(item => [item.move, item.score, item.depth]), [
    ['1011', 30, 6],
    ['0001', 10, 8],
    ['2022', -5, 7],
  ]);
});

test('completed MultiPV hints keep only the deepest comparable layer', () => {
  const rows = pikafishHintRows({
    move: '0000', score: 0, depth: 0, elapsedMs: 1, threads: 1,
    candidates: [row('0001', 10, 8), row('1011', 30, 9), row('2022', 20, 8)],
  });
  assert.deepEqual(rows.map(item => [item.move, item.depth]), [['1011', 9]]);
});

test('single-root candidate score is flipped back to the mover point of view', () => {
  assert.deepEqual(pikafishCandidateResult({
    move: '0001', score: -23, depth: 18, elapsedMs: 300, threads: 4,
  }), { score: 23, depth: 18 });
  const mate = pikafishCandidateResult({
    move: '0001', score: -100000, matePlies: 3, depth: 12, elapsedMs: 300, threads: 4,
  });
  assert.ok(mate.score > 100000);
  assert.equal(mate.matePlies, 3);
});

test('request body carries quick flag, root moves, pool and independent budget', () => {
  const input = { board: Array.from({ length: 10 }, () => Array(9).fill(0)), red: true, banned: [], history: [] };
  const body = pikafishRequestBody(input, { pool: 'analysis', quick: true, hints: true, multiPv: 12, moves: ['0001'], timeMs: 300 });
  assert.equal(body.pool, 'analysis');
  assert.equal(body.quick, true);
  assert.equal(body.hints, true);
  assert.equal(body.multiPv, 12);
  assert.deepEqual(body.moves, ['0001']);
  assert.equal(body.timeMs, 300);
  assert.equal(body.black, false);
});

test('iOS bridge statically exposes root-move and quick-scan support', () => {
  const bridge = readFileSync(new URL('../modules/xiangqi-engine/ios/XQPikafishBridge.mm', import.meta.url), 'utf8');
  const swift = readFileSync(new URL('../modules/xiangqi-engine/ios/XiangqiEngineModule.swift', import.meta.url), 'utf8');
  assert.match(bridge, /input\[@"moves"\]/);
  assert.match(bridge, /input\[@"quick"\]/);
  assert.match(bridge, /set_position\(/);
  assert.match(swift, /Constant\("pikafishCandidateMoves"\)/);
});

test('iOS TypeScript client keeps the shared scheduler with old-package fallback', () => {
  const client = readFileSync(new URL('../src/xiangqi/analysisClient.ts', import.meta.url), 'utf8');
  const router = readFileSync(new URL('../src/xiangqi/analysisEngine.ts', import.meta.url), 'utf8');
  assert.match(client, /supportsCandidateScheduler/);
  assert.match(client, /requestPikafishQuickScan/);
  assert.match(client, /requestPikafishCandidate/);
  assert.match(router, /runCandidateScheduler/);
  assert.match(router, /hasCandidateScheduler/);
});

test('2000 aborted scheduler cycles do not retain unbounded heap', async t => {
  if (typeof global.gc !== 'function') {
    test.skip('run with --expose-gc for the heap assertion');
    return;
  }
  const cycle = async () => {
    const controller = new AbortController();
    await runCandidateScheduler({
      quickScan: async () => [row('0001', 10), row('1011', 5)],
      searchOne: async () => { controller.abort(); return { score: 99, depth: 99 }; },
    }, () => {}, controller.signal);
  };
  for (let i = 0; i < 300; i++) await cycle();
  global.gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 2000; i++) await cycle();
  global.gc();
  const after = process.memoryUsage().heapUsed;
  const growth = after - before;
  t.diagnostic(`heap growth after 2000 cancelled cycles: ${(growth / 1048576).toFixed(3)} MiB`);
  assert.ok(growth < 16 * 1024 * 1024, `heap grew ${(growth / 1048576).toFixed(2)} MiB`);
});
