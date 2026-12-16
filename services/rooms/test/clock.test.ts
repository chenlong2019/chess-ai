import assert from 'node:assert/strict';
import test from 'node:test';
import { deadline, nextClock, pauseClock, readClock, startClock, type Clock } from '../src/clock.ts';
import { settings } from '../src/protocol.ts';

const base = (over: Partial<ReturnType<typeof settings>> = {}) => settings({
  totalMinutes: 10, stepSeconds: 60, overtimeSeconds: 10, ...over,
});

function withBank(bankMs: number, config = base()): Clock {
  return { turn: 'red', bank: { red: bankMs, black: config.totalMinutes * 60_000 },
    used: { red: 0, black: 0 }, elapsed: 0, since: 0 };
}

test('step time expires before the game clock (10 min, 60 s, 10 s overtime)', () => {
  const config = base();
  const due = deadline(withBank(600_000, config), config);
  assert.equal(due.limit, 60_000);
  assert.equal(due.reason, 'step_timeout');
  assert.equal(due.at, 60_000);
});

test('game clock expires in 8 s when overtime is off', () => {
  const config = base({ overtimeSeconds: 0 });
  const due = deadline(withBank(8_000, config), config);
  assert.equal(due.limit, 8_000);
  assert.equal(due.reason, 'total_timeout');
});

test('overtime adds 10 s to an 8 s bank; after a 12 s move no overtime carries over', () => {
  const config = base();
  const first = deadline(withBank(8_000, config), config);
  assert.equal(first.limit, 18_000);
  assert.equal(first.reason, 'overtime_timeout');

  // A 12 s move leaves a zero bank; black starts with its own full 10 min.
  const after = nextClock(withBank(8_000, config), 12_000);
  assert.equal(after.bank.red, 0);
  assert.equal(after.used.red, 12_000);
  assert.equal(after.turn, 'black');
  assert.equal(after.since, 12_000);
  const blackDue = deadline(after, config);
  assert.equal(blackDue.limit, 60_000);

  // Red's next turn starts from a zero bank: only the 10 s overtime is available.
  const redTurn = nextClock(after, 12_000 + 60_000);
  assert.equal(redTurn.turn, 'red');
  assert.equal(deadline(redTurn, config).limit, 10_000);
});

test('55 s bank with 60 s step leaves only 5 s of overtime', () => {
  const config = base();
  const due = deadline(withBank(55_000, config), config);
  assert.equal(due.limit, 60_000);
  assert.equal(due.reason, 'step_timeout');
});

test('zero bank means every move must be played inside the overtime', () => {
  const config = base();
  assert.equal(deadline(withBank(0, config), config).limit, 10_000);
  assert.equal(deadline(withBank(0, base({ overtimeSeconds: 0 })), base({ overtimeSeconds: 0 })).limit, 0);
});

test('overtime never exceeds step time and settings validate the conflict', () => {
  assert.throws(() => base({ stepSeconds: 5, overtimeSeconds: 10 }), /BAD_OVERTIME/);
  assert.equal(deadline(withBank(600_000, base({ stepSeconds: 5, overtimeSeconds: 5 })),
    base({ stepSeconds: 5, overtimeSeconds: 5 })).limit, 5_000);
});

test('pause excludes the outage; readClock reports a frozen remaining time', () => {
  const config = base();
  const clock = startClock(config, 100);
  const paused = pauseClock(clock, 1_100);
  assert.equal(paused.elapsed, 1_000);
  assert.equal(paused.since, null);
  assert.equal(deadline(paused, config).at, Infinity);
  assert.equal(readClock(paused, config, 5_000).running, false);
  assert.equal(readClock(paused, config, 5_000).remainingMs.red, 599_000);
  assert.equal(readClock(paused, config, 5_000).usedMs.red, 1_000);
  assert.equal(readClock(paused, config, 5_000).stepLeftMs, 59_000);
});

test('inOvertime is set only after the bank is exhausted', () => {
  const config = base();
  const clock = withBank(8_000, config);
  assert.equal(readClock(clock, config, 7_000).inOvertime, false);
  assert.equal(readClock(clock, config, 9_000).inOvertime, true);
  assert.equal(readClock(clock, config, 9_000).turnLeftMs, 9_000);
});
