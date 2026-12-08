import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { compute } from './analysisJobs';
import type { Input, Jobs, OnIteration, SearchTiming } from './analysisJobs';

interface NativeReply {
  error?: string;
  move: string;
  score: number;
  depth: number;
  elapsedMs: number;
  threads: number;
  graph?: SearchTiming['graph'];
}
interface NativeEngine {
  begin(): number;
  cancel(id: number): void;
  search(id: number, request: object): Promise<NativeReply>;
}

const engine = Platform.OS === 'ios' ? requireOptionalNativeModule<NativeEngine>('XiangqiEngine') : null;
export const usesCpp = engine !== null;

export async function requestCpp(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  if (!engine) return requestAnalysis('move', input, undefined, signal);
  if (signal.aborted) throw Error('Search cancelled');
  const budget = input.timeMs ?? 5000;
  const request = engine.begin();
  const cancel = () => engine.cancel(request);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const data = await engine.search(request, {
      board: input.board.map(row => row.map(p => p.toString(16)).join('')).join('/'),
      black: !input.red, timeMs: budget, threads: input.cppThreads === 2 ? 2 : 1,
      banned: input.banned ?? [], history: input.history?.slice(-128).map(h => h.toString(16)) ?? [],
      ...(input.reversible ? { reversible: input.reversible, quietPlies: input.reversible.moves.length } : {}),
    });
    if (signal.aborted || data.error) throw Error(data.error ?? 'Search cancelled');
    if (!/^[0-8][0-9][0-8][0-9]$/.test(data.move) || !Number.isFinite(data.score) ||
        !Number.isInteger(data.depth)) throw Error('Invalid native search result');
    const [fx,fy,tx,ty] = Array.from(data.move, Number);
    return {best:{fx,fy,tx,ty,score:data.score,depth:data.depth}, timing:{
      path:'cpp',budget,searchMs:data.elapsedMs,workers:data.threads,graph:data.graph,
    }};
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function requestAnalysis<K extends keyof Jobs>(kind: K, input: Input, onIteration?: OnIteration, _signal?: AbortSignal): Promise<Jobs[K]> {
  return compute(kind, input, false, onIteration);
}
