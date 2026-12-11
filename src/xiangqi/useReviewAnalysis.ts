import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { moveKey } from './engine/repetition';
import { analyzeReviewLine, analyzeReviewPosition, type ReviewAnalysisMode, type ReviewAnalysisResult } from './reviewAnalysis';
import { encode } from './setup';
import type { restoreGameRecord } from './useGame';

type Review = ReturnType<typeof restoreGameRecord>['restored'];
export type ReviewPage = 'record' | 'trend' | 'analysis';
type LineAnalysis = {
  points: (ReviewAnalysisResult | undefined)[];
  errors: Record<number, string | undefined>;
};

// Reopening a variation restores fresh snapshots. Include the entire move
// history since identical diagrams can have different repetition rulings.
function lineKey(review: Review) {
  const first = review.history[0];
  return JSON.stringify([first?.turn ?? review.turn, review.turn, first?.before ?? encode(review.pieces),
    review.history.map(({move:{from,to}}) => moveKey(from.col, from.row, to.col, to.row))]);
}

export function useReviewAnalysis(review: Review | null, page: ReviewPage, ply: number, mode: ReviewAnalysisMode) {
  const [active, setActive] = useState(false);
  useFocusEffect(useCallback(() => {
    const sync = (state: string | null) => setActive(state !== 'background' && state !== 'inactive');
    sync(AppState.currentState ?? null);
    const subscription = AppState.addEventListener('change', sync);
    return () => { subscription.remove(); setActive(false); };
  }, []));

  const line = useMemo(() => review && lineKey(review), [review]);
  // Trend points use the full budget for one position. Self-analysis shares
  // its budget between two moves, so its scores belong in a separate cache.
  const key = (page==='analysis' ? 'line/' : 'score/') + mode + '/' + line;
  const count = review ? review.history.length + 1 : 0;
  const empty = useMemo<LineAnalysis>(() => ({points: new Array(count), errors:{}}), [count]);
  const [cache, setCache] = useState(() => new Map<string, LineAnalysis>());
  const {points, errors} = cache.get(key) ?? empty;
  const result = points[ply];
  const selection = useMemo(() => ({key, ply, page}), [key, ply, page]);
  const [manual, setManual] = useState<{selection: typeof selection; pending: boolean}>();
  const currentOnly = manual?.selection === selection ? manual : undefined;
  const request = currentOnly?.pending ? currentOnly : undefined;
  const [progress,setProgress] = useState<{selection:typeof selection;request:typeof request;point:ReviewAnalysisResult}>();
  const first = active && progress?.selection===selection && progress.request===request ? progress.point : undefined;
  const running = useRef<AbortController | null>(null);
  let target = -1;
  if (active && page !== 'record' && ply >= 0 && ply < count) {
    // An explicit refresh pauses the automatic scan until the user navigates.
    if (currentOnly) target = request ? ply : -1;
    else if (!result) target = ply;
    else if (page === 'trend') target = points.findIndex(point => !point);
  }
  const error = request ? undefined : errors[currentOnly ? ply : target];

  useEffect(() => {
    if (!review || target < 0 || error) return;
    const controller = new AbortController();
    running.current = controller;
    const task = page==='analysis'
      ? analyzeReviewLine(review,target,mode,controller.signal,point => {
          if (!controller.signal.aborted) setProgress({selection,request,point});
        })
      : analyzeReviewPosition(review,target,mode,controller.signal);
    task.then(point => {
      if (controller.signal.aborted) return;
      setCache(previous => {
        const entry = previous.get(key) ?? empty;
        const points = entry.points.slice();
        points[target] = point;
        return new Map(previous).set(key, {points, errors:{...entry.errors, [target]:undefined}});
      });
    }, cause => {
      if (controller.signal.aborted) return;
      const message = cause instanceof Error ? cause.message : '引擎搜索中断';
      setCache(previous => {
        const entry = previous.get(key) ?? empty;
        return new Map(previous).set(key, {...entry, errors:{...entry.errors, [target]:message}});
      });
    }).finally(() => {
      if (request && !controller.signal.aborted) {
        setManual(previous => previous === request ? {...request, pending:false} : previous);
      }
    });
    return () => { controller.abort(); running.current = null; };
  }, [review, target, mode, key, empty, error, request, page, selection]);

  function reanalyze() {
    if (!active || !review || page === 'record' || ply < 0 || ply >= count || request) return;
    running.current?.abort();
    setManual({selection, pending:true});
  }

  function retry() {
    if (!error) return;
    setCache(previous => {
      const entry = previous.get(key);
      if (!entry) return previous;
      return new Map(previous).set(key, {...entry, errors:{...entry.errors, [target]:undefined}});
    });
  }

  return {points, result:(request && first) || result || first, error, reanalyze, refreshing:!!request,
    retry:target >= 0 && target !== ply ? retry : undefined,
    busy:active && page === 'analysis' && !result && !error};
}
