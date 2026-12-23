import { searchService } from './core/cpp';
import { forcedWinDistance } from './engine/chess-ai';
import { compute } from './analysisJobs';
import type { Input, Jobs, OnIteration } from './analysisJobs';
import { searchTimedJsMove } from './timedJsMove';

import { pikafishCandidateMs, pikafishCandidateResult, pikafishHintRows, pikafishHintsMs, pikafishHintsMultiPv, pikafishMoveResult, pikafishQuickRows, pikafishQuickScanMs, pikafishRequestBody, pikafishScoreMs, type HintRow, type PikafishReply } from './pikafishReply';
import type { CandidateScore } from './candidateScheduler';

export const usesCpp = true;
/** Web uses the local `npm run pikafish:serve` service instead of a native module. */
export const usesPikafish = true;

// Web book access is handled by the configured C++ service.
export const iosCloudBook: ReturnType<typeof import('./cloudBook').createCloudBookLookup> | null = null;

const serviceEndpoint = () => process.env.EXPO_PUBLIC_CHESS_CPP_URL ??
  `http://${window.location.hostname}:${process.env.EXPO_PUBLIC_CHESS_CPP_PORT ?? '8787'}`;
// Metro and the deployed site both proxy /pikafish. A phone cannot access the PC's loopback port.
const pikafishEndpoint = () => process.env.EXPO_PUBLIC_PIKAFISH_URL ??
  (process.env.EXPO_PUBLIC_PIKAFISH_PORT
    ? `http://${window.location.hostname}:${process.env.EXPO_PUBLIC_PIKAFISH_PORT}`
    : '/pikafish');
const cancelled = () => Object.assign(Error('Search cancelled'), {name:'AbortError'});

/** Probe the selected services before a test, especially older fixed-thread Pikafish servers. */
export async function arenaService(engine:'cpp'|'pikafish', signal:AbortSignal) {
  const cpp = engine==='cpp';
  const url = cpp ? serviceEndpoint() : pikafishEndpoint();
  const offline = cpp ? 'C++ 服务未连接，请运行 npm run engine:serve' : 'Pikafish 服务未连接，请运行 npm run pikafish:serve';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort',cancel,{once:true});
  // Same-origin probes can queue behind other first-load assets.
  const timer = setTimeout(cancel, url.startsWith('/') ? 15000 : 3000);
  try {
    const response = await fetch(url+'/health',{signal:controller.signal});
    const info = await response.json();
    if (!response.ok || info.engine !== (cpp ? 'chess-cpp' : 'pikafish')) return {error:offline};
    if (!cpp && !info.arenaThreads) return {error:'Pikafish 服务版本过旧，请重启 npm run pikafish:serve'};
    return {limit:Math.min(32,cpp ? info.pool : info.arenaThreads),version:cpp ? info.model ?? info.evaluator : info.version};
  } catch {
    return {error:offline};
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',cancel);
  }
}

async function pikafishService(body: ReturnType<typeof pikafishRequestBody>, signal: AbortSignal): Promise<PikafishReply> {
  if (signal.aborted) throw cancelled();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, {once:true});
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; cancel(); }, (body.timeMs ?? 5000) + 5000);
  try {
    const response = await fetch(pikafishEndpoint() + '/api/search', {method:'POST',
      headers:{'Content-Type':'application/json'}, signal: controller.signal, body: JSON.stringify(body)});
    const data = await response.json();
    if (signal.aborted || response.status === 499 || data.error === 'cancelled' || data.cancelled === true) throw cancelled();
    if (!response.ok || data.error) throw Error(data.error || `Pikafish 服务 HTTP ${response.status}`);
    return data as PikafishReply;
  } catch (error) {
    if (signal.aborted || controller.signal.aborted) {
      if (timedOut) throw Error('Pikafish 服务搜索超时');
      throw cancelled();
    }
    if (error instanceof TypeError) throw Error('无法连接 Pikafish 服务，请先运行 npm run pikafish:serve');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}

export async function requestPikafish(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  const budget = input.timeMs ?? 5000;
  const reply = await pikafishService(pikafishRequestBody(input, {timeMs: budget}), signal);
  if (input.arena && reply.arenaRole !== input.arena.role) throw Error('请重启新版 Pikafish 服务以支持独立对弈测试');
  return pikafishMoveResult(reply, input, budget);
}

export async function requestPikafishHints(input: Input, signal: AbortSignal): Promise<{move: string; score: number; depth: number}[]> {
  const reply = await pikafishService(pikafishRequestBody(input, {
    hints: true, multiPv: pikafishHintsMultiPv(), timeMs: pikafishHintsMs(),
  }), signal);
  return pikafishHintRows(reply);
}

/** Web can route incremental candidate searches to the analysis pool. */
export const supportsCandidateScheduler = true;

