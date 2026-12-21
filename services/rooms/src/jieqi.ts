import { randomInt } from 'node:crypto';
import {
  createGame, FILES, legalTargets, playMove, publicHash, publicReveals, type Position, type Result,
} from '../../../modules/jieqi-engine/rules.ts';
import { check, win, type Fields, type Point } from './protocol.ts';
import type { Outcome } from './store.ts';

const square = ([x, y]: Point) => y * FILES + x;
const reasons: Record<Result['reason'], string> = {
  mate: 'checkmate', stalemate: 'stalemate', perpetual: 'perpetual', repetition: 'repetition',
  bareKings: 'bare_kings', noCapture: 'quiet_60', resign: 'resignation', agreement: 'draw_agreed',
};
const allowed = new Set(['type', 'gameId', 'requestId', 'step', 'from', 'to', 'prevHash', 'ai']);
const point = (at: number): Point => [at % FILES, Math.floor(at / FILES)];

/** Test rooms only. The selector receives no hidden deal, even though it runs on the server. */
function selectMove(position: Position): [Point, Point] {
  const values = { pawn: 1, advisor: 2, elephant: 2, horse: 4, cannon: 5, rook: 9, king: 0 };
  let best = -1;
  const moves: [number, number][] = [];
  position.board.forEach((piece, from) => {
    if (piece?.side !== position.turn) return;
    for (const to of legalTargets(position, from)) {
      const target = position.board[to];
      const score = target ? target.hidden ? 3 : values[target.kind] : piece.hidden ? 0.5 : 0;
      if (score > best) { moves.length = 0; best = score; }
      if (score === best) moves.push([from, to]);
    }
  });
  check(moves.length, 'GAME_OVER');
  const [from, to] = moves[randomInt(moves.length)];
  return [point(from), point(to)];
}

/** One private deal per game. Neither the game object nor its undo snapshots are serializable room data. */
export class JieqiReferee {
  #game = createGame(() => randomInt(0x100000000) / 0x100000000);

  choose() {
    const { board, turn, result } = this.#game;
    return selectMove({ board, turn, result });
  }

  prepare(input: Fields, from: Point, to: Point, previous: string) {
    check(Object.keys(input).every(key => allowed.has(key)), 'BAD_REQUEST');
    if (input.ai) check(input.from === undefined && input.to === undefined, 'BAD_REQUEST');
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
