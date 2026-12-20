import { opposite, type Color, type Settings } from './protocol.ts';

export interface Clock {
  turn: Color;
  bank: Record<Color, number>;
  used: Record<Color, number>;
  // Time already spent on this ply before the most recent pause.
  elapsed: number;
  since: number | null;
}

export function startClock(settings: Settings, at: number): Clock {
  const ms = settings.totalMinutes * 60_000;
  return { turn: 'red', bank: { red: ms, black: ms }, used: { red: 0, black: 0 }, elapsed: 0, since: at };
}

export function deadline(clock: Clock, settings: Settings) {
  const bankAndOvertime = clock.bank[clock.turn] + settings.overtimeSeconds * 1000;
  const step = settings.stepSeconds * 1000;
  const limit = Math.min(step, bankAndOvertime);
  const reason = step < bankAndOvertime ? 'step_timeout' : settings.overtimeSeconds ? 'overtime_timeout' : 'total_timeout';
  return { limit, reason, at: clock.since === null ? Infinity : clock.since + limit - clock.elapsed };
}

export function pauseClock(clock: Clock, at: number): Clock {
  const elapsed = clock.elapsed + (clock.since === null ? 0 : Math.max(0, at - clock.since));
  return { ...clock, since: null, elapsed };
}

export function nextClock(clock: Clock, at: number): Clock {
  const { turn, bank, used, elapsed } = pauseClock(clock, at);
  return {
    bank: { ...bank, [turn]: Math.max(0, bank[turn] - elapsed) },
    used: { ...used, [turn]: used[turn] + elapsed },
    turn: opposite(turn), elapsed: 0, since: at,
  };
}

export function readClock(clock: Clock, settings: Settings, at: number) {
  const { turn, bank, used, elapsed } = pauseClock(clock, at);
  const { limit } = deadline(clock, settings);
  const spent = Math.min(limit, elapsed);
  return {
    turn, running: clock.since !== null && at >= clock.since,
    remainingMs: { ...bank, [turn]: Math.max(0, bank[turn] - spent) },
    usedMs: { ...used, [turn]: used[turn] + spent },
    stepElapsedMs: spent, stepLeftMs: settings.stepSeconds * 1000 - spent,
    turnLeftMs: limit - spent,
    inOvertime: settings.overtimeSeconds > 0 && spent >= bank[turn],
  };
}
