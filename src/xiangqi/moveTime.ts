import type { Settings, useGame } from './useGame';

export const defaultMoveTimeMs = 1000;
export const maxMoveTimeMs = 60000;
export const moveTimePresets = [defaultMoveTimeMs, 5000, maxMoveTimeMs] as const;
export const levelMoveTimesMs = [200, 400, 600, 800, defaultMoveTimeMs] as const;
export const defaultAILevel = levelMoveTimesMs.length - 1;

export const quickMoveMs = 200;
export const selfplayDelayMs = 250;

// Count lookup time towards the pause. Return false if the position was left.
export function waitForTurnTime(started: number, targetMs: number, signal: AbortSignal) {
  const remaining = Math.ceil(started + targetMs - performance.now());
  if (remaining <= 0 || signal.aborted) return !signal.aborted;
  return new Promise<boolean>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve(!signal.aborted);
    };
    const timer = setTimeout(finish, remaining);
    signal.addEventListener('abort', finish, {once:true});
  });
}

type TimePreference = Pick<Settings, 'moveTimeMs' | 'customMoveTime'>;
export type MoveTimeDraft = {choice: typeof moveTimePresets[number] | 'custom'; seconds: string};

export function effectiveMoveTimeMs({ moveTimeMs }: Pick<Settings, 'moveTimeMs'>) {
  const saved = Number.isFinite(moveTimeMs) ? Math.round(moveTimeMs) : defaultMoveTimeMs;
  return Math.max(50, Math.min(maxMoveTimeMs, saved));
}

export function newGameMoveTime(settings: TimePreference & Pick<Settings, 'level'>, level: number): TimePreference {
  if (level === (settings.level ?? defaultAILevel)) {
    return {moveTimeMs:effectiveMoveTimeMs(settings), customMoveTime:settings.customMoveTime};
  }
  return {moveTimeMs:levelMoveTimesMs[level] ?? defaultMoveTimeMs};
}

export function editMoveTime(settings: TimePreference): MoveTimeDraft {
  const ms = effectiveMoveTimeMs(settings);
  const preset = moveTimePresets.find(value => value === ms);
  return {choice: settings.customMoveTime ? 'custom' : preset ?? 'custom', seconds:String(ms / 1000)};
}

export function selectedMoveTime({choice, seconds}: MoveTimeDraft): TimePreference | null {
  if (choice !== 'custom') return {moveTimeMs:choice, customMoveTime:false};
  const text = seconds.trim().replace(',', '.');
  if (!/^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/.test(text)) return null;
  const ms = Math.round(Number(text) * 1000);
  return ms >= 50 && ms <= maxMoveTimeMs ? {moveTimeMs:ms, customMoveTime:true} : null;
}

export function sampleSummary(samples: ReturnType<typeof useGame>['samples']) {
  const elapsed = samples.map(s => s.totalMs).sort((a, b) => a - b);
  const percentile = (p: number) => elapsed[Math.ceil(elapsed.length * p) - 1];
  const overruns = samples.filter(s => s.timing?.searchMs !== undefined && s.timing.searchMs > s.moveBudgetMs);
  return `达 6 层 ${samples.filter(s => s.depth >= 6).length}/${samples.filter(s => !s.timing?.graph).length} · 搜索超预算 ${overruns.length} 次 · 整步 P50 ${percentile(0.5)} ms · P95 ${percentile(0.95)} ms · 最慢 ${elapsed.at(-1)} ms`;
}
