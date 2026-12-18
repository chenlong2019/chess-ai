import type { Input, Jobs } from './analysisJobs';
import { MATE_SCORE } from './engine/chess-ai';
import { legalSearchMove } from './ponder';

/** A MultiPV root move with the engine's own score. */
export interface HintRow { move: string; score: number; depth: number; matePlies?: number }

/** Reply shape shared by the iOS native bridge and the local Pikafish service. */
export interface PikafishReply {
  error?: string;
  move: string;
  score: number;
  depth: number;
  elapsedMs: number;
  nodes?: number;
  threads: number;
  arenaRole?: string;
  matePlies?: number;
  candidates?: HintRow[];
}

/** Pikafish reports mates as +/-100000 with a ply distance; map to our MATE_SCORE scale. */
export function normalizePikafishScore(score: number, matePlies?: number): number {
  return matePlies !== undefined && Math.abs(score) === 100000
    ? Math.sign(score) * (MATE_SCORE - Math.max(0, matePlies)) : score;
}

/** MultiPV hints get their own budget: they are independent of the playing AI. */
export function pikafishHintsMs() {
  const value = Number(process.env.EXPO_PUBLIC_PIKAFISH_HINTS_MS);
  return Number.isFinite(value) && value >= 50 && value <= 60000 ? Math.round(value) : 1500;
}

export function pikafishHintsMultiPv() {
  const value = Number(process.env.EXPO_PUBLIC_PIKAFISH_MULTIPV);
  return Number.isInteger(value) && value >= 1 && value <= 128 ? value : 12;
}

/** The on-board score uses its own single-PV search, independent of MultiPV hints. */
export function pikafishScoreMs() {
  const value = Number(process.env.EXPO_PUBLIC_PIKAFISH_SCORE_MS);
  return Number.isFinite(value) && value >= 50 && value <= 60000 ? Math.round(value) : 1000;
}

/** The incremental candidate scheduler's quick MultiPV snapshot. */
export function pikafishQuickScanMs() {
  const value = Number(process.env.EXPO_PUBLIC_PIKAFISH_SCAN_MS);
  return Number.isFinite(value) && value >= 50 && value <= 60000 ? Math.round(value) : 300;
}

/** Budget for one root move's single-PV deepening. */
export function pikafishCandidateMs() {
  const value = Number(process.env.EXPO_PUBLIC_PIKAFISH_CANDIDATE_MS);
  return Number.isFinite(value) && value >= 50 && value <= 60000 ? Math.round(value) : 300;
}

export type PikafishPool = 'play' | 'analysis' | 'score';

/** Build the transport-independent request body for a Pikafish search. */
export function pikafishRequestBody(input: Input, opts: {hints?: boolean; multiPv?: number; timeMs?: number; pool?: PikafishPool; moves?: string[]; quick?: boolean} = {}) {
  const timeMs = opts.timeMs ?? input.timeMs ?? 5000;
  const banned = input.banned ?? [];
  // The FEN alone cannot convey repetition bans. Ask for one extra root line
  // per ban, keeping the original pool and time budget. A child search (moves)
  // is already on the opponent's turn, where these bans no longer apply.
  if (banned.length && !opts.hints && !opts.moves?.length) {
    opts = {...opts, pool: opts.pool ?? 'play', hints: true, multiPv: banned.length + 1, quick: true};
  }
  return {
    board: input.board.map(row => row.map(p => p.toString(16)).join('')).join('/'),
    black: !input.red,
    timeMs: Math.max(1, Math.min(60000, Math.round(timeMs))),
    ...(opts.pool ? {pool: opts.pool} : {}),
    ...(opts.hints ? {hints: true, multiPv: opts.multiPv ?? 12} : {}),
    ...(opts.quick ? {quick: true} : {}),
    ...(opts.moves?.length ? {moves: opts.moves} : {}),
    threads: input.arena?.threads ?? 1,
    ...(input.arena ? {arenaRole:input.arena.role, gameId:input.arena.gameId} : {}),
    banned,
    history: input.history?.slice(-128).map(h => h.toString(16)) ?? [],
    ...(input.reversible ? {reversible: input.reversible, quietPlies: input.reversible.moves.length} : {}),
  };
}

const movePattern = /^[0-8][0-9][0-8][0-9]$/;

