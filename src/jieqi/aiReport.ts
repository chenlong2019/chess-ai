import type { Analysis, SearchPosition } from '../../modules/jieqi-engine/ai/engine';
import type { Choice } from '../../modules/jieqi-engine/ai/moveOrder';
import { distribution } from '../../modules/jieqi-engine/ai/probability.ts';
import { MAX_DEPTH } from '../../modules/jieqi-engine/ai/search.ts';
import { afterLegalMove, legalTargets, SQUARES, type Position } from '../../modules/jieqi-engine/rules.ts';
import { isSimulation, type SimulationProfile } from './engineOptions.ts';

export type SimulationMove = Choice & {
  visits: number; mean: number; provenWin: boolean; provenLoss?: boolean;
  deviation?: number; mateRisk?: number; prior?: number;
};
export type SimulationReport = {
  engine: 'jieqiv2' | 'jieqiv2-js'; version: string; profile: SimulationProfile;
  best: Choice | null; depth: number; elapsedMs: number; nodes: number; simulations: number;
  cancelled?: boolean; candidates: SimulationMove[];
};
export type AIReport = Analysis | SimulationReport;
export type AIReply = { engine: 'C++' | 'TypeScript'; best: Choice; analysis: AIReport | null };

export function isChoice(move: Choice | null): move is Choice {
  return !!move && Number.isInteger(move.from) && Number.isInteger(move.to) &&
    move.from >= 0 && move.from < SQUARES && move.to >= 0 && move.to < SQUARES && move.from !== move.to;
}

