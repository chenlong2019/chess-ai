import { requireOptionalNativeModule } from 'expo';
import { fetch as expoFetch } from 'expo/fetch';
import { Platform } from 'react-native';
import { compute } from './analysisJobs';
import type { Input, Jobs, OnIteration, SearchTiming } from './analysisJobs';
import { createCloudBookLookup } from './cloudBook';
import { searchTimedJsMove } from './timedJsMove';

interface NativeReply {
  endgameHint?: number;
  blindTest?: boolean;
  book?: string;
  error?: string;
  move: string;
  score: number;
  depth: number;
  elapsedMs: number;
  nodes?: number;
  threads: number;
  graph?: SearchTiming['graph'];
  hintDepth?: number;
  proven?: boolean;
}
interface NativeEngine {
  hintMaxDepth?: number;
  usesPikafish?: boolean;
  begin(): number;
  cancel(id: number): void;
  search(id: number, request: object): Promise<NativeReply>;
  pikafishBegin(): number;
  pikafishCancel(id: number): void;
  searchPikafish(id: number, request: object): Promise<NativeReply>;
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
export const iosCloudBook = Platform.OS === 'ios' ? createCloudBookLookup('http', expoFetch) : null;

export async function requestCpp(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  if (!engine) throw Error('当前设备未安装 C++ 象棋引擎');
  return nativeSearch(cppTransport(engine), input, signal);
}

export async function requestPikafish(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  if (!engine || !usesPikafish) throw Error('当前设备未安装 Pikafish 引擎');
  return nativeSearch(pikafishTransport(engine), input, signal);
}

export const requestReviewSearch = requestCpp;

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
    if (!/^[0-8][0-9][0-8][0-9]$/.test(data.move) || !Number.isFinite(data.score) ||
        !Number.isInteger(data.depth)) throw Error('Invalid native search result');
    const [fx,fy,tx,ty] = Array.from(data.move, Number);
    return {best:{fx,fy,tx,ty,score:data.score,depth:data.depth}, timing:{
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
