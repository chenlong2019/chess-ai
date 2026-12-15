import type { EndgameLibrary, Outcome, Problem } from './library';

export interface Answer {
  id: string;
  code: string | null;
  elapsedMs: number;
  depth?: number;
  nodes?: number;
  reference: 'main' | 'variation' | 'other' | 'skipped';
  expected?: Outcome;
  actual?: Outcome;
  verdict: 'kept' | 'dropped' | 'unknown' | 'skipped';
}

/** Only call after checking the move against the rules. A book deviation is
 * not evidence of an error. An unverified book match isn't proof either. */
export function grade(problem: Problem, code: string | null, elapsedMs: number): Answer {
  const {proof, id} = problem;
  const reference = !code ? 'skipped' : problem.mainMoves.includes(code) ? 'main' :
    problem.firstMoves.includes(code) ? 'variation' : 'other';
  const known = proof?.moves ?? problem.successors;
  const actual = code && known && Object.hasOwn(known, code) ? known[code] : undefined;
  const expected = proof?.outcome;
  const verdict = !code ? 'skipped' : expected === undefined || expected < 0 || actual === undefined
    ? 'unknown' : actual === expected ? 'kept' : 'dropped';
  return {id, code, elapsedMs:Math.round(elapsedMs), reference, expected, actual, verdict};
}

export function summarize(answers: readonly Answer[]) {
  const played = answers.filter(a => a.verdict !== 'skipped');
  const decided = played.filter(a => a.verdict !== 'unknown');
  const wins = decided.filter(a => a.expected === 1);
  const draws = decided.filter(a => a.expected === 0);
  const kept = (rows: Answer[]) => rows.filter(a => a.verdict === 'kept').length;
  return {total:answers.length, played:played.length, skipped:answers.length - played.length,
    known:decided.length, kept:kept(decided), unknown:played.length - decided.length,
    wins:wins.length, retainedWins:kept(wins), draws:draws.length, retainedDraws:kept(draws),
    main:played.filter(a => a.reference === 'main').length,
    matched:played.filter(a => a.reference === 'main' || a.reference === 'variation').length,
    averageMs:played.length ? Math.round(played.reduce((total, a) => total + a.elapsedMs, 0) / played.length) : null};
}

export type Suite = 'verified' | 'book' | 'win' | 'draw';

export interface TestRun {
  player: 'human' | 'js' | 'cpp';
  suite: Suite;
  seed: number;
  budget?: number;
  answers: Answer[];
}

/** Compare only shared observations. A skip, an unproven answer or a changed
 * objective must never create the appearance of a gain in playing strength. */
export function compareTests(previous: TestRun | undefined, current: TestRun) {
  if (!previous || previous.suite !== current.suite || previous.answers.length !== current.answers.length) return;
  const result = {player:previous.player, budget:previous.budget, played:0, known:0,
    priorKept:0, kept:0, priorMatched:0, matched:0};
  for (const [index, answer] of current.answers.entries()) {
    const prior = previous.answers[index];
    if (prior.id !== answer.id) return;
    if (!answer.code || !prior.code) continue;
    result.played++;
    if (prior.reference === 'main' || prior.reference === 'variation') result.priorMatched++;
    if (answer.reference === 'main' || answer.reference === 'variation') result.matched++;
    if (prior.verdict === 'unknown' || answer.verdict === 'unknown' || prior.expected !== answer.expected) continue;
    result.known++;
    if (prior.verdict === 'kept') result.priorKept++;
    if (answer.verdict === 'kept') result.kept++;
  }
  return result;
}

export function poolFor(library: EndgameLibrary, suite: Suite) {
  if (suite === 'verified') return library.verified;
  return suite === 'book' ? library.problems : library.problems.filter(p => p.objective === suite);
}

/** The first N questions of a seed always match a longer test. Draw from
 * distinct sources each round, prefer unseen symmetries, and mix in a draw
 * every five questions when both objectives are available. */
export function selectQuestions(pool: readonly Problem[], count: number, seed: number) {
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw RangeError('题数或题组编号无效');
  const shuffled = [...pool];
  let state = seed >>> 0;
  for (let i = shuffled.length - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const j = Math.floor((state / 4294967296) * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const remaining = shuffled.map(item=>({item, symmetry:item.symmetryKey}));
  const sources = new Set<number>();
  const seen = new Set<string>();
  const questions: Problem[] = [];
  while (remaining.length && questions.length < count) {
    const wantDraw = questions.length % 5 === seed % 5;
    let best = -1, priority = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const {item,symmetry} = remaining[i];
      if (sources.has(item.study.number)) continue;
      const rank = (seen.has(symmetry) ? 2 : 0) + Number((item.objective === 'draw') !== wantDraw);
      if (rank < priority) { best = i; priority = rank; }
      if (!rank) break;
    }
    if (best < 0) { sources.clear(); continue; }
    const [{item,symmetry}] = remaining.splice(best,1);
    questions.push(item);
    sources.add(item.study.number);
    seen.add(symmetry);
  }
  return questions;
}

export interface Progress {
  attempts: number;
  favorite?: boolean;
  review?: boolean;
  last?: Answer;
}
export type ProgressMap = Record<string, Progress>;

export function recordAttempt(previous: Progress | undefined, answer: Answer): Progress {
  return {...previous, attempts:(previous?.attempts ?? 0) + 1, last:answer,
    review:answer.verdict === 'dropped' || (answer.verdict !== 'kept' && !!previous?.review)};
}

export type Filter = 'all' | 'win' | 'draw' | 'verified' | 'favorite' | 'review' | 'unplayed';
export function filterProblems(library: EndgameLibrary, progress: ProgressMap, filter: Filter, category: string, query: string) {
  const text = query.trim().replace(/\s/g, '');
  const pool = filter === 'verified' ? library.verified : filter === 'favorite' || filter === 'review'
    ? [...library.byId.values()] : library.problems;
  return pool.filter(item => {
    if (category && item.category !== category) return false;
    if (text && !item.title.replace(/\s/g, '').includes(text) && String(item.study.number) !== text &&
        !item.aliases?.some(n=>String(n)===text)) return false;
    if (filter === 'favorite' || filter === 'review') return progress[item.id]?.[filter];
    if (filter === 'unplayed') return !progress[item.id]?.attempts;
    return filter === 'all' || filter === 'verified' || item.objective === filter;
  });
}
