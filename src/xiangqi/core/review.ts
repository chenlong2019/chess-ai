import type { AnalysisEngine, searchAnalysisMove } from '../analysisEngine';
import { engineLabels as analysisEngineLabels } from '../gameEngine';
import type { Input } from '../analysisJobs';
import { MATE_SCORE } from '../engine/chess-ai.js';
import { isCheck } from '../engine/ChessPieceRule.js';
import { drawReason, reversibleHistory } from '../engine/draw.js';
import { repetitionBans } from '../engine/repetition.js';
import { maxMoveTimeMs } from '../moveTime';
import { completedCppMove, cppMateThreshold, legalSearchMove } from '../ponder';
import { encode } from '../setup';
import { namedMove } from '../studyInput';
import { advancePosition, findMove, type restoreGameRecord } from './position';

type Review = ReturnType<typeof restoreGameRecord>['restored'];
type ReviewPosition = Pick<Review,'pieces'|'turn'|'history'> & {board:number[][]};
type Prediction = ReturnType<typeof namedMove>;
const budgets = {normal:1000, deep:5000, precise:60000};
export type ReviewAnalysisMode = keyof typeof budgets;
export const defaultTrendTimeMs = 300;
export function validTrendTimeMs(ms: number) {
  return Number.isInteger(ms) && ms >= 50 && ms <= maxMoveTimeMs;
}

export interface ReviewAnalysisResult {
  ply: number;
  redScore: number | null;
  engine?: Exclude<AnalysisEngine, 'auto'>;
  terminal?: string;
  forced?: boolean;
  depth: number;
  move?: Prediction;
  reply?: {move:Prediction} | {terminal:string} | {error:string};
  elapsedMs?: number;
  nodes?: number;
  workers?: number;
  banned?: ReadonlyMap<number, string>;
  proven?: boolean;
}

// An imported result can describe resignation or agreement. Study the actual
// position, including the rule history on the chosen branch through this ply.
export function inspect({pieces,turn}: Pick<Review,'pieces'|'turn'>, board: number[][], history: Review['history']) {
  const bans = repetitionBans(history, pieces, board, turn);
  const rules = board.slice().reverse();
  const opponent = turn === 'red' ? 'black' : 'red';
  const otherKing = pieces.some(piece => piece.kind === 'king' && piece.color === opponent);
  const first = otherKing ? findMove(pieces, rules, turn, bans) : null;
  let outcome: {redScore:number; terminal:string} | undefined;
  if (!first) {
    const winner = otherKing ? opponent : turn;
    const missingKing = !otherKing || !pieces.some(piece => piece.kind === 'king' && piece.color === turn);
    const reason = bans.size && findMove(pieces, rules, turn, new Map()) ? '无棋规允许的着法'
      : missingKing || isCheck(rules, turn === 'red') ? '绝杀' : '困毙';
    outcome = {redScore:winner === 'red' ? MATE_SCORE : -MATE_SCORE, terminal:(winner === 'red' ? '红胜' : '黑胜') + ' · ' + reason};
  } else {
    const draw = drawReason(board, turn, history);
    if (draw) outcome = {redScore:0, terminal:'和棋 · ' + ({threefold:'三次重复局面','60 non-capture plies':'连续60手未吃子',
      'no attacking material':'双方均无攻击子力'}[draw])};
  }
  return {first, bans, outcome};
}

const cancelled = () => Object.assign(Error('分析已取消'), {name:'AbortError'});
const timedOut = () => Error('分析超时，引擎未及时返回结果');

function positionAt(review: Review, ply: number): ReviewPosition {
  if (!Number.isInteger(ply) || ply < 0 || ply > review.history.length) throw Error('分析手数无效');
  const history = review.history.slice(0, ply);
  const {pieces,turn} = review.history[ply] ?? review;
  return {pieces,turn,history,board:review.history[ply]?.before ?? history.at(-1)?.after ?? encode(pieces)};
}

function afterPrediction(position: ReviewPosition, move: Prediction): ReviewPosition {
  const {pieces,snapshot} = advancePosition(position, move.from, move.to, false);
  return {pieces,turn:position.turn==='red' ? 'black' : 'red',board:snapshot.after,history:[...position.history,snapshot]};
}

