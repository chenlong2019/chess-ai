import { requireOptionalNativeModule } from 'expo';
import { think, type Analysis, type SearchPosition } from '../../modules/jieqi-engine/ai/engine';
import { nativeInput } from '../../modules/jieqi-engine/ai/native';
import type { Choice } from '../../modules/jieqi-engine/ai/moveOrder';
import { isChoice, readReport, tsReply, type AIReply } from './aiReport';

interface NativeEngine {
  begin(): number;
  cancel(request: number): void;
  search(request: number, input: string): Promise<string>;
}

const engine = requireOptionalNativeModule<NativeEngine>('JieqiEngine');

export async function localAI(position: SearchPosition, timeMs: number, signal: AbortSignal): Promise<AIReply | null> {
  if (signal.aborted) return null;
  const until = performance.now() + timeMs;
  if (engine) {
    const request = engine.begin();
    const cancel = () => engine.cancel(request);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const result: Choice | Analysis | null = JSON.parse(await engine.search(request, nativeInput(position, { timeMs })));
      if (signal.aborted) return null;
      if (result && 'best' in result) {
        const reply = readReport(result, position, 'C++');
        if (reply) return reply;
      } else if (isChoice(result)) {
        // 兼容仅提供落点的旧版原生模块。
        return { engine: 'C++', best: result, analysis: null };
      }
    } catch (error) {
      if (__DEV__) console.warn('揭棋原生搜索不可用，切换至本机 TypeScript', error);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  return tsReply(await think(position, { timeMs: Math.max(0, until - performance.now()), signal }));
}
