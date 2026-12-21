import { playMove, type Game, type PublicGame } from './rules';

/** 第 0 条是不可改写的实战主线。变着只保存分叉之后的坐标，底牌和前面的着法与父线共用。 */
export type ReviewLine = Readonly<{ parent: number; start: number; game: Game }>;
export type SavedBranch = { parent: number; start: number; moves: [number, number][] };

export function positionAt<T extends PublicGame>(game: T, ply: number): T {
  if (!Number.isInteger(ply) || ply < 0 || ply > game.moves.length) throw new Error('无效的复盘手数');
  const next = game.moves[ply];
  return next ? { ...game, ...next.before, turn: next.side, result: null, moves: game.moves.slice(0, ply) } : game;
}

export function reviewLines(main: Game, branches: SavedBranch[] = []): ReviewLine[] {
  const lines: ReviewLine[] = [{ game: main, parent: -1, start: 0 }];
  if (!Array.isArray(branches)) throw new Error('变着记录无效');
  for (const { parent, start, moves } of branches) {
    const source = lines[parent];
    if (!Number.isInteger(parent) || !source || (parent !== 0 && start <= source.start) || !Array.isArray(moves) || !moves.length) {
      throw new Error('变着起点无效');
    }
    let game = positionAt(source.game, start);
    for (const [from, to] of moves) {
      const next = playMove(game, from, to);
      if (!next) throw new Error('变着走法无效');
      game = next.game;
    }
    lines.push({ parent, start, game });
  }
  return lines;
}

export function saveBranches(lines: readonly ReviewLine[]): SavedBranch[] {
  return lines.slice(1).map(({ parent, start, game }) => ({
    parent, start, moves: game.moves.slice(start).map(move => [move.from, move.to]),
  }));
}

export function playReviewMove(lines: ReviewLine[], line: number, ply: number, from: number, to: number) {
  const selected = lines[line].game;
  // 同一路径共享着法对象。走回已有着法时切换线路，不创建重复分支。
  const existing = lines.findIndex(({ game }) => {
    const move = game.moves[ply];
    return move?.from === from && move.to === to && (!ply || game.moves[ply - 1] === selected.moves[ply - 1]);
  });
  if (existing >= 0) {
    const same = selected.moves[ply] === lines[existing].game.moves[ply];
    return { lines, line: same ? line : existing };
  }
  const next = playMove(positionAt(selected, ply), from, to);
  if (!next) return null;
  const updated = lines.slice();
  while (line && ply <= lines[line].start) line = lines[line].parent;
  if (line && ply === lines[line].game.moves.length) {
    updated[line] = { ...lines[line], game: next.game };
  } else {
    updated.push({ parent: line, start: ply, game: next.game });
    line = updated.length - 1;
  }
  return { lines: updated, line };
}
