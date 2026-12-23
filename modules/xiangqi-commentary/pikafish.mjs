/** Optional Node entry. Only Node built-ins and a standard Pikafish executable are needed. */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { explainSnapshot, finishOf, readGame, toFen } from './index.ts';

function search(position, {executable = process.env.PIKAFISH_EXE || 'pikafish', timeMs = 1000, signal}) {
  if (!Number.isInteger(timeMs) || timeMs < 50 || timeMs > 60000) throw Error('计算时间应为 50 到 60000 毫秒');
  signal?.throwIfAborted();
  return new Promise((accept, reject) => {
    const file = /[\\/]/.test(executable) ? resolve(executable) : executable;
    const child = spawn(file, [], {windowsHide:true, cwd:dirname(file), stdio:['pipe', 'pipe', 'ignore']});
    const lines = createInterface({input:child.stdout});
    const candidates = new Map();
    let settled = false;
    const abort = () => finish(signal.reason || new DOMException('分析已取消', 'AbortError'));
    const timeout = setTimeout(() => finish(Error('皮卡鱼分析超时')), timeMs + 6000);
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      lines.close();
      if (error) { child.kill(); reject(error); }
      else { child.stdin.end('quit\n'); accept(result); }
    }
    signal?.addEventListener('abort', abort, {once:true});
    child.once('error', finish);
    child.stdin.on('error', finish);
    child.once('close', () => finish(Error('皮卡鱼已退出，请检查可执行文件和 NNUE 权重')));
    lines.on('line', line => {
      if (settled) return;
      if (line === 'uciok') child.stdin.write('setoption name Threads value 1\nsetoption name Hash value 16\nisready\n');
      if (line === 'readyok') child.stdin.write(`${position}\ngo movetime ${timeMs}\n`);
      if (line.startsWith('info depth ') && !/\b(upperbound|lowerbound)\b/.test(line)) {
        const match = /^info depth (\d+) .*?score (cp|mate) (-?\d+) .*?pv ([a-i]\d[a-i]\d)(?: ([a-i]\d[a-i]\d))?/.exec(line);
        if (!match) return;
        const [,depth,unit,raw,move,reply] = match;
        const value = Number(raw);
        const score = unit === 'cp' ? {cp:value} : {matePlies:value > 0 ? 2 * value - 1 : 2 * value};
        candidates.set(move, {depth:Number(depth), move, reply, ...score});
      }
      if (line.startsWith('bestmove ')) {
        const result = candidates.get(line.split(/\s+/)[1]);
        finish(result ? null : Error('皮卡鱼未返回完整的主变化'), result);
      }
    });
    child.stdin.write('uci\n');
  });
}

export async function analyzeGame(input, options = {}) {
  options.signal?.throwIfAborted();
  const snapshot = readGame(input);
  if (snapshot.finish || finishOf(snapshot.current)) return explainSnapshot(snapshot);
  const moves = typeof input === 'string' ? [] : (input.moves ?? []).map(m => m.replace('-', '').toLowerCase());
  // Serialize only validated coordinates and a canonical FEN into the UCI stream.
  const position = `position fen ${toFen(snapshot.origin)}${moves.length ? ' moves ' + moves.join(' ') : ''}`;
  const line = await search(position, options);
  const result = explainSnapshot(snapshot, line);
  if (!result.depth) throw Error('皮卡鱼的着法与局面不符');
  return result;
}

export async function generateCommentary(input, options) {
  return (await analyzeGame(input, options)).text;
}
