import type { AnalysisEngine } from './analysisEngine';
import { NON_CAPTURE_LIMIT, repetitionBans } from './engine/repetition.js';
import { engineLabels } from './gameEngine';
import { cppMateThreshold } from './ponder';
import { writeFen } from './recordFormat';
import type { ReviewAnalysisResult } from './reviewAnalysis';
import { encode } from './setup';
import { namedMove } from './studyInput';
import { assessTrendMove, lossLimits, moveGrades, type MoveGrade } from './trendMove';
import type { GridPoint } from './types';
import type { restoreGameRecord } from './useGame';

type Review = ReturnType<typeof restoreGameRecord>['restored'];
type Point = ReviewAnalysisResult | undefined;
export type ReportGrade = MoveGrade | '未评级';
export const gradeRules = [
  '命中首选，或实战评分从行棋方看不低于首选，均为官招，本手最佳取实战着法。其余着法以走前首选为参考。',
  `普通失分 1–${lossLimits.优} 为优，${lossLimits.优+1}–${lossLimits.良} 为良，${lossLimits.良+1}–${lossLimits.中} 为中，${lossLimits.中+1}–${lossLimits.差} 为差，超过 ${lossLimits.差} 为错。`,
  '涉及必胜分时，若评分降低，丢失必胜或转为必败记错，仅杀棋距离变化记优。',
  '分数来自走前和走后局面的独立搜索，只能估算着法优劣。遇到无分的唯一合法应着，沿实战比较后续局面。不同引擎的评分不作比较。',
];
const notes = [
  '仅含主线。局面 0 是开局，第 n 手的首选来自局面 n−1，局面 n 为走后局面。复查重复局面请从开局按顺序回放。',
  'redScore 为红方视角，正红优、负黑优。turnScore 是该局面轮走方视角的标准化评分。moverChange 为本手行棋方分数变化，负数表示失分。',
  'best 是棋盘箭头对应的着法，engineFirst 是走前排除禁着后的首选。唯一合法着由棋规直接给出。comparisonPly 标明实际比较的局面。',
  `评分绝对值达到 ${cppMateThreshold} 表示必胜分，不能直接计算失分。null 表示无数据或不适用。`,
  '着法含中文名、ICCS 和引擎坐标 xyxy（左上角为 00）。error 与已有结果同时出现时，表示重算失败，保留上次结果。',
];

function notation({name, from, to}: ReturnType<typeof namedMove>) {
  const square = ({col,row}:GridPoint) => 'ABCDEFGHI'[col] + (9-row);
  return {name, iccs:`${square(from)}-${square(to)}`, xyxy:`${from.col}${from.row}${to.col}${to.row}`};
}

// Board snapshots never change while a scan advances. Build their FENs once per open report.
export function trendMainLine(review: Review) {
  const {history} = review;
  const firstRound = Number(review.pgnHeaders?.FEN?.trim().split(/\s+/)[5]);
  let round = Number.isSafeInteger(firstRound) && firstRound > 0 ? firstRound : 1;
  let quiet = 0;
  const positions = Array.from({length:history.length + 1}, (_,ply) => {
    const step = history[ply], previous = history[ply-1];
    const turn = step?.turn ?? review.turn;
    const board = step?.before ?? previous?.after ?? encode(review.pieces);
    if (previous) {
      const {row,col} = previous.move.to;
      // A change of side in a study breaks the reversible suffix, as does a capture.
      quiet = previous.turn === turn || previous.before[row][col] ? 0 : Math.min(quiet+1, NON_CAPTURE_LIMIT);
      if (previous.turn === 'black' || turn === 'red') round++;
    }
    const fen = writeFen(board.map(row => row.map(p => p.toString(16)).join('')).join('/'), turn, round, quiet);
    return {ply, turn, fen};
  });
  const played = history.map(step => notation(namedMove(step.before, step.move)));
  return {review, positions, played};
}

function restrictions(review:Review, ply:number, point:Point, error?:string) {
  if (point ? !point.banned : !error) return [];
  const step = review.history[ply];
  const {turn,pieces} = step ?? review;
  const board = step?.before ?? review.history[ply-1]?.after ?? encode(pieces);
  // A failed search has no cached result. Recover the same rule restrictions from the prefix.
  const bans = point?.banned ?? repetitionBans(review.history.slice(0,ply),pieces,board,turn);
  const square = (index:number) => ({col:index%9, row:Math.floor(index/9)});
  return Array.from(bans, ([key,reason]) => ({
    ...notation(namedMove(board, {from:square(Math.floor(key/90)),to:square(key%90)})), reason,
  }));
}

export interface TrendScan {
  points: readonly Point[];
  errors: Readonly<Record<number, string | undefined>>;
  analyzingPly: number | null;
  timeMs: number;
}

