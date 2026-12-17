import type { Input, Jobs, SearchTiming } from './analysisJobs';
import { legalSearchMove } from './ponder';
import type { PieceColor } from './types';

export type EngineChoice = 'auto' | 'cpp' | 'js' | 'pikafish';
export interface EngineSettings {
  redEngine: EngineChoice;
  blackEngine: EngineChoice;
}

export const engineLabels = { auto: '自动', cpp: 'C++', js: 'JS', pikafish: 'Pikafish' } as const;

export function engineSettings(saved: Partial<EngineSettings> = {}): EngineSettings {
  const read = (value?: EngineChoice) =>
    value === 'cpp' || value === 'js' || value === 'pikafish' ? value : 'auto';
  return { redEngine: read(saved.redEngine), blackEngine: read(saved.blackEngine) };
}

export function swapEngines({redEngine, blackEngine}: EngineSettings): EngineSettings {
  return {redEngine: blackEngine, blackEngine: redEngine};
}

type Players = EngineSettings & {red: 'human' | 'ai'; black: 'human' | 'ai'};

// During the human's turn the same AI owns the speculative search and deep hints.
export function gameEngine(settings: Players, turn: PieceColor): EngineChoice {
  if (settings.red !== settings.black) return settings.red === 'ai' ? settings.redEngine : settings.blackEngine;
  return turn === 'red' ? settings.redEngine : settings.blackEngine;
}

export function usesOpeningBooks(settings: Players, turn: PieceColor) {
  if (settings.red === 'ai' && settings.black === 'ai') {
    // Both seats start from the same unassisted position in an engine comparison.
    return settings.redEngine === 'auto' && settings.blackEngine === 'auto';
  }
  return gameEngine(settings, turn) === 'auto';
}

export function searchLabel(timing?: SearchTiming) {
  if (!timing) return 'AI';
  if (timing.tablebase) return '本地精确残局表';
  if (timing.path === 'local') return '本地残局库';
  if (timing.book || timing.path === 'cloud') return '云库';
  const name = timing.path === 'cpp' ? 'C++' : 'JS';
  if (timing.teacherHint && !timing.graph) return name + ' · 教师排序';
  return timing.endgameHint !== undefined && !timing.graph ? name + ' · 残局库排序' : name;
}

export function tableResultText({outcome,distance,proofNodes}:NonNullable<SearchTiming['tablebase']>) {
  const result=outcome===1?'保胜':outcome===0?'守和':'必败';
  if (proofNodes) return `${result} · 规则复核 ${proofNodes} 个节点`;
  return distance===null ? result : `${result} · 至吃子或终局 ${distance} 手`;
}

type MoveSearch = (input: Input, signal: AbortSignal) => Promise<Jobs['move']>;
const cancelled = () => Object.assign(Error('搜索已取消'), {name:'AbortError'});

// A timed-out engine may be retried locally. Leaving the position cancels both engines.
async function timedSearch(search: MoveSearch, input: Input, signal: AbortSignal, name: string) {
  if (signal.aborted) throw cancelled();
  const request = new AbortController();
  let interrupt!: (error: Error) => void;
  const stopped = new Promise<never>((_, reject) => { interrupt = reject; });
  const stop = (error: Error) => { interrupt(error); request.abort(); };
  const cancel = () => stop(cancelled());
  signal.addEventListener('abort', cancel, {once:true});
  const timer = setTimeout(() => stop(Error(`${name} 搜索超时`)), (input.timeMs ?? 5000) + 6000);
  try {
    const result = await Promise.race([search(input, request.signal), stopped]);
    if (signal.aborted) throw cancelled();
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export async function searchGameMove(choice: EngineChoice, input: Input, signal: AbortSignal,
  cpp: MoveSearch | null, js: MoveSearch, pikafish: MoveSearch | null = null): Promise<Jobs['move']> {
  if (signal.aborted) throw cancelled();
  if (input.blindTest && choice === 'auto') throw Error('无库测试需要指定引擎');
  if (choice !== 'auto') {
    input = {...input, book:false, cloudBook:undefined};
    delete input.endgameHint;
    delete input.tablebase;
  }
  if (choice === 'pikafish') {
    if (!pikafish) throw Error('当前设备未安装 Pikafish 引擎');
    const result = await timedSearch(pikafish, input, signal, 'Pikafish');
    if (!legalSearchMove(input, result.best)) throw Error('Pikafish 未返回合法着法');
    return result;
  }
  if (choice === 'cpp' && !cpp) throw Error('当前设备未安装 C++ 象棋引擎');
  if (choice !== 'js' && cpp) {
    try {
      const result = await timedSearch(cpp, input, signal, 'C++');
      if (result.timing.path !== 'cpp' || (result.timing.book && !input.cloudBook) ||
          ((result.timing.tablebase || result.timing.teacherHint) && !input.tablebase) || !legalSearchMove(input, result.best)) {
        throw Error('C++ 未返回合法着法');
      }
      return result;
    } catch (error) {
      if (signal.aborted || choice === 'cpp') throw error;
      // Keep an explicit short self-play deadline. Human matches get their full JS budget.
      if (!input.gameplaySearch && input.moveDeadline !== undefined && (input.timeMs ?? Infinity) > 1000) {
        input = {...input, moveDeadline: Math.max(input.moveDeadline, Date.now() + 200)};
      }
    }
  }
  return timedSearch(js, {...input, cloudBook:undefined}, signal, 'JS');
}
