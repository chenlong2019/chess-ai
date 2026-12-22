import { afterLegalMove, leafAfterMove, type Role, type RulePosition } from '../rules.ts';
import { evaluator, revealValue, value, WIN } from './evaluation.ts';
import { MAX_DEPTH } from './limits.ts';
import { deepen } from './deepSearch.ts';
import { orderedMoves, type Choice } from './moveOrder.ts';
import { distribution, type SearchPosition } from './probability.ts';

export const DEFAULT_TIME_MS = 1000;
export { MAX_DEPTH };
export function searchDepth(depth = MAX_DEPTH) {
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_DEPTH) throw new RangeError('Invalid Jieqi search depth');
  return depth;
}
export type SearchOptions = { timeMs?: number; now?: () => number; maxDepth?: number };
export type Branch = {
  revealed: Role | null; probability: number; check: boolean; score: number; reply: Choice | null;
};
export type Candidate = Choice & { branches: Branch[]; score: number; depth?: number };
export type SearchStats = { ttHits: number; cutoffs: number; chanceCuts: number; tacticalNodes: number };
export type Analysis = {
  // V1 archives have no version, per-candidate depth, fullDepth or stats.
  version?: 2; engineVersion?: '2.1.0' | '2.2.0'; fullDepth?: number; stats?: SearchStats;
  best: Choice | null; score: number | null; depth: number; complete: boolean;
  nodes: number; elapsedMs: number; candidates: Candidate[];
};
type Response = { kind: Role | null; p: number; mean: number; publicP: number; publicMean: number };
export type Line = {
  root: number; branchIndex: number; ranked: { move: Choice; score: number }[];
  board: RulePosition & { check: boolean }; branch: Branch; ownMean: number;
  replies: Choice[]; searched: number; minimum: number;
};

// 公开翻子可影响对手的选择。只有我方知道的暗吃身份，只能影响对该选择的预期收益。
function responses(enemy: ReturnType<typeof distribution>, visible: ReturnType<typeof distribution>): Response[] {
  return visible.outcomes.map(({ kind, probability, remainingMean }) => {
    const known = enemy.outcomes.find(item => item.kind === kind);
    return { kind, p: known?.probability ?? 0, mean: known?.remainingMean ?? 0,
      publicP: probability, publicMean: remainingMean };
  });
}

const scoreOf = (candidate: Candidate) => candidate.branches.reduce((sum, b) => sum + b.probability * b.score, 0);
const better = (a: number, b: number) => a > b + 1e-7;

