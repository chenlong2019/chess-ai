import { positionForAI, think, type Analysis, type SearchPosition } from '../../modules/jieqi-engine/ai/engine.ts';
import { nativeInput } from '../../modules/jieqi-engine/ai/native.ts';
import type { Choice } from '../../modules/jieqi-engine/ai/moveOrder.ts';
import { legalTargets, type PublicGame } from '../../modules/jieqi-engine/rules.ts';
import { nativeInput as jq2Input, observe, think as thinkV2, type Observation } from '../../modules/jieqiv2-engine/js/engine.ts';
import { isChoice, readReport, readSimulation, type AIReply, type AIReport } from './aiReport.ts';
import { isSimulation, type CppProfile, type EngineId, type SimulationProfile } from './engineOptions.ts';

export type SearchInput =
  | { id: 'auto' | 'js' | 'cpp'; position: SearchPosition }
  | { id: SimulationProfile; view: Observation };

// Filter at the referee boundary. Neither native bridge, HTTP client nor JS
// worker ever receives the deal, undo chain or opponent's private captures.
export function searchInput(game: PublicGame, id: EngineId): SearchInput {
  return isSimulation(id) ? { id, view: observe(game, game.turn) } : { id, position: positionForAI(game) };
}

type CppSearch = (profile: CppProfile, input: string, timeMs: number, signal: AbortSignal) => Promise<unknown>;
type JsSearch = (input: SearchInput, timeMs: number, signal: AbortSignal) => Promise<AIReport | null>;

export const cooperativeSearch: JsSearch = (input, timeMs, signal) => 'view' in input
  ? thinkV2(input.view, { timeMs, cancelled: () => signal.aborted })
  : think(input.position, { timeMs, signal });

async function nativeReply(input: SearchInput, ms: number, signal: AbortSignal, cpp: CppSearch) {
  if ('view' in input) {
    if (input.id === 'jq2-js') return null;
    const result = await cpp(input.id, jq2Input(input.view), ms, signal);
    return signal.aborted ? null : readSimulation(result, input.view, input.id);
  }
  const result = await cpp('cpp', nativeInput(input.position, { timeMs: ms }), ms, signal) as Analysis | Choice | null;
  if (signal.aborted || !result || typeof result !== 'object') return null;
  if ('best' in result) return readReport(result, input.position, 'C++');
  // Early iOS builds returned a single choice without a candidate report.
  if (isChoice(result) && legalTargets(input.position, result.from).includes(result.to)) {
    return { engine: 'C++' as const, best: result, analysis: null };
  }
  return null;
}

export async function runSearch(input: SearchInput, timeMs: number, signal: AbortSignal, cpp: CppSearch,
  js: JsSearch = cooperativeSearch): Promise<AIReply | null> {
  if (signal.aborted) return null;
  const until = performance.now() + timeMs;
  if (input.id !== 'js' && input.id !== 'jq2-js') {
    const reply = await nativeReply(input, timeMs, signal, cpp).catch(() => null);
    // An explicitly selected engine must never hand its turn to a different one.
    if (signal.aborted || reply || input.id !== 'auto') return signal.aborted ? null : reply;
  }
  const result = await js(input, Math.max(0, until - performance.now()), signal);
  if (signal.aborted || !result) return null;
  if ('view' in input) return readSimulation(result, input.view, 'jq2-js');
  return 'simulations' in result ? null : readReport(result, input.position, 'TypeScript');
}
