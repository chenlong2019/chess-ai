import { DEFAULT_TIME_MS } from '../../../modules/jieqi-engine/ai/search.ts';
import { deadline, nextClock, pauseClock, readClock, startClock, type Clock } from './clock.ts';
import { JieqiReferee, moveForViewer, validateJieqiMove } from './jieqi.ts';
import { check, flag, hash, id, nowMs, numberIn, opposite, point, win, type Color, type Fields, type Point } from './protocol.ts';
import { Store, StorageError, type Header, type Move, type Outcome, type Snapshot } from './store.ts';

const draw = '1/2-1/2';
const winReasons = ['checkmate', 'stalemate', 'no_legal_variation'];
const drawReasons = ['insufficient_material', 'repetition', 'quiet_60'];

interface State {
  clock: Clock;
  protection: number;
  pausedAt: number | null;
  disputedFrom: number | null;
  pending: Outcome | null;
  outcome: Outcome | null;
}

export interface Events {
  broadcast: (message: Fields | ((viewerId: string) => Fields)) => void;
  connected: (side: Color) => boolean;
  mismatch: () => void;
  finished: (outcome: Outcome, at: number) => void;
}

function claim(input: Fields, side: Color): Outcome | null {
  if (input.result === undefined && input.reason === undefined) return null;
  const { result, reason } = input;
  check(typeof reason === 'string', 'BAD_RESULT');
  if (winReasons.includes(reason)) {
    check(result === win(side), 'BAD_RESULT');
    return { result: win(side), reason };
  }
  check(drawReasons.includes(reason) && result === draw, 'BAD_RESULT');
  return { result: draw, reason };
}

export class Game {
  readonly header: Header;
  private store: Store;
  private events: Events;
  private state: State;
  private moves: Move[] = [];
  private readonly referee?: JieqiReferee;
  private thinking?: AbortController;
  private verified = new Set<Color>();
  private drawCount = { red: 0, black: 0 };
  private offer: { side: Color; expires: number } | null = null;
  private fault: { at: number; retry: number } | null = null;

  constructor(store: Store, header: Header, tokens: string[], at: number, events: Events) {
    this.store = store;
    this.header = header;
    if (header.variant === 'jieqi') this.referee = new JieqiReferee();
    this.events = events;
    this.state = {
      clock: startClock(header.settings, at), pausedAt: null, protection: 30_000,
      pending: null, outcome: null, disputedFrom: null,
    };
    store.create(header, this.snapshot(at), tokens);
  }

  get phase() {
    if (this.fault) return 'storage';
    if (this.state.outcome) return 'finished';
    if (this.state.disputedFrom !== null) return 'paused';
    if (this.state.pending) return 'confirming';
    return this.state.pausedAt !== null ? 'paused' : 'playing';
  }

  private hashAt(step: number) {
    return step === 0 ? this.header.initialHash : this.moves[step - 1]?.hash;
  }

  private remaining(at: number, state = this.state) {
    return Math.max(0, state.protection - (state.pausedAt === null ? 0 : at - state.pausedAt));
  }

  private snapshot(at: number, state = this.state, move?: Move): Snapshot {
    const step = move?.step ?? this.moves.length;
    return {
      step, hash: move?.hash ?? this.hashAt(step),
      safeStep: state.disputedFrom ?? (state.pending ? step - 1 : step),
      clock: readClock(state.clock, this.header.settings, at),
      protectionMs: this.remaining(at, state), pending: state.pending,
    };
  }

  view(at: number) {
    const { step, hash, clock, protectionMs, pending } = this.snapshot(this.fault?.at ?? at);
    return {
      gameId: this.header.gameId, step, hash, phase: this.phase, protectionMs, pending,
      clock: this.fault ? { ...clock, running: false } : clock,
      outcome: this.state.outcome, replayRequired: this.state.disputedFrom !== null,
      drawOffer: this.offer && { side: this.offer.side, leftMs: Math.max(0, this.offer.expires - at) },
    };
  }

