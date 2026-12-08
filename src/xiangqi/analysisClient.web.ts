import { forcedWinDistance } from './engine/chess-ai';
import { compute } from './analysisJobs';
import type { Input, Jobs, OnIteration } from './analysisJobs';

export const usesCpp = true;

export async function requestCpp(input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  const endpoint = process.env.EXPO_PUBLIC_CHESS_CPP_URL ?? `http://${window.location.hostname}:8787`;
  const remote = new AbortController();
  const cancel = () => remote.abort();
  if (signal.aborted) throw Error('Search cancelled');
  signal.addEventListener('abort', cancel, { once: true });
  let timeout = setTimeout(cancel, 750);
  try {
    const health = await fetch(endpoint + '/health', { signal: remote.signal });
    if (!health.ok || (await health.json()).engine !== 'chess-cpp') throw Error('Engine unavailable');
    clearTimeout(timeout);
    timeout = setTimeout(cancel, Math.max(1, (input.moveDeadline ?? Date.now() + 5000) - Date.now() + 500));
    return await searchService(endpoint, input, remote.signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return requestAnalysis('move', { ...input, moveDeadline: Math.max(input.moveDeadline ?? 0, Date.now() + 200) }, undefined, signal);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}

async function searchService(endpoint: string, input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  const budget = input.timeMs ?? 5000;
  const workers = input.cppThreads ?? 'auto';
  const response = await fetch(endpoint + '/api/search', {method:'POST', headers:{'Content-Type':'application/json'},
    signal, body:JSON.stringify({board:input.board, turn:input.red ? 'red' : 'black', banned:input.banned,
      reversible:input.reversible, quietPlies:input.reversible?.moves.length,
      history:input.history?.slice(-128).map(h => h.toString(16)), timeMs:budget, threads:workers})});
  const data = await response.json();
  if (!response.ok) throw Error(data.error || `HTTP ${response.status}`);
  if (data.engine !== 'chess-cpp' || typeof data.move !== 'string' || !/^[0-8][0-9][0-8][0-9]$/.test(data.move) ||
      !Number.isFinite(data.score) || !Number.isInteger(data.depth)) throw Error('C++ 未返回有效着法');
  const [fx,fy,tx,ty] = Array.from(data.move as string, Number);
  return {best:{fx,fy,tx,ty,score:data.score,depth:data.depth}, timing:{path:'cpp',budget,
    workers:data.threads, graph:data.graph, searchMs:data.elapsedMs}};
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
    const retry = () => resolve(compute(kind, input, false, onIteration));
    if (unavailable) { retry(); return; }
    if (kind === 'move' && input.moveDeadline !== undefined) {
      const count = input.parallel && navigator.hardwareConcurrency >= 4 ? 2 : 1;
      type Best = NonNullable<Jobs['move']['best']>;
      const pool: Worker[] = [];
      const rounds = new Map<number, (Best | undefined)[]>();
      const results: Jobs['move'][] = [];
      let common: Best | undefined;
      let stopped = false;
      const started = performance.now();
      const budget = Math.max(0, Math.min(60000, (input.moveDeadline ?? Date.now()) - Date.now()));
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
