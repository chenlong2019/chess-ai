import { think, type Analysis, type SearchPosition } from '../../modules/jieqi-engine/ai/engine';
import { nativeInput } from '../../modules/jieqi-engine/ai/native';
import { readReport, tsReply, type AIReply } from './aiReport';

// 本机预览可直接连回环地址。局域网设备使用网页同源的开发代理，避免连到手机自己。
function engineURL() {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const base = process.env.EXPO_PUBLIC_JIEQI_CPP_URL || (local ? 'http://127.0.0.1:8789' : '/jieqi-cpp');
  return base.replace(/\/$/, '') + '/analyze';
}

async function cppSearch(position: SearchPosition, timeMs: number, signal: AbortSignal) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, timeMs + 250);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const response = await fetch(engineURL(), {
      method: 'POST', signal: controller.signal, credentials: 'omit', redirect: 'error',
      headers: { 'Content-Type': 'text/plain' }, body: nativeInput(position, { timeMs }),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
    return readReport(await response.json(), position, 'C++');
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

export async function localAI(position: SearchPosition, timeMs: number, signal: AbortSignal): Promise<AIReply | null> {
  if (signal.aborted) return null;
  const until = Date.now() + timeMs;
  const reply = await cppSearch(position, timeMs, signal);
  if (signal.aborted) return null;
  if (reply) return reply;
  // 服务离线时只用剩余预算搜索，面板注明实际引擎。
  if (typeof Worker === 'function' && until > Date.now()) {
    const report = await new Promise<Analysis | null>(resolve => {
      let worker: Worker | undefined;
      const stop = () => done(null);
      const timer = setTimeout(stop, until - Date.now() + 35);
      function done(result: Analysis | null) {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        worker?.terminate();
        resolve(result);
      }
      signal.addEventListener('abort', stop, { once: true });
      try {
        worker = new Worker(new URL('./jieqiWorker', window.location.href));
        worker.onmessage = event => done(event.data);
        worker.onerror = event => { event.preventDefault(); stop(); };
        worker.onmessageerror = stop;
        worker.postMessage({ position, until });
      } catch { stop(); }
    });
    if (signal.aborted) return null;
    if (report?.best) return tsReply(report);
  }
  // 某些内嵌浏览器不支持 Worker，保留剩余时间内的分片搜索。
  return tsReply(await think(position, { signal, timeMs: Math.max(0, until - Date.now()) }));
}
