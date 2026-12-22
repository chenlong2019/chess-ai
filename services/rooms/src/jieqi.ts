import { randomInt } from 'node:crypto';
import { positionForAI } from '../../../modules/jieqi-engine/ai/probability.ts';
import {
  createGame, createPublicGame, FILES, jieqiInitialHash, playMove, publicHash, publicReveals,
  replayPublicMove, revealsForViewer, type Result,
} from '../../../modules/jieqi-engine/rules.ts';
import { chooseJieqi } from './jieqiAI.ts';
import { check, win, type Fields, type Point } from './protocol.ts';
import type { Header, Move, Outcome } from './store.ts';

export const jieqiVersion = 2;

const square = ([x, y]: Point) => y * FILES + x;
const reasons: Record<Result['reason'], string> = {
  mate: 'checkmate', stalemate: 'stalemate', perpetual: 'perpetual', repetition: 'repetition',
  bareKings: 'bare_kings', noCapture: 'quiet_60', resign: 'resignation', agreement: 'draw_agreed',
};
const allowed = new Set(['type', 'gameId', 'requestId', 'step', 'from', 'to', 'prevHash', 'ai']);
const point = (at: number): Point => [at % FILES, Math.floor(at / FILES)];

/** The seat comes from the game's immutable roster, never from the request or orientation. */
export function moveForViewer<T extends Move>(move: T, players: Header['players'], viewerId?: string): T {
  if (!move.reveals) return move;
  const reveals = revealsForViewer(move.reveals, !!viewerId && players[move.side].id === viewerId);
  return reveals === move.reveals ? move : { ...move, reveals };
}

/** Older SQLite records used a cursor containing private captures. Never export that cursor. */
export function upgradedCursor(moves: readonly Move[]) {
  let game = createPublicGame();
  let cursor = jieqiInitialHash;
  for (const { from, to, reveals, side } of moves) {
    const next = side === game.turn && reveals && replayPublicMove(game, square(from), square(to), reveals);
    check(next, 'RECORD_NOT_FOUND', 404);
    game = next;
    cursor = publicHash(game, cursor);
  }
  return cursor;
}

export function validateJieqiMove(input: Fields) {
  check(Object.keys(input).every(key => allowed.has(key)), 'BAD_REQUEST');
  if (input.ai) check(input.from === undefined && input.to === undefined, 'BAD_REQUEST');
}

/** One private deal per game. Neither the game object nor its undo snapshots are serializable room data. */
export class JieqiReferee {
  #game = createGame(() => randomInt(0x100000000) / 0x100000000);

  // Only the terminal storage transaction may request this for offline variations.
  dealForReview() {
    return this.#game.deal;
  }

  async choose(timeMs: number, signal: AbortSignal): Promise<[Point, Point]> {
    const { from, to } = await chooseJieqi(positionForAI(this.#game), timeMs, signal);
    return [point(from), point(to)];
  }

  prepare(from: Point, to: Point, previous: string) {
    const next = playMove(this.#game, square(from), square(to));
    check(next, 'ILLEGAL_MOVE');
    const result = next.game.result;
    const outcome: Outcome | null = result && {
      result: result.winner ? win(result.winner) : '1/2-1/2', reason: reasons[result.reason],
    };
    return {
      hash: publicHash(next.game, previous), reveals: publicReveals(next.move), outcome,
      // Publish only after Store.save commits both the move and any terminal result.
      commit: () => { this.#game = next.game; },
    };
  }
}