export function buildTrendReport(line:ReturnType<typeof trendMainLine>, title:string, engine:AnalysisEngine,
  {points, errors, analyzingPly, timeMs}:TrendScan) {
  const {review,played} = line;
  const positions = line.positions.map(position => {
    const {ply} = position, point = points[ply], error = errors[ply];
    const status = error ? (point ? '重算失败' : '失败') : analyzingPly === ply ? (point ? '重算中' : '分析中')
      : point ? '完成' : '未分析';
    const redScore = point?.redScore ?? null;
    const turnScore = redScore === null || position.turn === 'red' || redScore === 0 ? redScore : -redScore;
    return {...position, status, error, engine:point?.engine, redScore, turnScore,
      first:point?.move ? notation(point.move) : null, forced:point?.forced, terminal:point?.terminal, proven:point?.proven,
      depth:point?.depth, nodes:point?.nodes, elapsedMs:point?.elapsedMs, workers:point?.workers,
      banned:restrictions(review,ply,point,error)};
  });
  const empty = () => ({total:0, 官招:0, 优:0, 良:0, 中:0, 差:0, 错:0, 未评级:0});
  const counts = {all:empty(), red:empty(), black:empty()};
  const moves = played.map((actual,index) => {
    const ply = index+1, before = positions[index], after = positions[ply];
    const {move,reason,comparisonPly,moverChange} = assessTrendMove(review.history,points,ply);
    const grade:ReportGrade = move?.grade ?? '未评级';
    for (const group of [counts.all,counts[before.turn]]) {
      group.total++;
      group[grade]++;
    }
    return {ply, side:before.turn, played:actual, best:move ? notation(move.best) : null, engineFirst:before.first,
      grade, reason, redScoreBefore:before.redScore, redScoreAfter:after.redScore,
      comparisonPly:comparisonPly ?? null, comparisonRedScore:comparisonPly == null ? null : positions[comparisonPly].redScore,
      moverChange:moverChange ?? null};
  });
  const completed = positions.filter(p => points[p.ply]).length;
  const failures = positions.filter(p => p.error).length;
  return {format:'xiangqi-trend-report', version:1, title, recordResult:review.recordResult ?? '*',
    engine, timeMs, progress:{completed, total:positions.length, failures, analyzingPly,
      complete:completed === positions.length && !failures && analyzingPly === null},
    counts, gradeRules, notes, moves, positions};
}

export type TrendReportData = ReturnType<typeof buildTrendReport>;
export type ReportMove = TrendReportData['moves'][number];

export function redScoreLabel(score:number | null) {
  if (score === null) return '—';
  if (Math.abs(score) >= cppMateThreshold) return score > 0 ? '红必胜' : '黑必胜';
  return score > 0 ? '+' + score : String(score);
}

export function trendReportText(report:TrendReportData) {
  const {counts,progress,positions,engine,timeMs} = report;
  const grades:ReportGrade[] = [...moveGrades,'未评级'];
  const describe = (m:ReportMove['best']) => m ? `${m.name} ${m.iccs}` : '—';
  const clean = (s:string) => s.replace(/[\r\n]+/g,' ').replaceAll('|','\\|');
  const lines = [`# ${clean(report.title)} · 主线分析报告`,
    `${engineLabels[engine]} · ${timeMs} 毫秒/步 · 已分析 ${progress.completed}/${progress.total} 个局面 · ${progress.failures} 个失败 · 棋谱结果 ${report.recordResult}`,
    '',`| 行棋方 | 手数 | ${grades.join(' | ')} |`,'|---|---|---|---|---|---|---|---|---|',
    ...(['all','red','black'] as const).map(side => `| ${{all:'全部',red:'红方',black:'黑方'}[side]} | ${counts[side].total} | ${grades.map(g=>counts[side][g]).join(' | ')} |`),
    '',...gradeRules.map(rule => '- ' + rule),'- 正分红优，负分黑优。变化从行棋方看，负数为失分。局面 0 是开局。',
    '', '## 主线逐手', '| 手 | 方 | 实战 | 等级 | 本手最佳 | 走前首选 | 红分前→后 | 变化 | 评级依据 |',
    '|---|---|---|---|---|---|---|---|---|'];
  for (const m of report.moves) {
    const cross = m.comparisonPly && m.comparisonPly !== m.ply ? `，取局面 ${m.comparisonPly} 的 ${redScoreLabel(m.comparisonRedScore)}` : '';
    lines.push(`| ${m.ply} | ${m.side==='red'?'红':'黑'} | ${describe(m.played)} | ${m.grade} | ${describe(m.best)} | ${describe(m.engineFirst)} | ${redScoreLabel(m.redScoreBefore)} → ${redScoreLabel(m.redScoreAfter)} | ${m.moverChange ?? '—'} | ${m.reason}${cross} |`);
  }
  lines.push('', '## 各局面搜索记录', '局面 n 是第 n 手走完后的局面。重算失败时沿用旧结果。',
    '| 局面 | FEN | 引擎 | 首选 | 红分 | 深度 | 节点 | 毫秒 | 线程 | 状态及禁着 |','|---|---|---|---|---|---|---|---|---|---|');
  for (const p of positions) {
    const info = [p.status,p.terminal,p.forced && '唯一合法着',p.error,...p.banned.map(m => `${m.iccs} 禁着（${m.reason}）`)].filter(Boolean).join(' · ');
    lines.push(`| ${p.ply} | ${p.fen} | ${p.engine ?? '—'} | ${p.first?.iccs ?? '—'} | ${p.redScore ?? '—'} | ${p.depth ?? '—'} | ${p.nodes ?? '—'} | ${p.elapsedMs ?? '—'} | ${p.workers ?? '—'} | ${clean(info)} |`);
  }
  return lines.join('\n');
}