/** Short MultiPV snapshot that seeds the candidate list. */
export async function requestPikafishQuickScan(input: Input, signal: AbortSignal): Promise<HintRow[]> {
  const reply = await pikafishService(pikafishRequestBody(input, {
    hints: true, multiPv: pikafishHintsMultiPv(), timeMs: pikafishQuickScanMs(), pool: 'analysis', quick: true,
  }), signal);
  return pikafishQuickRows(reply);
}

/** Single-PV deepening of one root move; score is flipped in pikafishReply. */
export async function requestPikafishCandidate(input: Input, move: string, signal: AbortSignal): Promise<CandidateScore> {
  const reply = await pikafishService(pikafishRequestBody(input, {
    moves: [move], timeMs: pikafishCandidateMs(), pool: 'analysis',
  }), signal);
  return pikafishCandidateResult(reply);
}

/** Web has a dedicated engine pool for the deeper single-PV score search. */
export const supportsPikafishScore = true;

export async function requestPikafishEvaluation(input: Input, signal: AbortSignal) {
  const budget = pikafishScoreMs();
  const reply = await pikafishService(pikafishRequestBody(input, {pool: 'score', timeMs: budget}), signal);
  const result = pikafishMoveResult(reply, input, budget);
  if (!result.best) throw Error('Pikafish 未返回评分');
  return result.best;
}

export async function requestPikafishScore(input: Input, signal: AbortSignal) {
  const {score, depth} = await requestPikafishEvaluation(input, signal);
  return {score, depth};
}

export async function requestReviewSearch(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  try {
    return await searchService(serviceEndpoint(), input, signal);
  } catch (error) {
    if (!signal.aborted && error instanceof TypeError) throw Error('无法连接 C++ 象棋引擎');
    throw error;
  }
}

export async function requestCpp(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  if (input.gameplaySearch) return requestReviewSearch(input, signal);
  const shortDeadline = (input.timeMs ?? Infinity) <= 1000 ? input.moveDeadline : undefined;
  return timedServiceSearch(input, signal, shortDeadline);
}

