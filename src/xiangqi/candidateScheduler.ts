import type { HintRow } from './pikafishReply';

/**
 * Incremental candidate ranking shared by iOS and the web service.
 *
 * A short MultiPV quick scan produces the full candidate list with shallow
 * starting values. Then one root move at a time is searched as a single PV at
 * its own budget: `position fen ... moves <move>` followed by `go movetime`.
 * Each finished row is inserted into the already-searched (comparable) region
 * and the panel is refreshed immediately. There is deliberately only ONE
 * in-flight request at any moment; the caller's AbortSignal is the generation
 * token, so a new position stops the loop before another request is sent.
 */

export interface SchedulerRow extends HintRow {
  searched: boolean;
}

export interface CandidateScore {
  score: number;
  depth: number;
  matePlies?: number;
}

export interface CandidateSchedulerHost {
  quickScan(signal: AbortSignal): Promise<HintRow[]>;
  searchOne(move: string, signal: AbortSignal): Promise<CandidateScore>;
}

export interface SchedulerOptions {
  /** Extra generation guard, on top of the AbortSignal. */
  isCurrent?: () => boolean;
}

/** Insert a finished row into the searched region, keeping that region sorted. */
function settle(rows: readonly SchedulerRow[], target: SchedulerRow, result: CandidateScore | null): SchedulerRow[] {
  const done = rows.filter(row => row.searched);
  const pending = rows.filter(row => !row.searched && row !== target);
  const updated: SchedulerRow = {...target, searched: true,
    ...(result ? {score: result.score, depth: result.depth,
      ...(result.matePlies !== undefined ? {matePlies: result.matePlies} : {})} : {})};
  const at = done.findIndex(row => updated.score > row.score);
  if (at < 0) done.push(updated); else done.splice(at, 0, updated);
  return [...done, ...pending];
}

export async function runCandidateScheduler(
  host: CandidateSchedulerHost,
  onUpdate: (rows: readonly SchedulerRow[]) => void,
  signal: AbortSignal,
  options: SchedulerOptions = {},
): Promise<void> {
  const current = () => (options.isCurrent?.() ?? true) && !signal.aborted;
  if (!current()) return;
  // Checkpoint 1: before the quick scan.
  let rows: SchedulerRow[] = (await host.quickScan(signal)).map(row => ({...row, searched: false}));
  if (!current()) return;
  onUpdate(rows);
  while (current()) {
    // Checkpoint 2: before starting the next single-PV search.
    const target = rows.find(row => !row.searched);
    if (!target) return;
    let result: CandidateScore | null = null;
    try {
      result = await host.searchOne(target.move, signal);
    } catch (error) {
      if (!current() || (error instanceof Error && error.name === 'AbortError')) return;
      // A failed line keeps its shallow value but must not be retried forever.
    }
    // Checkpoint 3: after the search returns, before publishing or looping.
    if (!current()) return;
    rows = settle(rows, target, result);
    onUpdate(rows);
  }
}
