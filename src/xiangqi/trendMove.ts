import { cppMateThreshold, type PonderMove } from './ponder';
import type { ReviewAnalysisResult } from './reviewAnalysis';
import { namedMove, samePoint } from './studyInput';
import type { PieceColor } from './types';

export type MoveGrade = '官招' | '优' | '良' | '中' | '差' | '错';
export interface TrendMove {
  best: NonNullable<ReviewAnalysisResult['move']>;
  grade?: MoveGrade;
}

type Step = {turn: PieceColor; move: PonderMove; before: number[][]};

function matches(a: PonderMove, b: PonderMove) {
  return samePoint(a.from, b.from) && samePoint(a.to, b.to);
}

function gradeLoss(before: number, after: number): MoveGrade {
  if (after >= before) return '官招';
  // Mate distances are not centipawns. Compare the outcomes from the mover's side.
  if (Math.abs(before) >= cppMateThreshold || Math.abs(after) >= cppMateThreshold) {
    const outcome = (score: number) => Math.abs(score) >= cppMateThreshold ? Math.sign(score) : 0;
    return outcome(after) < outcome(before) ? '错' : '优';
  }
  const loss = before - after;
  if (loss <= 20) return '优';
  if (loss <= 50) return '良';
  if (loss <= 100) return '中';
  if (loss <= 200) return '差';
  return '错';
}

/** Point n evaluates the position *after* move n and predicts move n + 1. */
export function reviewTrendMove(history: readonly Step[], points: readonly (ReviewAnalysisResult | undefined)[],
  ply: number): TrendMove | undefined {
  const step = history[ply - 1], before = points[ply - 1];
  if (!step || !before?.move || before.terminal) return;
  const best = before.move;
  if (matches(step.move, best)) return {best, grade:'官招'};
  if (before.forced || before.redScore == null) return {best};

  // A forced reply often has no evaluation of its own. Its only legal child
  // has the same outcome, provided the record actually follows that reply.
  let index = ply, after = points[index];
  while (after?.forced && after.redScore == null && after.move && history[index] && matches(history[index].move, after.move)) {
    after = points[++index];
  }
  if (after?.redScore == null) return {best};
  // During automatic fallback the two searches may have different score scales.
  if (before.engine && after.engine && before.engine !== after.engine) return {best};
  const sign = step.turn === 'red' ? 1 : -1;
  const grade = gradeLoss(sign * before.redScore, sign * after.redScore);
  return {best:grade === '官招' ? namedMove(step.before, step.move) : best, grade};
}
