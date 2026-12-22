import { afterLegalMove, inCheck, opposite, type Role, type RulePosition } from '../rules.ts';
import { evaluator, value, WIN } from './evaluation.ts';
import { orderedMoves, type Choice } from './moveOrder.ts';
import { distribution, kinds, material, type Counts, type SearchPosition } from './probability.ts';
import type { Analysis, Line } from './search.ts';

type Board = RulePosition & { check: boolean };
type Pool = { counts: Counts; id: number; size: number; mean: number };
type Pools = { own: Pool; enemy: Pool; visible: Pool; hiddenEnemy: number };
type Result = { score: number; move: Choice | null };
type Entry = Result & { depth: number; bound: 'exact' | 'upper' | 'lower' };
const epsilon = 1e-7;
const expired = Symbol('search expired');
const outcomeOrder: Role[] = ['pawn', 'rook', 'horse', 'elephant', 'advisor', 'cannon'];

function planFor(hidden: number) {
  if (hidden >= 20) return { roots: 6, replies: 3, width: 2, extra: 2 };
  if (hidden >= 10) return { roots: 7, replies: 4, width: 3, extra: 2 };
  if (hidden) return { roots: 8, replies: 5, width: 4, extra: 3 };
  // 没有暗子时，保留全部合法着法。只允许有上下界保证的 Alpha-Beta 剪枝。
  return { roots: Infinity, replies: Infinity, width: Infinity, extra: 3 };
}

function selectMoves(pos: Board, targetMean: number, tactical: boolean, width: number) {
  const moves = orderedMoves(pos, targetMean, tactical && !pos.check);
  if (pos.check) return moves;
  const ranked: (Choice & { score: number })[] = [];
  for (const { from, to } of moves) {
    const man = pos.board[from]!, target = pos.board[to];
    const gain = !target ? 0 : target.hidden ? targetMean : material[target.kind];
    if (tactical && (!target || (man.hidden && (target.hidden || gain < material.horse)))) continue;
    let check = false;
    if (!man.hidden && !tactical) {
      const copy = pos.board.slice();
      copy[from] = null;
      copy[to] = man;
      check = inCheck(copy, opposite(pos.turn));
    }
    const cost = man.hidden ? 320 : material[man.kind];
    const score = gain - (target ? cost * .09 : 0) + (check ? 440 : 0) + (man.hidden ? 10 : 0) - Math.abs(to % 9 - 4);
    ranked.push({ from, to, score });
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, tactical ? 1 : width);
}

/** 第二层的公开应手排序和所有揭子分支保留下来。每次迭代都从同一组根着开始。
 * 生成器在递归内部也让出主线程，过期时丢弃整轮临时评分。 */