  sync(input: Fields, at: number, viewerId?: string) {
    const step = input.step === undefined ? 0 : numberIn(input.step, 0, 4096);
    const fromStep = this.state.disputedFrom === null && step <= this.moves.length &&
      this.hashAt(step) === input.hash ? step : 0;
    const moves = this.moves.slice(fromStep);
    return {
      type: 'SYNC', ...this.header, ...this.view(at), fromStep,
      moves: this.referee ? moves.map(move => moveForViewer(move, this.header.players, viewerId)) : moves,
    };
  }

  // The only state publication path. No step, clock switch or outcome becomes visible before commit.
  private save(next: State, at: number, move?: Move) {
    this.cancelAI();
    try {
      const snapshot = this.snapshot(at, next, move);
      if (next.outcome && this.referee) snapshot.reviewDeal = this.referee.dealForReview();
      this.store.save(this.header.gameId, snapshot, move, next.outcome ?? undefined);
    } catch (error) {
      if (error instanceof StorageError && !this.fault) {
        this.fault = { at, retry: at + 2000 };
        this.offer = null;
        this.emit('PAUSE', at, { reason: 'storage' });
      }
      throw error;
    }
    this.state = next;
    if (move) this.moves.push(move);
  }

  private emit(type: string, at: number, extra: Fields = {}) {
    this.events.broadcast({ type, ...extra, ...this.view(at) });
  }

  private finish(outcome: Outcome, at: number) {
    const snapshot = this.snapshot(at);
    const keep = outcome.result === '*' ? snapshot.safeStep : snapshot.step;
    const next = {
      ...this.state, clock: pauseClock(this.state.clock, at), protection: snapshot.protectionMs,
      pausedAt: null, pending: null, disputedFrom: null, outcome,
    };
    // Keep the old array intact on a failed terminal write.
    const original = this.moves;
    if (keep < original.length) {
      this.moves = original.slice(0, keep);
      next.clock = { ...next.clock, turn: keep % 2 ? 'black' : 'red', elapsed: 0 };
    }
    try { this.save(next, at); }
    catch (error) { this.moves = original; throw error; }
    this.offer = null;
    this.events.finished(outcome, at);
    this.emit('FINISH', at, { players: this.header.players });
  }

  private interrupt(reason: string, at: number) {
    this.finish({ result: '*', reason }, at);
  }

  private recover(at: number) {
    const fault = this.fault!;
    if (fault.retry > at) return;
    fault.retry = at + 2000;
    const { pausedAt, clock } = this.state;
    // Exclude the outage from both budgets. Never retry the rejected move automatically.
    this.save({
      ...this.state,
      clock: { ...clock, since: clock.since === null ? null : clock.since + at - fault.at },
      pausedAt: pausedAt === null ? null : pausedAt + at - fault.at,
    }, at);
    this.fault = null;
    this.emit('RECOVERED', at);
    if (!this.events.connected('red') || !this.events.connected('black')) this.disconnect(at);
  }

  tick(at: number) {
    if (this.fault) this.recover(at);
    if (this.fault || this.state.outcome) return;
    if (this.state.pausedAt !== null && !this.remaining(at)) {
      const end = this.state.pausedAt + this.state.protection;
      if (this.state.disputedFrom !== null) return this.interrupt('sync_timeout', end);
      if (this.state.pending) return this.interrupt('unconfirmed', end);
      if (!this.events.connected('red') && !this.events.connected('black')) return this.interrupt('both_absent', end);
      this.resume(end);
    }
    // Charge from the actual deadline even when the timer callback ran late.
    const due = deadline(this.state.clock, this.header.settings);
    if (at >= due.at) return this.finish({ result: win(opposite(this.state.clock.turn)), reason: due.reason }, due.at);
    if (this.offer && at >= this.offer.expires) {
      this.offer = null;
      this.emit('DRAW_EXPIRED', at);
    }
  }

