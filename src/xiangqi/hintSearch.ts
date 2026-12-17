import type { Input, Jobs } from './analysisJobs';
import type { EngineChoice } from './gameEngine';
import { JS_HINT_MAX_DEPTH, searchDeepHint } from './deepHintFallback.js';

export interface HintIteration {
  fx: number; fy: number; tx: number; ty: number;
  score: number; depth: number; proven?: boolean; solved?: boolean;
}

type DepthSearch = (input: Input, depth: number, signal: AbortSignal) => Promise<Jobs['move'] | null>;
type Publish = (iteration: HintIteration, targetDepth: number) => void;

export async function deepenHint(input: Input, signal: AbortSignal, publish: Publish, searchToDepth: DepthSearch,
  engine: EngineChoice = 'auto') {
  const cppLimit = 64;
  for (let depth = 1; depth <= cppLimit; depth++) {
    if (signal.aborted) return;
    const result = engine === 'js' || engine === 'pikafish' ? null : await searchToDepth(input, depth, signal);
    if (signal.aborted) return;
    if (!result) {
      if (engine === 'cpp') throw Error('C++ 深度提示暂不可用');
      if (depth > 1) throw Error('深度搜索已中断');
      const move = await searchDeepHint(input, signal, (move: HintIteration) => {
        if (!signal.aborted) publish(move, JS_HINT_MAX_DEPTH);
      });
      if (!move && !signal.aborted) throw Error('当前局面没有可用提示');
      return;
    }
    const best = result.best;
    const proven = !!(result.timing.proven || result.timing.graph);
    if (!best || !Number.isFinite(best.score) || !Number.isInteger(best.depth) ||
        (!proven && best.depth !== depth)) throw Error('引擎未完成请求的深度');
    publish({fx:best.fx, fy:best.fy, tx:best.tx, ty:best.ty, score:best.score, depth:best.depth, proven, solved:!!result.timing.graph}, cppLimit);
    if (proven) return;
  }
}