export function* deepen(position: SearchPosition, report: Analysis, lines: Line[], limit: number, timeout: () => boolean) {
  const bot = position.turn, evaluate = evaluator(bot), stats = report.stats!;
  const hidden = position.board.filter(p => p?.hidden).length;
  const plan = planFor(hidden);
  const table = new Map<string, Entry>();
  let tableChars = 0;
  const bags = new Map<number, Pool>();
  function pool(counts: Counts) {
    const id = kinds.reduce((n, kind) => 8 * n + counts[kind], 0);
    const old = bags.get(id);
    if (old) return old;
    const { size, mean } = distribution(counts);
    const bag = { counts, id, size, mean };
    bags.set(id, bag);
    return bag;
  }
  const remove = (bag: Pool, kind: Role) => pool({ ...bag.counts, [kind]: bag.counts[kind] - 1 });
  const start = { own: pool(position.own), enemy: pool(position.enemy), visible: pool(position.enemyPublic),
    hiddenEnemy: position.board.filter(p => p?.hidden && p.side !== bot).length };
  function reveal(pools: Pools, ours: boolean, kind: Role | null, tookHidden: boolean): Pools {
    const hiddenEnemy = pools.hiddenEnemy - Number(ours ? tookHidden : !!kind);
    if (!kind && pools.hiddenEnemy === hiddenEnemy && (hiddenEnemy || pools.enemy === pools.visible)) return pools;
    const visible = !ours && kind ? remove(pools.visible, kind) : pools.visible;
    const enemy = !hiddenEnemy ? visible : !ours && kind ? remove(pools.enemy, kind) : pools.enemy;
    return { own: ours && kind ? remove(pools.own, kind) : pools.own, enemy, visible, hiddenEnemy };
  }
  let furthest = 0;
  function* play(pos: Board, pools: Pools, ply: number, depth: number, move: Choice, alpha: number, beta: number): Generator<void, number> {
    const ours = pos.turn === bot;
    function* visit(kind: Role | null, lo: number, hi: number): Generator<void, number> {
      if ((report.nodes & 15) === 0) {
        yield;
        if (timeout()) throw expired;
      }
      const child = afterLegalMove(pos, move.from, move.to, kind);
      const moves = child.keys.length === 1 ? [] : [...pos.moves, { side: pos.turn, check: child.check }];
      ++report.nodes;
      if (depth <= 0) ++stats.tacticalNodes;
      furthest = Math.max(furthest, ply + 1);
      return (yield* solve({ ...child, moves }, reveal(pools, ours, kind, !!pos.board[move.to]?.hidden), ply + 1, depth - 1, lo, hi)).score;
    }
    if (!pos.board[move.from]!.hidden) return yield* visit(null, alpha, beta);
    const bag = ours ? pools.own : pools.enemy;
    let left = bag.size, sum = 0;
    // 未访问棋种的总分介于 ±left * WIN。只有整个期望已越界时才截断。
    for (const kind of outcomeOrder) {
      const n = bag.counts[kind];
      if (!n) continue;
      left -= n;
      const lo = Math.max(-WIN, (alpha * bag.size - sum - left * WIN) / n - epsilon);
      const hi = Math.min(WIN, (beta * bag.size - sum + left * WIN) / n + epsilon);
      const score = yield* visit(kind, lo, hi);
      if (score <= lo || score >= hi) {
        if (left) ++stats.chanceCuts;
        return score <= lo ? alpha : beta;
      }
      sum += n * score;
      if (left && (sum + left * WIN <= alpha * bag.size || sum - left * WIN >= beta * bag.size)) {
        ++stats.chanceCuts;
        return sum + left * WIN <= alpha * bag.size ? alpha : beta;
      }
    }
    return sum / bag.size;
  }

  function* solve(pos: Board, pools: Pools, ply: number, depth: number, alpha: number, beta: number,
    prepared?: Choice[]): Generator<void, Result> {
    const stand = () => value(evaluate(pos, ply), pools.own.mean, pools.enemy.mean);
    if (pos.result || depth <= -plan.extra) return { score: stand(), move: null };
    const ours = pos.turn === bot;
    const checks = pos.moves.map(m => (m.side === 'red' ? 2 : 0) + Number(m.check)).join('');
    const key = `${pos.keys.join('|')}/${checks}/${pos.quietPlies}/${ply}/${pools.own.id}/${pools.enemy.id}/${pools.visible.id}`;
    const entry = table.get(key);
    if (entry && entry.depth === depth && (entry.bound === 'exact' || (entry.bound === 'lower' && entry.score >= beta) ||
      (entry.bound === 'upper' && entry.score <= alpha))) {
      ++stats.ttHits;
      return entry;
    }
    const startAlpha = alpha, startBeta = beta;
    let best: Choice | null = null, score = ours ? -WIN : WIN;
    if (!ours && pools.enemy !== pools.visible) {
      // 模拟对手时隔离我方私有情报。沿公开树的应手，再按我方所见的牌池估值。
      best = (yield* solve(pos, { ...pools, enemy: pools.visible }, ply, depth, -WIN, WIN, prepared)).move;
      score = best ? yield* play(pos, pools, ply, depth, best, alpha, beta) : stand();
    } else {
      if (depth <= 0 && !pos.check) {
        score = stand();
        if (ours) alpha = Math.max(alpha, score);
        else beta = Math.min(beta, score);
        if (alpha >= beta) return { score, move: null };
      }
      const moves = prepared ?? (hidden ? selectMoves(pos, ours ? pools.enemy.mean : pools.own.mean, depth <= 0, plan.width)
        : orderedMoves(pos, 0, depth <= 0 && !pos.check));
      if (!prepared && entry?.move) {
        const at = moves.findIndex(m => m.from === entry.move!.from && m.to === entry.move!.to);
        if (at > 0) moves.unshift(...moves.splice(at, 1));
      }
      for (const m of moves) {
        const v = yield* play(pos, pools, ply, depth, m, alpha, beta);
        if (ours ? v > score + epsilon : v < score - epsilon) { best = m; score = v; }
        if (ours) alpha = Math.max(alpha, score);
        else beta = Math.min(beta, score);
        if (alpha >= beta) { ++stats.cutoffs; break; }
      }
    }
    const result: Entry = { move: best, score, depth, bound: score <= startAlpha ? 'upper' : score >= startBeta ? 'lower' : 'exact' };
    // A worker may have a 48 MiB heap. Bound this per-turn cache on mobile too.
    if (table.size >= 8192 || tableChars + key.length > 2_000_000) {
      table.clear();
      tableChars = 0;
    }
    if (!entry || !table.size) tableChars += key.length;
    table.set(key, result);
    return result;
  }

  const indices = report.candidates.map((_, i) => i);
  const active = hidden ? indices.sort((a, b) => report.candidates[b].score - report.candidates[a].score)
    .slice(0, plan.roots).sort((a, b) => a - b) : indices;
  const work = hidden ? lines.filter(line => active.includes(line.root)) : lines;
  for (const line of work) {
    line.replies = line.ranked.sort((a, b) => a.score - b.score)
      .slice(0, line.board.check ? undefined : plan.replies).map(item => item.move);
  }
  try {
    for (let depth = 3; depth <= limit; ++depth) {
      const next = report.candidates.map(c => ({ ...c, branches: c.branches.map(b => ({ ...b })) }));
      furthest = 0;
      for (const line of work) {
        if (timeout()) return;
        const branch = next[line.root].branches[line.branchIndex];
        const result = yield* solve(line.board, reveal(start, true, branch.revealed, !!position.board[next[line.root].to]?.hidden), 1, depth - 1, -WIN, WIN, line.replies);
        branch.score = result.score;
        branch.reply = result.move;
      }
      if (furthest < depth || timeout()) return;
      let score = -WIN;
      for (const i of active) {
        const c = next[i];
        c.score = c.branches.reduce((sum, b) => sum + b.probability * b.score, 0);
        c.depth = depth;
        if (c.score > score + epsilon) { report.best = { from: c.from, to: c.to }; score = c.score; }
      }
      report.score = score;
      report.candidates = next;
      report.depth = depth;
      report.complete = !hidden;
      if (!hidden) {
        report.fullDepth = depth;
        // 已在完整层内证实胜负和最短距离。战术延伸内的杀棋仍需下一轮复核。
        if (Math.abs(score) >= WIN - depth) return;
        for (const line of work) {
          const reply = next[line.root].branches[line.branchIndex].reply;
          const at = line.replies.findIndex(m => m.from === reply?.from && m.to === reply.to);
          if (at > 0) line.replies.unshift(...line.replies.splice(at, 1));
        }
      }
    }
  } catch (error) {
    if (error !== expired) throw error;
  }
}