function legalMoves(position: Position) {
  const moves = new Set<number>();
  for (let from = 0; from < SQUARES; ++from) {
    for (const to of legalTargets(position, from)) moves.add(from * SQUARES + to);
  }
  return moves;
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const bounded = (n: number | undefined, min: number) => n !== undefined && Number.isFinite(n) && n >= min && n <= 1;
const outcome = (move: SimulationMove) => move.provenWin ? 1 : move.provenLoss ? -1 : 0;

function outranks(a: SimulationMove, b: SimulationMove) {
  if (outcome(a) !== outcome(b)) return outcome(a) > outcome(b);
  if (a.visits !== b.visits) return a.visits > b.visits;
  return a.mean > b.mean;
}

// JQ2 returns a ranked root, not a list of expected scores. Only display a
// matching, complete report, including when the user restores an old game.
export function readSimulation(value: unknown, position: Position, profile: SimulationProfile): AIReply | null {
  const report = value as SimulationReport | null;
  const js = profile === 'jq2-js';
  if (!report || !isSimulation(profile) || report.profile !== profile || report.engine !== (js ? 'jieqiv2-js' : 'jieqiv2') ||
      typeof report.version !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(report.version) ||
      (report.cancelled !== undefined && report.cancelled !== false) || !isChoice(report.best) ||
      !count(report.depth) || !report.depth || report.depth > 16 || !count(report.nodes) || !report.nodes ||
      !count(report.simulations) || !report.simulations || !Number.isFinite(report.elapsedMs) || report.elapsedMs < 0 ||
      !Array.isArray(report.candidates) || !report.candidates.length) return null;
  const moves = legalMoves(position);
  if (moves.size !== report.candidates.length) return null;
  let total = 0;
  let previous: SimulationMove | undefined;
  for (const c of report.candidates) {
    if (!isChoice(c) || !moves.delete(c.from * SQUARES + c.to) || !count(c.visits) || !bounded(c.mean, -1) ||
        (!c.visits && c.mean !== 0) || typeof c.provenWin !== 'boolean' || (c.provenWin && c.provenLoss) ||
        (js ? c.provenLoss !== undefined : typeof c.provenLoss !== 'boolean' || !bounded(c.mateRisk, 0) ||
          !bounded(c.deviation, 0) || !bounded(c.prior, -1)) || (previous && outranks(c, previous))) return null;
    previous = c;
    total += c.visits;
  }
  const first = report.candidates[0];
  if (total !== report.simulations || first.from !== report.best.from || first.to !== report.best.to) return null;
  return { engine: js ? 'TypeScript' : 'C++', best: report.best, analysis: report };
}

// 不同深度的分值不能直接比较。先列出完成同一轮选搜的着法，再列两层初评。
export function ranked(report: Analysis) {
  return [...report.candidates].sort((a, b) => ((b.depth ?? report.depth) - (a.depth ?? report.depth)) ||
    (Math.abs(a.score - b.score) <= 1e-7 ? 0 : b.score - a.score));
}

// 兼容 V1 存档。损坏的报告只会被丢弃，实际落子仍由对局裁判复核。
export function readReport(report: Analysis | null, position: SearchPosition, engine: AIReply['engine']): AIReply | null {
  if (!report || typeof report !== 'object' || 'simulations' in report || !isChoice(report.best) || !legalTargets(position, report.best.from).includes(report.best.to) ||
    !Number.isInteger(report.depth) || report.depth < 0 || report.depth > MAX_DEPTH || typeof report.complete !== 'boolean' ||
    !Number.isSafeInteger(report.nodes) || report.nodes < 0 || !Number.isFinite(report.elapsedMs) || report.elapsedMs < 0 ||
    !Array.isArray(report.candidates) || report.candidates.length > SQUARES * 16) return null;
  const { best, depth, complete, version, fullDepth } = report;
  const selective = depth > 2 && !complete;
  if (version === 2) {
    // V2.0 即使全明也只选搜，从 V2.1 起在起始盘面没有暗子时全宽加深。
    const fullSearch = (report.engineVersion === '2.1.0' || report.engineVersion === '2.2.0') && !position.board.some(p => p?.hidden);
    if (depth > 2 && complete !== fullSearch) return null;
    if (fullDepth !== (complete ? depth : selective ? 2 : Math.min(1, depth))) return null;
  } else if (version !== undefined || depth > 2) return null;
  if (!depth) {
    if (report.candidates.length || report.score !== null) return null;
  } else {
    const chosen = report.candidates.find(c => c?.from === best.from && c.to === best.to);
    if (!chosen || !Number.isFinite(report.score) || chosen.score !== report.score || (chosen.depth ?? depth) !== depth) return null;
    // 即使只给部分着法加深，原来的全部合法候选和每个可揭身份也都必须保留。
    const moves = legalMoves(position);
    if (moves.size !== report.candidates.length) return null;
    const flips = new Map(distribution(position.own).outcomes.map(item => [item.kind, item.probability]));
    for (const c of report.candidates) {
      if (!isChoice(c) || 'visits' in c || !Number.isFinite(c.score) || (version === 2 && c.depth !== depth && !(selective && c.depth === 2)) ||
        (version === undefined && c.depth !== undefined) || ((c.depth ?? depth) === depth && c.score > chosen.score + 1e-7) ||
        !Array.isArray(c.branches) || !c.branches.length || c.branches.length > 6) return null;
      if (!moves.delete(c.from * SQUARES + c.to)) return null;
      const hidden = position.board[c.from]!.hidden;
      if (c.branches.length !== (hidden ? flips.size : 1)) return null;
      const outcomes = new Set();
      let probability = 0, score = 0;
      for (const b of c.branches) {
        if (!b || !Number.isFinite(b.score) || !Number.isFinite(b.probability) || b.probability <= 0 || b.probability > 1 ||
          typeof b.check !== 'boolean' || outcomes.has(b.revealed)) return null;
        const weight = b.revealed === null ? (hidden ? 0 : 1) : hidden ? flips.get(b.revealed) : 0;
        if (!weight || Math.abs(b.probability - weight) > 1e-7) return null;
        const next = afterLegalMove(position, c.from, c.to, b.revealed);
        if (next.check !== b.check) return null;
        if (depth === 1 || next.result) {
          if (b.reply !== null) return null;
        } else if (!isChoice(b.reply) || !legalTargets(next, b.reply.from).includes(b.reply.to)) return null;
        outcomes.add(b.revealed);
        probability += b.probability;
        score += b.probability * b.score;
      }
      if (Math.abs(probability - 1) > 1e-7 || Math.abs(score - c.score) > 1e-6) return null;
    }
  }
  return { engine, best, analysis: report };
}
