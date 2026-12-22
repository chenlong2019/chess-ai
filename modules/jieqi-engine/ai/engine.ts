import { search, type Analysis, type SearchOptions } from './search.ts';
import type { SearchPosition } from './probability.ts';

export { positionForAI, type SearchPosition } from './probability.ts';
export { DEFAULT_TIME_MS, MAX_DEPTH, type Analysis, type SearchOptions } from './search.ts';

/** 在线程或命令行中同步执行。 */
export function analyze(position: SearchPosition, options?: SearchOptions): Analysis {
  const iterator = search(position, options);
  let item = iterator.next();
  while (!item.done) item = iterator.next();
  return item.value;
}

/** 无需原生扩展也能离线下棋。短时间片之间将控制权交还给触摸、绘制和取消操作。 */
export async function think(position: SearchPosition, options: SearchOptions & { signal?: AbortSignal } = {}) {
  const iterator = search(position, options);
  while (!options.signal?.aborted) {
    const until = performance.now() + 6;
    do {
      const item = iterator.next();
      if (item.done) return options.signal?.aborted ? null : item.value;
    } while (performance.now() < until);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return null;
}
