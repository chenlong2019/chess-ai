import { compareCandidateScores } from './engine/chess-ai.js';
import { moveKey } from './engine/repetition.js';
import type { GridPoint } from './types';

export interface RankedMove {
  name: string; score: number; depth: number; from: GridPoint; to: GridPoint;
  solved?: boolean;
}

export interface HintResult {
  move?: RankedMove; target?: number; proven?: boolean; error?: string;
}

export type CandidateRow = Omit<RankedMove, 'score'> & { score: number | null };

function key({ from, to }: Pick<RankedMove, 'from' | 'to'>) {
  return moveKey(from.col, from.row, to.col, to.row);
}

// Replace a move's old evaluation by its coordinates, even when its score fell.
// Never sort the array that is still being used by the background prediction.
export function rankCandidates(quick: readonly RankedMove[], reviewed: readonly RankedMove[], hint?: HintResult | null): CandidateRow[] {
  const byMove = new Map(quick.map(move => [key(move), move]));
  for (const move of reviewed) {
    const id = key(move);
    if (byMove.has(id)) byMove.set(id, move);
  }
  const best = hint?.move;
  if (best) {
    // A proved root outcome rules out more optimistic shallow estimates. Keep
    // all legal rows, but don't present those estimates as possible scores.
    if (hint.proven) {
      byMove.delete(key(best));
      const rest = [...byMove.values()].sort(compareCandidateScores);
      return [best, ...rest.filter(m => m.score <= best.score),
        ...rest.filter(m => m.score > best.score).map(m => ({ ...m, score: null }))];
    }
    const prior = byMove.get(key(best));
    if (!prior || (!prior.solved && best.depth >= prior.depth)) byMove.set(key(best), best);
  }
  return [...byMove.values()].sort(compareCandidateScores);
}

export function formatHint(recommendation: CandidateRow | undefined, hint?: HintResult | null) {
  if (!recommendation) return hint?.error ?? '正在分析…';
  if (hint?.error) return recommendation.name + ' · ' + hint.error;
  if (!hint?.move) return recommendation.name;
  if (hint.proven) return recommendation.name + ' · 已确定结果';
  const { name, depth } = hint.move;
  const progress = depth === hint.target ? `已完成 ${depth} 层` : `已完成 ${depth} / ${hint.target} 层，继续分析中`;
  return key(recommendation) === key(hint.move) ? `${name} · ${progress}` :
    `${recommendation.name} · ${recommendation.solved ? '残局图' : recommendation.depth + ' 层'}\n深搜首选 ${name} · ${progress}`;
}