  disconnect(at: number) {
    this.cancelAI();
    this.verified.clear();
    this.offer = null;
    if (this.fault || this.state.outcome || this.state.pausedAt !== null) return;
    if (!this.state.protection) {
      if (!this.events.connected('red') && !this.events.connected('black')) this.interrupt('both_absent', at);
      return;
    }
    this.save({ ...this.state, clock: pauseClock(this.state.clock, at), pausedAt: at }, at);
    this.emit('PAUSE', at, { reason: 'disconnect' });
  }

  private resume(at: number) {
    this.save({
      ...this.state, protection: this.remaining(at), pausedAt: null,
      disputedFrom: null, clock: { ...this.state.clock, since: at },
    }, at);
    this.verified.clear();
    this.emit('RESUMED', at);
  }

  private dispute(input: Fields, at: number) {
    // A stale Jieqi client can request a replay. It cannot freeze or truncate the server's game.
    check(!this.referee, 'HASH_MISMATCH');
    this.events.mismatch();
    if (this.state.disputedFrom !== null) return this.interrupt('disagreement', at);
    const lastAgreed = input.agreedStep === undefined ? Math.max(0, this.moves.length - 1)
      : numberIn(input.agreedStep, 0, Math.max(0, this.moves.length - 1));
    if (input.agreedStep !== undefined) check(input.agreedHash === this.hashAt(lastAgreed), 'BAD_PREFIX');
    this.save({
      ...this.state, clock: pauseClock(this.state.clock, at),
      pausedAt: this.state.pausedAt ?? at, disputedFrom: lastAgreed,
    }, at);
    this.verified.clear();
    this.offer = null;
    this.emit('PAUSE', at, { reason: 'disagreement' });
    this.events.broadcast(this.sync({}, at));
    this.tick(at);
  }

  private verify(input: Fields, side: Color, at: number) {
    const { pending, pausedAt } = this.state;
    check(pausedAt !== null, 'NOT_PAUSED');
    const terminal = input.type === 'END_OK';
    if (terminal) check(pending && side === this.state.clock.turn, 'NOT_VERIFIER');
    else check(!pending || this.state.disputedFrom !== null && side !== this.state.clock.turn, 'END_OK_REQUIRED');
    if (input.step !== this.moves.length || input.hash !== this.hashAt(this.moves.length) ||
      (terminal && (input.result !== pending?.result || input.reason !== pending?.reason))) {
      return this.dispute(input, at);
    }
    this.verified.add(side);
    if (pending && this.state.disputedFrom === null) return this.finish(pending, at);
    if (this.verified.size === 2 && this.events.connected('red') && this.events.connected('black')) {
      if (pending) this.finish(pending, at);
      else this.resume(at);
    }
  }

  cancelAI() {
    this.thinking?.abort();
    this.thinking = undefined;
  }

  private move(input: Fields, side: Color, at: number) {
    const { clock } = this.state;
    check(side === clock.turn, 'NOT_YOUR_TURN');
    check(input.step === this.moves.length + 1, 'BAD_STEP');
    const ai = input.ai === undefined ? false : flag(input.ai);
    check(!ai || this.header.settings.allowAI, 'AI_DISABLED');
    const automatic = ai && !!this.referee;
    const points = automatic ? null : [point(input.from), point(input.to)] as const;
    const claimedHash = this.referee ? undefined : hash(input.hash);
    const prevHash = hash(input.prevHash);
    const requestId = id(input.requestId);
    if (points) check(points[0][0] !== points[1][0] || points[0][1] !== points[1][1], 'BAD_POINT');
    if (this.referee) validateJieqiMove(input);
    if (prevHash !== this.hashAt(this.moves.length)) {
      this.dispute(input, at);
      check(false, 'HASH_MISMATCH');
    }
    const commit = (time: number, from: Point, to: Point) => this.commit(input, side, time, from, to,
      { prevHash, requestId, claimedHash, ai });
    if (!points && this.referee) {
      check(!this.thinking, 'RATE_LIMIT', 429);
      const task = this.thinking = new AbortController();
      const start = nowMs();
      const timeMs = Math.max(0, Math.min(DEFAULT_TIME_MS, deadline(clock, this.header.settings).at - at - 80));
      return this.referee.choose(timeMs, task.signal).then(([from, to]) => {
        // No clock switch before the search finishes. A pause, replacement or other move invalidates it.
        check(!task.signal.aborted && this.state.clock === clock, 'AI_CANCELLED');
        const finished = at + (nowMs() - start);
        this.tick(finished);
        check(this.phase === 'playing' && !task.signal.aborted, 'GAME_OVER');
        check(input.step === this.moves.length + 1 && this.hashAt(this.moves.length) === prevHash, 'BAD_STEP');
        return commit(finished, from, to);
      }).finally(() => { if (this.thinking === task) this.thinking = undefined; });
    }
    check(points, 'BAD_POINT');
    return commit(at, ...points);
  }

