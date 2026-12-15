import { compute, type Input, type Jobs, type OnIteration } from './analysisJobs';
import { searchDeepHint } from './deepHintFallback.js';
import { forcedWinDistance } from './engine/chess-ai.js';
import type { HintIteration } from './hintSearch';

/** Use the selected search budget on native JS without monopolizing the UI thread. */
export async function searchTimedJsMove(input: Input, signal?: AbortSignal, onIteration?: OnIteration): Promise<Jobs['move']> {
  if (signal?.aborted) throw Object.assign(Error('Search cancelled'), {name:'AbortError'});
  const budget = input.timeMs ?? 1000;
  const started = performance.now();
  // Preserve the regular engine's opening book and its best completed short search.
  const initialMs = Math.min(budget, 200);
  const result = compute('move', {...input, timeMs:initialMs, moveDeadline:Date.now() + initialMs}, false, onIteration);
  result.timing.budget = budget;
  if (!result.best || result.best.book || forcedWinDistance(result.best.score) !== null || budget <= initialMs) return result;

  const remaining = budget - (performance.now() - started);
  if (remaining <= 0) return result;
  let best = result.best;
  await searchDeepHint(input, signal, (iteration: HintIteration) => {
    if (iteration.proven || iteration.depth > best.depth) {
      best = iteration;
      onIteration?.(iteration);
    }
  }, remaining);
  return {best, timing:{path:'js', budget, searchMs:Math.round(performance.now() - started),
    ...(!input.blindTest && input.endgameHint !== undefined ? {endgameHint:input.endgameHint} : {})}};
}
