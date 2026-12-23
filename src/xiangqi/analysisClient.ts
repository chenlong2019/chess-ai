import { requireOptionalNativeModule } from 'expo';
import { fetch as expoFetch } from 'expo/fetch';
import { Platform } from 'react-native';
import { compute } from './analysisJobs';
import type { Input, Jobs, OnIteration, SearchTiming } from './analysisJobs';
import { createCloudBookLookup } from './cloudBook';
import { searchTimedJsMove } from './timedJsMove';

import { normalizePikafishScore, pikafishCandidateMs, pikafishCandidateResult, pikafishHintRows, pikafishHintsMs, pikafishHintsMultiPv, pikafishMoveResult, pikafishQuickRows, pikafishQuickScanMs, pikafishRequestBody, pikafishScoreMs, type HintRow, type PikafishReply } from './pikafishReply';
import type { CandidateScore } from './candidateScheduler';
export type { HintRow } from './pikafishReply';

interface NativeReply extends PikafishReply {
  endgameHint?: number;
  blindTest?: boolean;
  book?: string;
  graph?: SearchTiming['graph'];
  hintDepth?: number;
  proven?: boolean;
}
interface NativeEngine {
  hintMaxDepth?: number;
  usesPikafish?: boolean;
  pikafishCandidateMoves?: boolean;
  begin(): number;
  cancel(id: number): void;
  search(id: number, request: object): Promise<NativeReply>;
  pikafishBegin(): number;
  pikafishCancel(id: number): void;
  searchPikafish(id: number, request: object): Promise<NativeReply>;
  pikafishScoreBegin?(): number;
  pikafishScoreCancel?(id: number): void;
  searchPikafishScore?(id: number, request: object): Promise<NativeReply>;
}

interface NativeTransport {
  begin(): number;
  cancel(id: number): void;
  search(id: number, request: object): Promise<NativeReply>;
}

const engine = Platform.OS === 'ios' ? requireOptionalNativeModule<NativeEngine>('XiangqiEngine') : null;
export const usesCpp = engine !== null;
export const usesPikafish = engine?.usesPikafish === true;

const cppTransport = (native: NativeEngine): NativeTransport => ({
  begin: () => native.begin(),
  cancel: id => native.cancel(id),
  search: (id, request) => native.search(id, request),
});
const pikafishTransport = (native: NativeEngine): NativeTransport => ({
  begin: () => native.pikafishBegin(),
  cancel: id => native.pikafishCancel(id),
  search: (id, request) => native.searchPikafish(id, request),
});
const scoreTransport = (native: NativeEngine): NativeTransport => ({
  begin: () => native.pikafishScoreBegin!(),
  cancel: id => native.pikafishScoreCancel!(id),
  search: (id, request) => native.searchPikafishScore!(id, request),
});
export const iosCloudBook = Platform.OS === 'ios' ? createCloudBookLookup('http', expoFetch) : null;

export async function requestCpp(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  if (!engine) throw Error('当前设备未安装 C++ 象棋引擎');
  return nativeSearch(cppTransport(engine), input, signal);
}

export const requestReviewSearch = requestCpp;

