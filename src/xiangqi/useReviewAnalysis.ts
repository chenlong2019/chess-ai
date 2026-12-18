import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { moveKey } from './engine/repetition';
import { analysisEngineSetting, type AnalysisEngine } from './analysisEngine';
import { analyzeReviewLine, analyzeReviewPosition, defaultTrendTimeMs, validTrendTimeMs,
  type ReviewAnalysisMode, type ReviewAnalysisResult } from './reviewAnalysis';
import { encode } from './setup';
import type { restoreGameRecord } from './useGame';

type Review = ReturnType<typeof restoreGameRecord>['restored'];
export type ReviewPage = 'record' | 'trend' | 'analysis';
type LineAnalysis = {
  points: (ReviewAnalysisResult | undefined)[];
  errors: Record<number, string | undefined>;
};

const timePreference = 'xiangqi.trend-time-ms';

function useTrendTime() {
  const [ms,setMs] = useState<number | null>(null);
  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(timePreference).catch(() => null).then(value => {
      const saved = Number(value);
      if (mounted) setMs(current => current ?? (validTrendTimeMs(saved) ? saved : defaultTrendTimeMs));
    });
    return () => { mounted = false; };
  }, []);
  function change(ms: number) {
    setMs(ms);
    void AsyncStorage.setItem(timePreference,String(ms)).catch(() => {});
  }
  return {ms, change};
}

// Reopening a variation restores fresh snapshots. Include the entire move
// history since identical diagrams can have different repetition rulings.
function lineKey(review: Review) {
  const first = review.history[0];
  return JSON.stringify([first?.turn ?? review.turn, review.turn, first?.before ?? encode(review.pieces),
    review.history.map(({move:{from,to}}) => moveKey(from.col, from.row, to.col, to.row))]);
}

export function useReviewAnalysis(review: Review | null, page: ReviewPage, ply: number,
  mode: ReviewAnalysisMode, analysisEngine: AnalysisEngine = 'auto') {
  const engine = analysisEngineSetting({analysisEngine}).analysisEngine;
  const [active, setActive] = useState(false);
  useFocusEffect(useCallback(() => {
    const sync = (state: string | null) => setActive(state !== 'background' && state !== 'inactive');
    sync(AppState.currentState ?? null);
    const subscription = AppState.addEventListener('change', sync);
    return () => { subscription.remove(); setActive(false); };
  }, []));

  const trendTime = useTrendTime();
  const timeMs = page === 'trend' ? trendTime.ms ?? defaultTrendTimeMs : defaultTrendTimeMs;
  const line = useMemo(() => review && lineKey(review), [review]);
  // Scores from different engines are not comparable, so each engine keeps
  // its own cache. Same for the trend budget and the self-analysis mode.
  const key = (page === 'analysis' ? 'line/' + mode : 'score/' + timeMs) + '/' + engine + '/' + line;
  const count = review ? review.history.length + 1 : 0;
  const empty = useMemo<LineAnalysis>(() => ({points: new Array(count), errors:{}}), [count]);
  const [cache, setCache] = useState(() => new Map<string, LineAnalysis>());
  const {points, errors} = cache.get(key) ?? empty;
  const result = points[ply];

  // Browsing a chart must not restart a full scan or turn a single search into a scan.
  const selfPly = page === 'analysis' ? ply : null;
  const scope = useMemo(() => ({line, mode, selfPly, page, engine}), [line, mode, selfPly, page, engine]);
  type Run = {scope: typeof scope} & ({kind:'auto' | 'single'; ply:number} | {kind:'all' | 'paused'});
  const [plan, setPlan] = useState<Run>();
  const run = plan?.scope === scope ? plan : undefined;
  const [progress,setProgress] = useState<{scope:typeof scope; run?:Run; point:ReviewAnalysisResult}>();
  const first = active && progress?.scope === scope && progress.run === run ? progress.point : undefined;
  const running = useRef<AbortController | null>(null);
  const enabled = active && page !== 'record' && ply >= 0 && ply < count && (page !== 'trend' || trendTime.ms !== null);
  // Prioritize both sides of the entry move for its grade, then fill the gaps as the user browses.
  if (enabled && page === 'trend' && !run) setPlan({scope, kind:'auto', ply});
  let target = -1;
  if (enabled && run?.kind !== 'paused') {
    if (run?.kind === 'single' || (run?.kind === 'auto' && !points[run.ply])) target = run.ply;
    else if (run?.kind === 'auto' && run.ply > 0 && !points[run.ply - 1]) target = run.ply - 1;
    else if (page === 'trend') target = points.findIndex(point => !point);
    else if (!result) target = ply;
  }
  const failure = errors[target];
  const error = page === 'trend' && failure && target !== ply
    ? (target ? `第 ${target} 手` : '开局') + ' · ' + failure : failure;
  const searching = target >= 0 && !error;
  const refreshing = searching && run?.kind === 'single';

  useEffect(() => {
    if (!review || !searching) return;
    const controller = new AbortController();
    running.current = controller;
    const task = page === 'analysis'
      ? analyzeReviewLine(review,target,mode,controller.signal,point => {
          if (!controller.signal.aborted) setProgress({scope,run,point});
        }, engine)
      : analyzeReviewPosition(review,target,timeMs,controller.signal,engine);
    task.then(point => {
      if (controller.signal.aborted) return;
      setCache(previous => {
        const entry = previous.get(key) ?? empty;
        const points = entry.points.slice();
        points[target] = point;
        return new Map(previous).set(key, {points, errors:entry.errors});
      });
      if (run?.kind === 'single') {
        setPlan(previous => previous === run ? {scope, kind:'paused'} : previous);
      }
    }, cause => {
      if (controller.signal.aborted) return;
      const message = cause instanceof Error ? cause.message : '引擎搜索中断';
      setCache(previous => {
        const entry = previous.get(key) ?? empty;
        return new Map(previous).set(key, {...entry, errors:{...entry.errors, [target]:message}});
      });
    });
    return () => { controller.abort(); running.current = null; };
  }, [review, target, mode, timeMs, key, empty, searching, run, page, scope, engine]);

  function clearError(index: number) {
    if (!errors[index]) return;
    setCache(previous => {
      const entry = previous.get(key);
      if (!entry) return previous;
      return new Map(previous).set(key, {...entry, errors:{...entry.errors, [index]:undefined}});
    });
  }

  function reanalyze() {
    if (!enabled || (refreshing && target === ply)) return;
    running.current?.abort();
    clearError(ply);
    setPlan({scope, kind:'single', ply});
  }

  function reanalyzeAll() {
    if (!enabled || page !== 'trend') return;
    running.current?.abort();
    // A new run also restarts an in-flight search of the opening position.
    setCache(previous => new Map(previous).set(key, empty));
    setPlan({scope, kind:'all'});
  }

  function stopAnalysis() {
    running.current?.abort();
    setPlan({scope, kind:'paused'});
  }

  function setTimeMs(ms: number) {
    if (ms === trendTime.ms || !validTrendTimeMs(ms)) return;
    running.current?.abort();
    trendTime.change(ms);
    // A different budget has its own scores, but is not a request to resume a stopped scan.
    setPlan(run?.kind === 'paused' || run?.kind === 'single'
      ? {scope, kind:'paused'} : {scope, kind:'auto', ply});
  }

  return {points, errors, result:(refreshing && first) || result || first, error, reanalyze, refreshing:refreshing && target === ply,
    retry:error ? () => clearError(target) : undefined, busy:page === 'analysis' && searching && !result,
    timeMs, setTimeMs, reanalyzeAll, stopAnalysis, analyzingPly:searching ? target : null};
}