  private commit(input: Fields, side: Color, at: number, from: Point, to: Point,
    { prevHash, requestId, claimedHash, ai }: { prevHash: string; requestId: string; claimedHash?: string; ai: boolean }) {
    const { clock } = this.state;
    const advanced = nextClock(clock, at);
    const judged = this.referee?.prepare(from, to, prevHash);
    const move: Move = {
      step: this.moves.length + 1, side, from, to, prevHash, requestId,
      hash: judged ? judged.hash : claimedHash!, ...(judged && { reveals: judged.reveals }),
      elapsedMs: advanced.used[side] - clock.used[side], ...(ai && { ai }),
    };
    const pending = judged ? null : claim(input, side);
    const outcome = judged?.outcome ?? null;
    this.save({
      ...this.state, clock: pending || outcome ? pauseClock(advanced, at) : advanced, pending, outcome,
      pausedAt: pending ? at : null,
    }, at, move);
    judged?.commit();
    this.offer = null;
    this.verified.clear();
    const event = { type: 'COMMIT', ...move, ...this.view(at) };
    this.events.broadcast(this.referee ? viewerId => moveForViewer(event, this.header.players, viewerId) : event);
    if (outcome) {
      this.events.finished(outcome, at);
      this.emit('FINISH', at, { players: this.header.players });
    }
    return event;
  }

  command(input: Fields, side: Color, at: number) {
    check(!this.fault, 'STORAGE_UNAVAILABLE', 503);
    check(!this.state.outcome, 'GAME_OVER');
    if (input.type === 'SYNC_OK' || input.type === 'END_OK') return this.verify(input, side, at);
    if (input.type === 'DESYNC') return this.dispute(input, at);
    if (input.type === 'RESIGN') {
      check(!this.state.pending && this.state.disputedFrom === null, 'VERIFYING');
      return this.finish({ result: win(opposite(side)), reason: 'resignation' }, at);
    }
    check(this.phase === 'playing', 'GAME_PAUSED');
    switch (input.type) {
      case 'MOVE': return this.move(input, side, at);
      case 'CANCEL_AI':
        check(this.referee && this.header.settings.allowAI, 'AI_DISABLED');
        if (side === this.state.clock.turn && input.step === this.moves.length + 1) this.cancelAI();
        return;
      case 'OFFER_DRAW':
        check(!this.offer, 'DRAW_PENDING');
        check(this.drawCount[side] < 2, 'DRAW_LIMIT');
        this.drawCount[side]++;
        this.offer = { side, expires: at + 15_000 };
        this.emit('DRAW_OFFER', at);
        break;
      case 'ANSWER_DRAW':
        check(this.offer && this.offer.side !== side, 'NO_DRAW_OFFER');
        if (flag(input.accept)) this.finish({ result: draw, reason: 'draw_agreed' }, at);
        else {
          this.offer = null;
          this.emit('DRAW_DECLINED', at);
        }
        break;
      default: check(false, 'UNKNOWN_COMMAND');
    }
  }
}