/** 先分批完成前两层全宽搜索，随后逐层加深。全明局保留全部候选。 */
export function* search(position: SearchPosition, options: SearchOptions = {}): Generator<void, Analysis> {
  const maxDepth = searchDepth(options.maxDepth);
  const now = options.now ?? (() => performance.now());
  const start = now(), time = options.timeMs ?? DEFAULT_TIME_MS;
  if (!Number.isFinite(time) || time < 0) throw new RangeError('Invalid Jieqi time budget');
  // 预留快照和最后一次调度的时间。时限按整轮墙钟时间计算，包括让出主线程的间隔。
  const end = start + time - Math.min(8, time / 20);
  const own = distribution(position.own), enemy = distribution(position.enemy), visible = distribution(position.enemyPublic);
  const choices = orderedMoves(position, enemy.mean);
  const open = !position.board.some(p => p?.hidden);
  const bot = position.turn, evaluate = evaluator(bot, open);
  const utility = (score: number) => open ? score : revealValue(score);
  const lines: Line[] = [], roots: Candidate[] = [];
  let nextYield = 0;
  const first = choices[0];
  const result: Analysis = { version: 2, engineVersion: '2.2.0', fullDepth: 0, stats: { ttHits: 0, cutoffs: 0, chanceCuts: 0, tacticalNodes: 0 },
    best: first ? { from: first.from, to: first.to } : null,
    score: null, depth: 0, complete: !first, nodes: 0, elapsedMs: 0, candidates: [] };
  const finish = () => ({ ...result, elapsedMs: Math.max(0, now() - start) });
  if (!first || now() >= end) return finish();

  function publish(depth: 1 | 2, complete: boolean) {
    const snapshots = roots.map(c => ({ ...c, depth, score: scoreOf(c), branches: c.branches.map(b => ({ ...b })) }));
    const best = snapshots.reduce((a, b) => better(b.score, a.score) ? b : a);
    result.candidates = snapshots;
    result.best = { from: best.from, to: best.to };
    result.score = best.score;
    result.depth = depth;
    result.complete = complete;
    // 首层一经发布就已覆盖全部走法，第二层可能只覆盖部分应手。
    result.fullDepth = complete ? depth : 1;
  }

  for (const { from, to } of choices) {
    const branches: Branch[] = [];
    const outcomes = position.board[from]!.hidden ? own.outcomes : [{ kind: null, probability: 1, remainingMean: own.mean }];
    if (!outcomes.length) throw new Error('Missing Jieqi reveal distribution');
    for (const { kind, probability, remainingMean } of outcomes) {
      const child = afterLegalMove(position, from, to, kind);
      result.nodes++;
      // 先对未知暗吃按牌池均值估价。两车以内保持线性，更大优势再做近似压缩。
      // 对手不可按被吃暗子的真实身份分别选择应手。
      const branch: Branch = { revealed: kind, probability, check: child.check,
        score: utility(value(evaluate(child, 1), remainingMean, enemy.mean)), reply: null };
      branches.push(branch);
      if (!child.result && maxDepth !== 1) {
        const moves = child.keys.length === 1 ? [] : [...position.moves, { side: bot, check: child.check }];
        lines.push({ root: roots.length, branchIndex: branches.length - 1, ranked: [], board: { ...child, moves }, branch, ownMean: remainingMean,
          replies: [], searched: 0, minimum: Infinity });
      }
    }
    roots.push({ from, to, score: 0, branches });
    yield;
    if (now() >= end && roots.length < choices.length) return finish();
  }
  publish(1, !lines.length);
  if (result.complete || now() >= end) return finish();

  const flips = responses(enemy, visible);
  const faceUp = [{ kind: null, p: 1, mean: enemy.mean, publicP: 1, publicMean: visible.mean }];
  for (const width of [1, 4, 12, Infinity]) {
    let complete = true;
    for (const line of lines) {
      const { board, ownMean, branch } = line;
      if (!line.replies.length) {
        if (now() >= end) return finish();
        line.replies = orderedMoves(board, ownMean);
      }
      const limit = Math.min(width, line.replies.length);
      if (limit < line.replies.length) complete = false;
      while (line.searched < limit) {
        if (result.nodes >= nextYield) {
          nextYield = result.nodes + 24;
          yield;
          if (now() >= end) return finish();
        }
        const { from, to } = line.replies[line.searched++];
        let expected = 0, publicExpected = 0;
        const outcomes = board.board[from]!.hidden ? flips : faceUp;
        for (const outcome of outcomes) {
          const leaf = leafAfterMove(board, from, to, outcome.kind);
          result.nodes++;
          const features = evaluate(leaf, 2);
          publicExpected += outcome.publicP * utility(value(features, ownMean, outcome.publicMean));
          expected += outcome.p * utility(value(features, ownMean, outcome.mean));
        }
        if (maxDepth > 2) line.ranked.push({ move: { from, to }, score: publicExpected });
        if (better(line.minimum, publicExpected)) {
          line.minimum = publicExpected;
          branch.score = expected;
          branch.reply = { from, to };
        }
      }
    }
    publish(2, complete);
    if (complete) break;
  }
  if (maxDepth > 2 && result.score! < utility(WIN - 1) - 1e-7 && now() < end) {
    yield* deepen(position, result, lines, maxDepth, () => now() >= end);
  }
  return finish();
}