async function analyzePosition(search:typeof searchAnalysisMove, position: ReviewPosition, deadline: number, budget: number,
  signal: AbortSignal, engine: AnalysisEngine, fixedSearchMs?: number, arena?: Input['arena']): Promise<ReviewAnalysisResult> {
  if (signal.aborted) throw cancelled();
  const {history,board}=position;
  const ply=history.length;
  const {first,bans,outcome} = inspect(position, board, history);
  const restrictions = bans.size ? {banned:bans} : {};
  if (outcome) return {ply, ...outcome, ...restrictions, depth:0, proven:true};
  if (!first) throw Error('当前局面没有可用着法');
  const red = position.turn === 'red';
  if (first.only) {
    const move = namedMove(board, first);
    const next = afterPrediction(position, move);
    const child = inspect(next, next.board, next.history);
    const score = child.outcome?.redScore;
    return {ply, move, ...restrictions, forced:true, depth:0, proven:!!child.outcome,
      redScore:score === undefined ? null : score - Math.sign(score)};
  }

  const input: Input = {board, red, ply, book:false, cppThreads:'auto',
    banned:[...bans.keys()], history:history.slice(-128).map(step => step.hash),
    reversible:reversibleHistory(board, position.turn, history)};
  // Benchmark the full per-move budget, including JS searches in cancellable workers.
  if (arena) {
    input.arena = arena;
    input.gameplaySearch = true;
    input.deepSearch = true;
  }
  const remaining = Math.floor(deadline - performance.now());
  // Self-analysis shares a deadline across two moves. Trend searches have a fixed engine budget.
  input.timeMs = fixedSearchMs ?? remaining - Math.min(250, Math.floor(budget * 0.2));
  if (remaining <= 0 || input.timeMs < 50) throw timedOut();
  const controller = new AbortController();
  let interrupt!: (error: Error) => void;
  const stopped = new Promise<never>((_, reject) => { interrupt = reject; });
  const stop = (error: Error) => { interrupt(error); controller.abort(); };
  const cancel = () => stop(cancelled());
  signal.addEventListener('abort', cancel, {once:true});
  const timer = setTimeout(() => stop(timedOut()), remaining);
  try {
    const result = await Promise.race([search(engine, input, controller.signal), stopped]);
    if (signal.aborted) throw cancelled();
    const source = engine === 'auto' ? (result.timing.path === 'cpp' ? 'cpp' : 'js') : engine;
    const move = source === 'js' ? legalSearchMove(input, result.best) : completedCppMove(input, result);
    if (!move || !result.best) throw Error(analysisEngineLabels[source] + ' 未返回已完成搜索的合法着法');
    const {score,depth} = result.best;
    const provenMate = Math.abs(score) >= cppMateThreshold;
    if (!provenMate && performance.now() >= deadline) throw timedOut();
    return {ply, engine:source, move:namedMove(board, move), redScore:red || score === 0 ? score : -score, depth,
      proven:!!result.timing.graph || !!result.timing.proven || provenMate,
      ...restrictions, workers:result.timing.workers ?? (arena && source === 'js' ? 1 : undefined),
      nodes:result.timing.nodes ?? (arena && source === 'js' ? result.best.finalindex : undefined), elapsedMs:result.timing.searchMs};
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export async function analyzeWith(search:typeof searchAnalysisMove,review: Review, ply: number, mode: ReviewAnalysisMode | number,
  signal: AbortSignal, engine: AnalysisEngine = 'auto', arena?: Input['arena']) {
  if (typeof mode === 'number') {
    if (!validTrendTimeMs(mode)) throw Error('每步用时应为 0.05 至 60 秒');
    // Allow for native bridge or HTTP latency without subtracting it from a short engine search.
    const graceMs = arena ? 6000 : 500;
    return analyzePosition(search,positionAt(review,ply), performance.now()+mode+graceMs, mode, signal, engine, mode, arena);
  }
  const budget=budgets[mode];
  return analyzePosition(search,positionAt(review,ply), performance.now()+budget, budget, signal, engine);
}

// The chosen move and its conditional reply share one analysis budget. Unused
// time after a forced or early first move can all be used for the reply.
export async function analyzeLineWith(search:typeof searchAnalysisMove,review: Review, ply: number, mode: ReviewAnalysisMode,
  signal: AbortSignal, onFirst: (point: ReviewAnalysisResult) => void,
  engine: AnalysisEngine = 'auto'): Promise<ReviewAnalysisResult> {
  const start=performance.now(), budget=budgets[mode], deadline=start+budget;
  const position=positionAt(review,ply);
  const firstBudget=Math.floor(budget*2/3);
  const first=await analyzePosition(search,position,start+firstBudget,firstBudget,signal,engine);
  if (signal.aborted) throw cancelled();
  if (!first.move) return first;
  onFirst(first);
  const child=afterPrediction(position,first.move);
  try {
    const answer=await analyzePosition(search,child,deadline,Math.max(0,deadline-performance.now()),signal,engine);
    if (signal.aborted) throw cancelled();
    if (answer.move) return {...first,reply:{move:answer.move}};
    return {...first,reply:{terminal:answer.terminal!}};
  } catch (error) {
    if (signal.aborted) throw cancelled();
    return {...first,reply:{error:error instanceof Error ? error.message : '应对搜索中断'}};
  }
}
