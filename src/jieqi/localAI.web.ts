import { cooperativeSearch, runSearch, type SearchInput } from './aiSearch';
import type { AIReport } from './aiReport';
import { cppIds, type CppProfile } from './engineOptions';

// 本机预览可直接连回环地址。局域网设备使用网页同源的开发代理，避免连到手机自己。
function engineURL() {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const base = process.env.EXPO_PUBLIC_JIEQI_CPP_URL || (local ? 'http://127.0.0.1:8789' : '/jieqi-cpp');
  return base.replace(/\/$/, '');
}

async function request(path: string, signal: AbortSignal, timeout: number, body?: string) {
  if (signal.aborted) return null;
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, timeout);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const response = await fetch(engineURL() + path, {
      signal: controller.signal, credentials: 'omit', redirect: 'error',
      ...(body && { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body }),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

export async function cppProfiles(signal: AbortSignal): Promise<CppProfile[]> {
  const health = await request('/health', signal, 1200);
  if (health?.engine !== 'jieqi-cpp') return [];
  // The original service only spoke JQ1 and did not list its profiles.
  if (!Array.isArray(health.profiles)) return ['cpp'];
  return cppIds.filter(id => health.profiles.includes(id));
}

function cppSearch(profile: CppProfile, body: string, timeMs: number, signal: AbortSignal) {
  const path = profile === 'cpp' ? '/analyze' : `/analyze/jq2/${profile}/${timeMs}`;
  return request(path, signal, timeMs + 350, body);
}

async function jsSearch(input: SearchInput, timeMs: number, signal: AbortSignal) {
  const until = Date.now() + timeMs;
  if (typeof Worker === 'function' && timeMs > 0) {
    const report = await new Promise<AIReport | null>(resolve => {
      let worker: Worker | undefined;
      const stop = () => done(null);
      // A cold Metro worker can take the whole first turn just to start. Switch
      // to cooperative JS if it is not ready within a fraction of the budget.
      let timer = setTimeout(stop, Math.min(160, timeMs / 3));
      function done(result: AIReport | null) {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        worker?.terminate();
        resolve(result);
      }
      signal.addEventListener('abort', stop, { once: true });
      try {
        worker = new Worker(new URL('./jieqiWorker', window.location.href));
        worker.onmessage = event => {
          if (event.data !== 'ready') return done(event.data);
          clearTimeout(timer);
          timer = setTimeout(stop, Math.max(0, until - Date.now()) + 50);
          worker?.postMessage({ input, until });
        };
        worker.onerror = event => { event.preventDefault(); stop(); };
        worker.onmessageerror = stop;
      } catch { stop(); }
    });
    if (signal.aborted) return null;
    if (report?.best) return report;
  }
  return cooperativeSearch(input, Math.max(0, until - Date.now()), signal);
}

export function localAI(input: SearchInput, timeMs: number, signal: AbortSignal) {
  return runSearch(input, timeMs, signal, cppSearch, jsSearch);
}