export async function requestPonder(input: Input, signal: AbortSignal): Promise<Jobs['move'] | null> {
  try {
    return await timedServiceSearch({ ...input, book:false, cloudBook:undefined, cppThreads:1 }, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

async function timedServiceSearch(input: Input, signal: AbortSignal, shortDeadline?: number): Promise<Jobs['move']> {
  const endpoint = serviceEndpoint();
  const remote = new AbortController();
  const cancel = () => remote.abort();
  if (signal.aborted) throw Error('Search cancelled');
  signal.addEventListener('abort', cancel, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (shortDeadline !== undefined) {
      const left = shortDeadline - Date.now();
      const timeMs = Math.min(input.timeMs ?? left, left);
      if (timeMs < 50) throw Error('Insufficient search time');
      timeout = setTimeout(cancel, left);
      return await searchService(endpoint, { ...input, timeMs }, remote.signal);
    }
    timeout = setTimeout(cancel, 750);
    const health = await fetch(endpoint + '/health', { signal: remote.signal });
    if (!health.ok || (await health.json()).engine !== 'chess-cpp') throw Error('Engine unavailable');
    clearTimeout(timeout);
    timeout = setTimeout(cancel, Math.max(1, (input.moveDeadline ?? Date.now() + (input.timeMs ?? 5000)) - Date.now() + 500));
    return await searchService(endpoint, input, remote.signal);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}

let fixedDepthEndpoint: string | undefined;

async function supportsFixedDepth(endpoint: string, signal: AbortSignal) {
  const healthAbort = new AbortController();
  const cancel = () => healthAbort.abort();
  signal.addEventListener('abort', cancel, {once:true});
  const timeout = setTimeout(cancel, 750);
  try {
    if (signal.aborted) return false;
    const health = await fetch(endpoint + '/health', {signal:healthAbort.signal});
    const info = health.ok ? await health.json() : null;
    return info?.engine === 'chess-cpp' && Number.isInteger(info.hintMaxDepth) && info.hintMaxDepth >= 64;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}

export async function searchHintToDepth(input: Input, depth: number, signal: AbortSignal): Promise<Jobs['move'] | null> {
  if (signal.aborted) throw Error('Search cancelled');
  if (!Number.isInteger(depth) || depth < 1 || depth > 64) throw RangeError('Invalid hint depth');
  try {
    const endpoint = serviceEndpoint();
    if (fixedDepthEndpoint !== endpoint) {
      if (!await supportsFixedDepth(endpoint, signal) || signal.aborted) return null;
      fixedDepthEndpoint = endpoint;
    }
    const result = await searchService(endpoint, input, signal, depth);
    if (signal.aborted) throw Error('Search cancelled');
    return result;
  } catch (error) {
    if (signal.aborted) throw error;
    fixedDepthEndpoint = undefined;
    return null;
  }
}

let worker: Worker | undefined;
let unavailable = false;
let sequence = 0;
const pending = new Map<number, { accept: (result: unknown) => void; onIteration?: OnIteration; retry: () => void }>();

function fallback() {
  unavailable = true;
  worker?.terminate();
  worker = undefined;
  const jobs = Array.from(pending.values());
  pending.clear();
  jobs.forEach(job => job.retry());
}

export function requestAnalysis<K extends keyof Jobs>(kind: K, input: Input, onIteration?: OnIteration, signal?: AbortSignal): Promise<Jobs[K]> {
  return new Promise(resolve => {
    const retry = () => {
      if (kind === 'move' && input.gameplaySearch) {
        resolve(searchTimedJsMove(input, signal, onIteration) as Promise<Jobs[K]>);
      } else {
        resolve(compute(kind, input, false, onIteration));
      }
    };
    if (unavailable || (kind === 'move' && !input.gameplaySearch && input.moveDeadline !== undefined &&
        input.moveDeadline - Date.now() < 50)) { retry(); return; }
    if (kind === 'move' && (input.gameplaySearch || input.moveDeadline !== undefined)) {
      const count = input.parallel && navigator.hardwareConcurrency >= 4 ? 2 : 1;
      type Best = NonNullable<Jobs['move']['best']>;
      const pool: Worker[] = [];
      const rounds = new Map<number, (Best | undefined)[]>();
      const results: Jobs['move'][] = [];
      let common: Best | undefined;
      let stopped = false;
      const started = performance.now();
      const budget = input.gameplaySearch ? input.timeMs ?? 5000 : Math.max(0, Math.min(60000, (input.moveDeadline ?? Date.now()) - Date.now()));
      let sixthMs: number | undefined;
      const stop = () => {
        stopped = true;
        pool.forEach(w => w.terminate());
        signal?.removeEventListener('abort', cancel);
      };
      const cancel = () => {
        stop();
        resolve(compute(kind, { ...input, moveDeadline: 0 }));
      };
      const failed = () => {
        if (stopped) return;
        stop();
        if (common) resolve({ best: common, timing: { path:'worker', workers:count, sixthMs,
          budget,
          searchMs: Math.round(performance.now()-started) } } as Jobs[K]);
        else retry();
      };
      if (signal?.aborted) { cancel(); return; }
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        for (let i = 0; i < count; i++) {
          const w = new Worker(new URL('./analysisWorker', window.location.href));
          pool.push(w);
          w.onerror = w.onmessageerror = failed;
          w.onmessage = ({ data }) => {
            if (stopped) return;
            if (data.progress) {
              const { depth, move } = data.progress;
              // A winning move from one partition suffices. A losing score
              // only proves a loss once all root moves have been searched.
              if (count > 1 && move?.score > 0 && forcedWinDistance(move.score) !== null) {
                stop();
                resolve({best:move,timing:{path:'worker',workers:count,budget,sixthMs,
                  searchMs:Math.round(performance.now()-started)}} as Jobs[K]);
                return;
              }
              if (count === 1) { onIteration?.(data.progress); return; }
              const round = rounds.get(depth) ?? [];
              round[i] = move;
              rounds.set(depth, round);
              if (round[0] && round[1]) {
                const winner = round[0].score >= round[1].score ? round[0] : round[1];
                common = { ...winner, finalindex: round[0].finalindex + round[1].finalindex };
                if (depth === 6) sixthMs = Math.round(performance.now() - started);
                onIteration?.({ depth, score: common!.score });
                rounds.delete(depth);
              }
              return;
            }
            results[i] = data.result;
            if (results.filter(Boolean).length !== count) return;
            stop();
            if (count === 1) { resolve(data.result); return; }
            const available = results.flatMap(r => r.best ? [r.best] : []);
            // A proved win in either half is sufficient. Losses require both halves.
            const won = available.filter(m => m.score > 0 && forcedWinDistance(m.score) !== null)
              .sort((a,b) => b.score-a.score)[0];
            const best = won ?? common ?? available.sort((a,b) => b.score-a.score)[0] ?? null;
            resolve({ best, timing: { ...results[0].timing, sixthMs, workers: count,
              searchMs: Math.round(performance.now() - started) } } as Jobs[K]);
          };
          w.postMessage({ id: ++sequence, kind, input: { ...input, rootHalf: count === 2 ? i : undefined },
            reportProgress: count === 2 || !!onIteration });
        }
      } catch { failed(); }
      return;
    }
    const id = ++sequence;
    pending.set(id, { onIteration, accept: result => resolve(result as Jobs[K]), retry });
    try {
      if (!worker) {
        worker = new Worker(new URL('./analysisWorker', window.location.href));
        worker.onmessage = ({ data }) => {
          const job = pending.get(data.id);
          if (data.progress) { job?.onIteration?.(data.progress); return; }
          pending.delete(data.id);
          job?.accept(data.result);
        };
        worker.onerror = fallback;
        worker.onmessageerror = fallback;
      }
      worker.postMessage({ id, kind, input, reportProgress: !!onIteration });
    } catch { fallback(); }
  });
}
