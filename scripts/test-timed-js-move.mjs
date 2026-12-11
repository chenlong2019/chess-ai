import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { INITIAL_RED_BOTTOM_BOARD } from '../src/xiangqi/engine/chess-ai.js';

const loader = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './analysisJobs') specifier += '.ts';
    if (specifier === './engine/chess-ai') specifier += '.js';
    return next(specifier, context);
  },
});
const { searchTimedJsMove } = await import('../src/xiangqi/timedJsMove.ts');
loader.deregister();

const input = {board:INITIAL_RED_BOTTOM_BOARD, red:true, gameplaySearch:true};

test('local openings can finish early at all three gameplay settings', async () => {
  for (const timeMs of [1000, 5000, 60000]) {
    const result = await searchTimedJsMove({...input, timeMs});
    assert.equal(result.timing.budget, timeMs);
    assert.ok(result.best?.book);
  }
});

test('native JS continues after the short foreground search and yields to timers', async () => {
  let beats = 0;
  const heartbeat = setInterval(() => beats++, 10);
  try {
    const result = await searchTimedJsMove({...input, timeMs:600, book:false});
    assert.equal(result.timing.budget, 600);
    assert.equal(result.timing.path, 'js');
    assert.ok(result.timing.searchMs >= 600);
    assert.ok(beats > 1);
    assert.ok(result.best?.depth > 0);
  } finally {
    clearInterval(heartbeat);
  }
});

test('leaving the game cancels an outstanding 60-second JS search', async () => {
  const controller = new AbortController();
  const stop = setTimeout(() => controller.abort(), 10);
  try {
    await assert.rejects(searchTimedJsMove({...input, timeMs:60000, book:false}, controller.signal), {name:'AbortError'});
  } finally {
    clearTimeout(stop);
  }
});
