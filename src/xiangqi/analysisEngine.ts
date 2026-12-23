import type { Input, Jobs } from './analysisJobs';
import { requestAnalysis, requestPikafish, requestPikafishCandidate, requestPikafishHints, requestPikafishQuickScan, requestPikafishEvaluation, requestReviewSearch, supportsCandidateScheduler, supportsPikafishScore, usesCpp, usesPikafish } from './analysisClient';
import { runCandidateScheduler, type SchedulerRow } from './candidateScheduler';
import type { HintRow } from './pikafishReply';
import type { RankedMove } from './candidateMoves';
import { canMove } from './engine/ChessPieceRule';
import { moveToString } from './engine/chess-ai.js';
import { moveKey } from './engine/repetition';
import { engineLabels } from './gameEngine';

/**
 * The engine used by study tools (trend chart, self-analysis, candidate panel
 * and the on-board score). It is deliberately separate from the red/black
 * EngineSettings: choosing a playing AI must never change how a position is
 * evaluated for the human.
 */
export type AnalysisEngine = 'auto' | 'cpp' | 'js' | 'pikafish';

export function analysisEngineSetting(saved: {analysisEngine?: AnalysisEngine} = {}): {analysisEngine: AnalysisEngine} {
  const value = saved.analysisEngine;
  return {analysisEngine: value === 'cpp' || value === 'js' || value === 'pikafish' ? value : 'auto'};
}

export const analysisEngines: readonly AnalysisEngine[] = ['auto', 'cpp', 'pikafish', 'js'];
export const analysisEngineLabels = engineLabels;

/** Options that can actually run on this device. */
export function availableAnalysisEngines(): AnalysisEngine[] {
  return analysisEngines.filter(choice => choice !== 'pikafish' || usesPikafish);
}

export function resolvedAnalysisEngine(choice: AnalysisEngine): 'cpp' | 'js' | 'pikafish' {
  if (choice === 'pikafish') return 'pikafish';
  if (choice === 'js') return 'js';
  return usesCpp ? 'cpp' : 'js';
}

const cancelled = () => Object.assign(Error('分析已取消'), {name: 'AbortError'});

/** One position search for the trend chart and self-analysis. */
export async function searchAnalysisMove(choice: AnalysisEngine, input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  if (signal.aborted) throw cancelled();
  const engine = resolvedAnalysisEngine(choice);
  if (engine === 'pikafish') return requestPikafish(input, signal);
  if (engine === 'js') return requestAnalysis('move', input, undefined, signal);
  if (choice === 'cpp') return requestReviewSearch(input, signal);
  // auto: prefer the native engine, but keep studying on JS if it is unavailable.
  try {
    return await requestReviewSearch(input, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return requestAnalysis('move', input, undefined, signal);
  }
}

/**
 * Candidate moves scored by the analysis engine. JS/C++ keep the existing
 * local ranking; Pikafish uses MultiPV so every row carries a real NNUE score.
 */
/** Pikafish rows -> panel rows, with the project's move rules and bans applied. */
function pikafishRankedMoves(rows: readonly HintRow[], input: Input): RankedMove[] {
  const rules = input.board.slice().reverse();
  return rows.filter(row => {
    const [fx, fy, tx, ty] = Array.from(row.move, Number);
    const piece = input.board[fy]?.[fx];
    if (!piece || (piece <= 7) !== input.red || input.banned?.includes(moveKey(fx, fy, tx, ty))) return false;
    return canMove(rules, 9 - fy, fx, 9 - ty, tx);
  }).map(row => {
    const [fx, fy, tx, ty] = Array.from(row.move, Number);
    return {name: moveToString({fx, fy, tx, ty, piece: input.board[fy][fx]}),
      score: row.score, depth: row.depth,
      from: {col: fx, row: fy}, to: {col: tx, row: ty}};
  });
}

export async function requestEngineHints(choice: AnalysisEngine, input: Input, signal: AbortSignal): Promise<RankedMove[]> {
  if (signal.aborted) throw cancelled();
  if (choice === 'pikafish' && usesPikafish) return pikafishRankedMoves(await requestPikafishHints(input, signal), input);
  return requestAnalysis('hints', input, undefined, signal);
}

/**
 * Incremental candidate analysis used by the panel. Both platforms run the
 * same scheduler; only the transport differs. A new position aborts the
 * signal, which stops the loop before the next single-PV request is sent.
 */
export function hasCandidateScheduler(choice: AnalysisEngine): boolean {
  return choice === 'pikafish' && usesPikafish && supportsCandidateScheduler;
}

export async function runEngineCandidateAnalysis(
  choice: AnalysisEngine, input: Input, onRows: (moves: RankedMove[]) => void, signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw cancelled();
  if (!hasCandidateScheduler(choice)) {
    const moves = await requestEngineHints(choice, input, signal);
    if (!signal.aborted) onRows(moves);
    return;
  }
  await runCandidateScheduler({
    quickScan: s => requestPikafishQuickScan(input, s),
    searchOne: (move, s) => requestPikafishCandidate(input, move, s),
  }, (rows: readonly SchedulerRow[]) => {
    if (!signal.aborted) onRows(pikafishRankedMoves(rows, input));
  }, signal);
}

export interface AnalysisScore { score: number; depth: number; fx: number; fy: number; tx: number; ty: number }

/**
 * True when the score line has its own single-PV search rather than reusing
 * the MultiPV candidate ranking. Both platforms call the same
 * `requestAnalysisScore` path; only the transport's ability to isolate an
 * engine instance differs.
 */
export function hasIndependentScore(choice: AnalysisEngine): boolean {
  return choice === 'pikafish' && usesPikafish && supportsPikafishScore;
}

/**
 * The on-board score line, when the platform can run it independently of the
 * MultiPV candidate ranking. A single PV reaches ~20 layers in 1 second,
 * whereas 12 equal-depth PV lines only reach ~16 in 1.5 seconds. The search
 * only sees the current position: it never reads the playing AI's result, so
 * it can later serve as a reference for judging another engine's moves.
 */
export async function requestAnalysisScore(choice: AnalysisEngine, input: Input, signal: AbortSignal): Promise<AnalysisScore | null> {
  if (!hasIndependentScore(choice)) return null;
  return requestPikafishEvaluation(input, signal);
}

export function analysisEngineName(choice: AnalysisEngine): string {
  return analysisEngineLabels[resolvedAnalysisEngine(choice)];
}
