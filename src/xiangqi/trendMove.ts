import { cppMateThreshold, type PonderMove } from './ponder';
import type { ReviewAnalysisResult } from './reviewAnalysis';
import { namedMove, samePoint } from './studyInput';
import type { PieceColor } from './types';

export const lossLimits = {优:20, 良:50, 中:100, 差:200} as const;
export const moveGrades = ['官招', '优', '良', '中', '差', '错'] as const;
export type MoveGrade = typeof moveGrades[number];
export interface TrendMove {
  best: NonNullable<ReviewAnalysisResult['move']>;
  grade?: MoveGrade;
}

type Step = {turn: PieceColor; move: PonderMove; before: number[][]};

function matches(a: PonderMove, b: PonderMove) {
  return samePoint(a.from, b.from) && samePoint(a.to, b.to);
}

function gradeChange(before:number, after:number, mate:boolean): {grade:MoveGrade; reason:string} {
  if (after >= before) return {grade:'官招', reason:after === before ? '与首选同分' : '实战评分更高'};
  // Mate distances are not centipawns. Compare the outcomes from the mover's side.
  if (mate) {
    const outcome = (score:number) => Math.abs(score) >= cppMateThreshold ? Math.sign(score) : 0;
    if (outcome(after) === outcome(before)) return {grade:'优', reason:'胜负不变，杀棋距离变化'};
    return {grade:'错', reason:before >= cppMateThreshold ? '丢失必胜' : '转为必败'};
  }
  const loss = before - after;
  const grade = loss <= lossLimits.优 ? '优' : loss <= lossLimits.良 ? '良' : loss <= lossLimits.中 ? '中'
    : loss <= lossLimits.差 ? '差' : '错';
  return {grade, reason:'按失分评级'};
}

interface Assessment {
  move?: TrendMove;
  reason: string;
  comparisonPly?: number;
  /** Positive means the position improved for the player who moved. */
  moverChange?: number;
}

/** Point n evaluates the position *after* move n and predicts move n + 1. */
export function assessTrendMove(history: readonly Step[], points: readonly (ReviewAnalysisResult | undefined)[],
  ply: number): Assessment {
  const step = history[ply - 1], before = points[ply - 1];
  if (!step || !before) return {reason:'缺少走前分析'};
  if (before.terminal) return {reason:'走前已终局'};
  if (!before.move) return {reason:'缺少推荐着法'};
  const best = before.move;
  const matched = matches(step.move, best);
  // Playing the recommended move earns the star even if the next search isn't available yet.
  const direct: Assessment = matched
    ? {move:{best, grade:'官招'}, reason:before.forced ? '唯一合法着' : '命中首选'}
    : {move:{best}, reason:'缺少走前评分'};
  if (before.forced && !matched) return {move:{best}, reason:'实战与唯一合法着不符'};
  if (before.forced || before.redScore == null) return direct;

  // A forced reply often has no evaluation of its own. Its only legal child
  // has the same outcome, provided the record actually follows that reply.
  let index = ply, after = points[index];
  while (after?.forced && after.redScore == null && after.move && history[index] && matches(history[index].move, after.move)) {
    after = points[++index];
  }
  if (after?.redScore == null) return matched ? direct : {move:{best}, reason:'缺少走后评分'};
  // During automatic fallback the two searches may have different score scales.
  if (before.engine && after.engine && before.engine !== after.engine) {
    return matched ? direct : {move:{best}, reason:'前后引擎不同'};
  }
  const sign = step.turn === 'red' ? 1 : -1;
  const start = sign * before.redScore, end = sign * after.redScore;
  const mate = Math.abs(start) >= cppMateThreshold || Math.abs(end) >= cppMateThreshold;
  const comparison = {comparisonPly:index, moverChange:mate ? undefined : end - start};
  if (matched) return {...direct, ...comparison};
  const {grade,reason} = gradeChange(start,end,mate);
  return {...comparison, reason, move:{best:grade === '官招' ? namedMove(step.before, step.move) : best, grade}};
}

export function reviewTrendMove(history: readonly Step[], points: readonly (ReviewAnalysisResult | undefined)[],
  ply: number): TrendMove | undefined {
  return assessTrendMove(history, points, ply).move;
}
