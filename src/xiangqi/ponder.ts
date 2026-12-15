import type { Input, Jobs } from './analysisJobs';
import { canMove } from './engine/ChessPieceRule.js';
import { moveKey } from './engine/repetition.js';
import type { GridPoint } from './types';

export type PonderMove = { from: GridPoint; to: GridPoint };
type Search = (input: Input, signal: AbortSignal) => Promise<Jobs['move'] | null>;

// C++ also reserves mate scores for graph continuations beyond its 96-ply search stack.
export const cppMateThreshold = 998999 - 96 - 1000;

export function choosePonderReply(foreground: Jobs['move'], prepared?: Jobs['move']): Jobs['move'] {
  const actual = foreground.best;
  const ready = prepared?.best;
  if (!actual || foreground.timing.path !== 'cpp' || foreground.timing.book || foreground.timing.graph || foreground.timing.tablebase ||
      foreground.timing.proven || Math.abs(actual.score) >= cppMateThreshold) return foreground;
  if (!prepared || !ready || prepared.timing.path !== 'cpp' || prepared.timing.workers !== 1 ||
      prepared.timing.book || !Number.isFinite(ready.score) || !Number.isInteger(ready.depth) ||
      ready.depth < 0) return foreground;
  if (!prepared.timing.graph) {
    if (!ready.depth || ready.depth < actual.depth) return foreground;
    // These are two C++ searches of the same position, both scored for the AI.
    // At equal depth only switch to a different move for a strict score gain.
    if (ready.depth === actual.depth && (ready.score <= actual.score ||
        (ready.fx === actual.fx && ready.fy === actual.fy && ready.tx === actual.tx && ready.ty === actual.ty))) return foreground;
  }
  return { best: ready, timing: { ...foreground.timing, graph: prepared.timing.graph,
    teacherHint: prepared.timing.teacherHint, endgameHint: prepared.timing.endgameHint,
    proven: prepared.timing.proven, ponderMs: prepared.timing.searchMs } };
}

export function completedCppMove(input: Input, result: Jobs['move'] | null): PonderMove | null {
  const best = result?.best;
  if (!best || result.timing.path !== 'cpp' || result.timing.book || !Number.isFinite(best.score) ||
      !Number.isInteger(best.depth) || best.depth < 0 || (best.depth === 0 && !result.timing.graph)) return null;
  return legalSearchMove(input, best);
}

// Live play can also accept a legal book move or a depth-zero result.
export function legalSearchMove(input: Input, best: Jobs['move']['best']): PonderMove | null {
  if (!best) return null;
  const { fx, fy, tx, ty } = best;
  if (![fx, fy, tx, ty].every(Number.isInteger) || fx < 0 || fx > 8 || tx < 0 || tx > 8 ||
      fy < 0 || fy > 9 || ty < 0 || ty > 9) return null;
  const piece = input.board[fy][fx];
  if (!piece || (piece <= 7) !== input.red || input.banned?.includes(moveKey(fx, fy, tx, ty)) ||
      !canMove(input.board.slice().reverse(), 9-fy, fx, 9-ty, tx)) return null;
  return { from: { col: fx, row: fy }, to: { col: tx, row: ty } };
}

// Search each candidate's actual child as the AI, with the same rule history as a real turn.
export async function runPonder(
  input: Input, candidates: readonly PonderMove[], childFor: (move: PonderMove) => Input | null,
  signal: AbortSignal, search: Search, onReply: (move: PonderMove, result: Jobs['move']) => void,
) {
  const maxCandidates = 2;
  const replyMs = Math.max(50, Math.min(input.timeMs ?? 5000, 5000));
  const predictMs = Math.max(50, Math.min(300, Math.floor(replyMs / 5)));
  const excluded = new Set(input.banned);
  let tried = 0;

  async function probe(position: Input, timeMs: number) {
    try {
      return await search({ ...position, timeMs, cppThreads: 1, book: false }, signal);
    } catch (error) {
      if (signal.aborted) return null;
      throw error;
    }
  }

  for (let i = 0; i < (candidates.length || maxCandidates) && tried < maxCandidates; i++) {
    if (signal.aborted) return;
    let move: PonderMove | null = candidates[i];
    if (!move) {
      const root = { ...input, banned: [...excluded] };
      move = completedCppMove(root, await probe(root, predictMs));
      if (signal.aborted || !move) return;
    }
    const key = moveKey(move.from.col, move.from.row, move.to.col, move.to.row);
    if (excluded.has(key)) continue;
    excluded.add(key);
    tried++;
    const child = childFor(move);
    if (!child) continue;
    const response = await probe(child, replyMs);
    if (signal.aborted || !response) return;
    if (completedCppMove(child, response)) onReply(move, response);
  }
}