function validRow(row: HintRow) {
  return row && typeof row.move === 'string' && movePattern.test(row.move) &&
    Number.isFinite(row.score) && Number.isInteger(row.depth) && row.depth >= 0;
}

function invalid(reply: PikafishReply, reason: string): never {
  throw Error(reply.error && reply.error !== 'cancelled' ? reply.error : reason);
}

/** Validate and normalize a bestmove reply into the project's Jobs['move']. */
export function pikafishMoveResult(reply: PikafishReply, input: Input, budget: number): Jobs['move'] {
  if (reply.error) invalid(reply, 'Pikafish 搜索失败');
  if (input.blindTest) throw Error('Pikafish 引擎不支持无库测试');
  // MultiPV scores live on the individual lines (the iOS top-level score can
  // be zero). Exclude illegal moves before choosing the deepest usable layer.
  const restricted = !!input.banned?.length;
  const rows = restricted && Array.isArray(reply.candidates) ? reply.candidates : [reply];
  let best: Jobs['move']['best'] = null;
  for (const row of rows) {
    if (!validRow(row)) continue;
    const score = normalizePikafishScore(row.score, row.matePlies);
    if (!Number.isFinite(score)) continue;
    const [fx, fy, tx, ty] = Array.from(row.move, Number);
    const move = {fx, fy, tx, ty, score, depth: row.depth};
    if (restricted && (!move.depth || !legalSearchMove(input, move))) continue;
    if (!best || move.depth > best.depth || (move.depth === best.depth && score > best.score)) best = move;
  }
  if (!best) invalid(reply, restricted ? 'Pikafish 未返回已完成搜索的合法着法' : 'Pikafish 未返回有效着法或评分');
  return {best, timing: {
    path: 'cpp', budget,
    searchMs: Number.isFinite(reply.elapsedMs) && reply.elapsedMs >= 0 ? reply.elapsedMs : undefined,
    workers: reply.threads,
    nodes: Number.isSafeInteger(reply.nodes) && (reply.nodes ?? -1) >= 0 ? reply.nodes : undefined,
  }};
}

/** Validate and normalize a MultiPV hints reply. */
export function pikafishHintRows(reply: PikafishReply): HintRow[] {
  if (reply.error) invalid(reply, 'Pikafish 搜索失败');
  if (!Array.isArray(reply.candidates)) throw Error('Pikafish 未返回候选着法');
  const rows = reply.candidates.filter(validRow);
  // Scores from different iterations are not comparable. Rank only the lines
  // that reached the deepest completed layer, and report that layer's score.
  const topDepth = rows.reduce((max, row) => Math.max(max, row.depth), 0);
  return rows.filter(row => row.depth === topDepth)
    .map(row => ({...row, score: normalizePikafishScore(row.score, row.matePlies)}));
}

/**
 * Quick-scan rows for the incremental scheduler. Unlike the completed
 * ranking, this keeps every PV line's own deepest iteration: the values are
 * only shallow starting points and each row is replaced by its own deep
 * single-PV search before it is treated as comparable.
 */
export function pikafishQuickRows(reply: PikafishReply): HintRow[] {
  if (reply.error) invalid(reply, 'Pikafish 搜索失败');
  if (!Array.isArray(reply.candidates)) throw Error('Pikafish 未返回候选着法');
  return reply.candidates.filter(validRow)
    .map(row => ({...row, score: normalizePikafishScore(row.score, row.matePlies)}))
    .sort((a, b) => b.score - a.score);
}

/**
 * Score of ONE root move after `position fen ... moves <move>`. The engine's
 * root is then the opponent's position, so its cp score is from the opponent's
 * point of view; flip it back to the mover's point of view used by the panel.
 */
export function pikafishCandidateResult(reply: PikafishReply): {score: number; depth: number; matePlies?: number} {
  if (reply.error) invalid(reply, 'Pikafish 搜索失败');
  if (!Number.isFinite(reply.score) || !Number.isInteger(reply.depth) || reply.depth < 0)
    invalid(reply, 'Pikafish 未返回有效评分');
  return {score: normalizePikafishScore(-reply.score, reply.matePlies), depth: reply.depth,
    ...(reply.matePlies !== undefined ? {matePlies: reply.matePlies} : {})};
}
