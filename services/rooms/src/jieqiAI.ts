import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { nativeInput } from '../../../modules/jieqi-engine/ai/native.ts';
import { legalTargets } from '../../../modules/jieqi-engine/rules.ts';
import { orderedMoves, type Choice } from '../../../modules/jieqi-engine/ai/moveOrder.ts';
import { distribution, type SearchPosition } from '../../../modules/jieqi-engine/ai/probability.ts';
import { check } from './protocol.ts';

const bundled = import.meta.url.endsWith('.mjs');
const workerURL = new URL(bundled ? './jieqi-worker.mjs' : './jieqi-worker.ts', import.meta.url);
const binary = process.platform === 'win32' ? 'jieqi-ai.exe' : 'jieqi-ai';
const build = '../../../modules/jieqi-engine/build/release/';
const local = bundled ? undefined : ['', 'Release/'].map(dir =>
  fileURLToPath(new URL(build + dir + binary, import.meta.url))).find(path => existsSync(path));
let active = 0;

function native(exe: string, position: SearchPosition, timeMs: number, signal: AbortSignal) {
  const input = nativeInput(position, { timeMs });
  return new Promise<Choice | null>(resolve => {
    // No database or application credentials are needed by the standalone engine.
    const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};
    const child = execFile(exe, [], { env, windowsHide: true, timeout: timeMs + 30, maxBuffer: 1024, signal }, (error, stdout) => {
      if (error) return resolve(null);
      try {
        const choice: Choice | null = JSON.parse(stdout);
        resolve(choice && Number.isInteger(choice.from) && legalTargets(position, choice.from).includes(choice.to) ? choice : null);
      } catch { resolve(null); }
    });
    child.stdin?.on('error', () => resolve(null));
    child.stdin?.end(input);
  });
}

function threaded(position: SearchPosition, until: number, signal: AbortSignal) {
  return new Promise<Choice | null>(resolve => {
    const worker = new Worker(workerURL, { workerData: { position, until }, env: {}, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8 } });
    let finished = false;
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, Math.max(0, until - Date.now()) + 30);
    function finish(result: Choice | null) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      void worker.terminate();
      resolve(result);
    }
    signal.addEventListener('abort', cancel, { once: true });
    worker.once('message', finish);
    worker.once('error', cancel);
    worker.once('exit', cancel);
  });
}

/** Keep the API event loop available for other games, chat, clocks and disconnects. */
export async function chooseJieqi(position: SearchPosition, timeMs: number, signal: AbortSignal) {
  check(active < 2, 'RATE_LIMIT', 429);
  const until = Date.now() + timeMs;
  // Only the operator can configure an executable. No client fields become command arguments.
  const exe = process.env.JIEQI_CPP_EXE ?? local;
  ++active;
  try {
    let best: Choice | null = null;
    if (!signal.aborted && exe && isAbsolute(exe) && timeMs > 30) {
      best = await native(exe, position, timeMs, signal).catch(() => null);
    }
    if (!best && !signal.aborted && until - Date.now() > 30) {
      best = await threaded(position, until, signal).catch(() => null);
    }
    check(!signal.aborted, 'AI_CANCELLED');
    // At the end of a clock, avoid process startup. The referee still validates the move.
    best ??= orderedMoves(position, distribution(position.enemy).mean)[0];
    check(best && Number.isInteger(best.from) && Number.isInteger(best.to) &&
      best.from >= 0 && best.from < 90 && best.to >= 0 && best.to < 90, 'AI_FAILED');
    return { from: best.from, to: best.to };
  } finally { --active; }
}
