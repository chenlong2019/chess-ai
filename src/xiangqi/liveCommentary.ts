import { explainGame, iccs, type Commentary, type Finish, type GameInput, type PikafishLine } from '../../modules/xiangqi-commentary/index.ts';
import type { AnalysisScore } from './analysisEngine';
import type { Game } from './core/position';
import { forcedWinDistance } from './engine/chess-ai.js';

export type LivePosition = Pick<Game, 'turn' | 'history' | 'id'> & { board: number[][] };

/** Two plies suffice for a recapture. A manually changed turn starts a fresh diagram. */
export function commentaryInput({board, turn, history}: LivePosition, finish?: Finish): GameInput {
  const moves: string[] = [];
  for (const step of history.slice(-2).reverse()) {
    if (step.turn === turn) break;
    const {from, to} = step.move;
    moves.unshift(iccs(from.row * 9 + from.col, to.row * 9 + to.col));
    board = step.before;
    turn = step.turn;
  }
  return {board, turn, moves, finish};
}

const code = ({fx, fy, tx, ty}: AnalysisScore) => iccs(fy * 9 + fx, ty * 9 + tx);

export function liveCommentary(position: LivePosition, finish?: Finish, score?: AnalysisScore, answer?: AnalysisScore): Commentary & {invalid?:boolean} {
  const input = commentaryInput(position, finish);
  const distance = score ? forcedWinDistance(score.score) : null;
  const line: PikafishLine | undefined = score && {
    move:code(score), depth:score.depth, reply:answer && code(answer),
    ...(distance === null ? {cp:score.score} : {matePlies:Math.sign(score.score) * distance}),
  };
  try {
    const content = explainGame(input, line);
    // A fast computer reply can arrive before the human has read their own move.
    const humanMove = position.history.at(-1)?.computer && position.history.at(-2)?.computer === false;
    return {...content, previous:humanMove ? content.previous : undefined};
  } catch {
    // Older records can change the side to move manually. Commentary must never stop play.
    try { return explainGame({board:position.board, turn:position.turn, finish}, line); }
    catch {
      const summary = '当前局面无法解说，请检查行棋方和棋子位置。';
      return {summary, text:summary, finished:!!finish, invalid:true};
    }
  }
}
