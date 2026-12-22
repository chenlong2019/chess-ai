import { legalTargets, SQUARES, type Position } from '../rules.ts';
import { material } from './probability.ts';

export type Choice = { from: number; to: number };

/** 走法全部来自裁判。吃子、出子、接近中路优先，也用作时间不足时的合法兜底。 */
export function orderedMoves(game: Position, hiddenValue: number, capturesOnly = false): Choice[] {
  const moves: (Choice & { priority: number })[] = [];
  for (let from = 0; from < SQUARES; from++) {
    const piece = game.board[from];
    if (piece?.side !== game.turn) continue;
    for (const to of legalTargets(game, from, capturesOnly)) {
      const target = game.board[to];
      const gain = target ? target.hidden ? hiddenValue : material[target.kind] : 0;
      const priority = gain + (piece.hidden ? 10 : 0) - Math.abs(to % 9 - 4);
      moves.push({ from, to, priority });
    }
  }
  return moves.sort((a, b) => b.priority - a.priority || a.from - b.from || a.to - b.to);
}