/** Pikafish never uses the C++ book/tablebase/ponder paths. */
export async function requestPikafish(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  if (!engine || !usesPikafish) throw Error('当前设备未安装 Pikafish 引擎');
  if (signal.aborted) throw Error('Search cancelled');
  const transport = pikafishTransport(engine);
  const request = transport.begin();
  const cancel = () => transport.cancel(request);
  signal.addEventListener('abort', cancel, {once:true});
  try {
    const budget = input.timeMs ?? 5000;
    const data = await transport.search(request, pikafishRequestBody(input, {timeMs: budget}));
    if (signal.aborted || data.error === 'cancelled') throw Object.assign(Error('Search cancelled'), {name:'AbortError'});
    return pikafishMoveResult(data, input, budget);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/** Incremental scheduler transport: quick MultiPV scan + one root move at a time. */
export const supportsCandidateScheduler = usesPikafish && !!engine && engine.pikafishCandidateMoves === true;

async function pikafishRequest(request: object, signal: AbortSignal): Promise<PikafishReply> {
  if (!engine || !usesPikafish) throw Error('当前设备未安装 Pikafish 引擎');
  if (signal.aborted) throw Error('Search cancelled');
  const transport = pikafishTransport(engine);
  const id = transport.begin();
  const cancel = () => transport.cancel(id);
  signal.addEventListener('abort', cancel, {once:true});
  try {
    const data = await transport.search(id, request);
    if (signal.aborted || data.error === 'cancelled') throw Object.assign(Error('Search cancelled'), {name:'AbortError'});
    return data;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/** Short MultiPV snapshot that seeds the candidate list (all lines kept). */
export async function requestPikafishQuickScan(input: Input, signal: AbortSignal): Promise<HintRow[]> {
  return pikafishQuickRows(await pikafishRequest(pikafishRequestBody(input, {
    hints: true, multiPv: pikafishHintsMultiPv(), timeMs: pikafishQuickScanMs(), quick: true,
  }), signal));
}

/** Single-PV deepening of one root move, using the same scheduler as the web. */
export async function requestPikafishCandidate(input: Input, move: string, signal: AbortSignal): Promise<CandidateScore> {
  return pikafishCandidateResult(await pikafishRequest(pikafishRequestBody(input, {
    moves: [move], timeMs: pikafishCandidateMs(),
  }), signal));
}

/** True when the native module exposes the dedicated score engine instance. */
export const supportsPikafishScore = usesPikafish && !!engine &&
  typeof engine.pikafishScoreBegin === 'function' && typeof engine.pikafishScoreCancel === 'function' &&
  typeof engine.searchPikafishScore === 'function';

/** Same single-PV, position-only score search as the web service's score pool. */
export async function requestPikafishEvaluation(input: Input, signal: AbortSignal) {
  if (!engine || !supportsPikafishScore) throw Error('当前设备未安装独立的 Pikafish 评分引擎');
  if (signal.aborted) throw Error('Search cancelled');
  const transport = scoreTransport(engine);
  const request = transport.begin();
  const cancel = () => transport.cancel(request);
  signal.addEventListener('abort', cancel, {once:true});
  try {
    const budget = pikafishScoreMs();
    const data = await transport.search(request, pikafishRequestBody(input, {pool: 'score', timeMs: budget}));
    if (signal.aborted || data.error === 'cancelled') throw Object.assign(Error('Search cancelled'), {name:'AbortError'});
    const result = pikafishMoveResult(data, input, budget);
    if (!result.best) throw Error('Pikafish 未返回评分');
    return result.best;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function requestPikafishScore(input: Input, signal: AbortSignal) {
  const {score, depth} = await requestPikafishEvaluation(input, signal);
  return {score, depth};
}

/** MultiPV candidate ranking from Pikafish, used by the candidate panel. */
export async function requestPikafishHints(input: Input, signal: AbortSignal): Promise<HintRow[]> {
  if (!engine || !usesPikafish) throw Error('当前设备未安装 Pikafish 引擎');
  if (signal.aborted) throw Error('Search cancelled');
  const transport = pikafishTransport(engine);
  const request = transport.begin();
  const cancel = () => transport.cancel(request);
  signal.addEventListener('abort', cancel, {once:true});
  try {
    const data = await transport.search(request, pikafishRequestBody(input, {
      hints: true, multiPv: pikafishHintsMultiPv(), timeMs: pikafishHintsMs(),
    }));
    if (signal.aborted || data.error === 'cancelled') throw Object.assign(Error('Search cancelled'), {name:'AbortError'});
    return pikafishHintRows(data);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function requestPonder(input: Input, signal: AbortSignal): Promise<Jobs['move'] | null> {
  if (!engine) return null;
  try {
    return await nativeSearch(cppTransport(engine), { ...input, book:false, cppThreads:1 }, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

export async function searchHintToDepth(input: Input, depth: number, signal: AbortSignal): Promise<Jobs['move'] | null> {
  if (signal.aborted) throw Error('Search cancelled');
  if (!Number.isInteger(depth) || depth < 1 || depth > 64) throw RangeError('Invalid hint depth');
  if (!engine || !Number.isInteger(engine.hintMaxDepth) || (engine.hintMaxDepth ?? 0) < 64) return null;
  try {
    return await nativeSearch(cppTransport(engine), input, signal, depth);
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    return null;
  }
}

async function nativeSearch(native: NativeTransport, input: Input, signal: AbortSignal, hintDepth?: number): Promise<Jobs['move']> {
  if (signal.aborted) throw Error('Search cancelled');
  const budget = hintDepth === undefined ? input.timeMs ?? 5000 : 0;
  const request = native.begin();
  const cancel = () => native.cancel(request);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const data = await native.search(request, {
      board: input.board.map(row => row.map(p => p.toString(16)).join('')).join('/'),
      black: !input.red, ...(hintDepth === undefined ? {timeMs:budget, book:input.book !== false, gameplaySearch:!!input.gameplaySearch} : {hintDepth, book:false}), threads: input.cppThreads ?? 'auto',
      banned: input.banned ?? [], history: input.history?.slice(-128).map(h => h.toString(16)) ?? [],
      ...(hintDepth === undefined && input.endgameHint !== undefined ? {endgameHint:input.endgameHint} : {}),
      ...(input.blindTest ? {blindTest:true} : {}),
      ...(input.reversible ? { reversible: input.reversible, quietPlies: input.reversible.moves.length } : {}),
    });
    if (signal.aborted || data.error === 'cancelled') throw Object.assign(Error('Search cancelled'), {name:'AbortError'});
    if (data.error) throw Error(data.error);
    if (input.blindTest && (data.blindTest !== true || data.graph || data.book || data.endgameHint !== undefined))
      throw Error('当前 C++ 引擎不支持无库测试，请更新引擎');
    if (hintDepth !== undefined && (data.hintDepth !== hintDepth || data.depth < 0 || data.depth > hintDepth ||
        (data.depth !== hintDepth && data.proven !== true && !data.graph))) throw Error('Incomplete hint search');
    const score = normalizePikafishScore(data.score, data.matePlies);
    if (!/^[0-8][0-9][0-8][0-9]$/.test(data.move) || !Number.isFinite(score) ||
        !Number.isInteger(data.depth)) throw Error('Invalid native search result');
    const [fx,fy,tx,ty] = Array.from(data.move, Number);
    return {best:{fx,fy,tx,ty,score,depth:data.depth}, timing:{
      path:'cpp',budget,searchMs:data.elapsedMs,workers:data.threads,graph:data.graph,nodes:data.nodes,
      ...(data.endgameHint !== undefined && data.endgameHint === input.endgameHint ? {endgameHint:data.endgameHint} : {}),
      ...(hintDepth === undefined ? {} : {proven:data.proven === true || !!data.graph}),
    }};
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function requestAnalysis<K extends keyof Jobs>(kind: K, input: Input, onIteration?: OnIteration, signal?: AbortSignal): Promise<Jobs[K]> {
  if (kind === 'move' && input.gameplaySearch) return await searchTimedJsMove(input, signal, onIteration) as Jobs[K];
  return compute(kind, input, false, onIteration);
}
