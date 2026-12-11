import { chineseChessAI, rankMoves } from './engine/chess-ai';

export interface SearchEvaluation { score: number; depth: number }
export type OnIteration = (evaluation: SearchEvaluation) => void;

export interface SearchTiming {
  path: 'worker' | 'sync' | 'js' | 'cpp' | 'cloud';
  budget: number;
  searchMs?: number;
  nodes?: number;
  ponderMs?: number;
  proven?: boolean;
  book?: 'chessdb-opening' | 'chessdb-endgame';
  sixthMs?: number;
  workers?: number;
  graph?: { distance: number | null; cached: boolean; positions: number };
}
export interface Jobs {
  move: { best: ReturnType<typeof chineseChessAI>; timing: SearchTiming };
  hints: ReturnType<typeof rankMoves>;
}
export interface Input {
  reversible?: { origin: string; first: 'red'|'black'; moves: string[] };
  board: number[][]; red: boolean; ply?: number; history?: bigint[]; banned?: number[];
  book?: boolean; cloudBook?: 'opening' | 'endgame';
  /** In a human match, timeMs measures engine search independently of request latency. */
  gameplaySearch?: boolean;
  moveDeadline?: number; deepSearch?: boolean; timeMs?: number; parallel?: boolean; rootHalf?: number; cppThreads?: 'auto' | 1 | 2 | 4;
}

export function compute<K extends keyof Jobs>(kind: K, { board, red, history, banned, book, moveDeadline, deepSearch, timeMs, rootHalf, gameplaySearch }: Input, background = false, onIteration?: OnIteration): Jobs[K] {
  if (kind === 'hints') {
    const candidateBudget = Math.max(50, Math.min(2000, timeMs ?? 800));
    return rankMoves(board, red, candidateBudget, banned) as Jobs[K];
  }
  const timeLeft = moveDeadline === undefined ? (gameplaySearch ? timeMs ?? 5000 : 200) : moveDeadline - Date.now();

  // Long searches belong on the worker. Synchronous fallback shares the input thread.
  const timeLimit = Math.max(0, Math.min(timeLeft, timeMs ?? 5000, background ? Infinity : 200));
  const start = performance.now();
  let sixthMs: number | undefined;
  const best = timeLimit < 50 ? null : chineseChessAI(board, red, { maxDepth: 32, timeLimit, nullMove: true,
    book, rootHalf, exchangeReview: rootHalf === undefined, softTimeLimit: deepSearch ? 56000 : 4200,
    aspiration: timeLimit >= 3000, history, banned, onIteration: (info: SearchEvaluation) => {
      if (info.depth === 6) sixthMs = Math.round(performance.now() - start);
      onIteration?.(info);
    } });
  return { best, timing: { path: background ? 'worker' : 'sync', budget: timeLimit,
    searchMs: Math.round(performance.now() - start), sixthMs } } as Jobs[K];
}
