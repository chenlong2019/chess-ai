import { arenaRoles, roleNames, standings, type ArenaBatch, type ArenaGame, type Seat } from './arena';
import { engineLabels } from './gameEngine';
import { moveGrades } from './trendMove';
import { buildTrendReport, trendMainLine, trendReportText } from './trendReport';

export const reportGrades = [...moveGrades,'未评级'] as const;
export function gameReport(game:ArenaGame, config:ArenaBatch['config']) {
  return buildTrendReport(trendMainLine(game.review),`第 ${game.number} 局`,config.judge.engine,{
    points:game.points,timeMs:config.judge.timeMs,errors:{},analyzingPly:null,
  });
}

export function arenaReport(batch:ArenaBatch, status:string, error?:string, batchScore?:ReturnType<typeof standings>, split=false) {
  const {config} = batch;
  const totals = () => ({total:0,官招:0,优:0,良:0,中:0,差:0,错:0,未评级:0});
  const grades = {A:totals(),B:totals()};
  const games = batch.games.map(game => {
    const evaluation = gameReport(game,config);
    for (const side of ['red','black'] as const) {
      const counts = evaluation.counts[side], sum = grades[game[side]];
      sum.total += counts.total;
      for (const grade of reportGrades) sum[grade] += counts[grade];
    }
    // Keep participant scores separate from the judge's position scores.
    const searches = game.searches.map(({engine,depth,workers,elapsedMs,nodes,redScore,forced,proven},i) => {
      const {ply,side,played} = evaluation.moves[i];
      return {ply,seat:game[side],side,played,engine,depth,workers,elapsedMs,nodes,redScore,forced,proven};
    });
    return {number:game.number,red:game.red,black:game.black,result:evaluation.recordResult,
      reason:game.reason ?? '未完局',searches,evaluation};
  });
  return {format:'xiangqi-arena-report',version:1,createdAt:new Date().toISOString(),status,error,config,
    standings:batchScore??standings(batch.games),grades,games,
    ...(split&&batch.games.length?
      {volume:{from:batch.games[0].number,to:batch.games[batch.games.length-1].number,standings:standings(batch.games)}}:{})};
}

export type ArenaReport = ReturnType<typeof arenaReport>;
export function arenaReportText(report:ArenaReport) {
  const {config,standings:score,grades} = report;
  const lines = ['# AI 对弈测试报告','',`${report.status} · ${score.completed}/${config.games} 局 · A 胜 ${score.A} · 和 ${score.draws} · B 胜 ${score.B}`,
    `${config.alternate ? '逐局交换红黑方' : 'A 固定执红'} · 每局最多 ${config.maxPlies} 手，达到上限仍未终局计和。未完局仅统计着法。`,
    ...(report.volume?[`全批胜负见上方。本卷仅统计第 ${report.volume.from} 至 ${report.volume.to} 局的着法。`]:[]),
    ...arenaRoles.map(role => `- ${roleNames[role]} · ${engineLabels[config[role].engine]} · ${config[role].threads} 线程 · ${config[role].timeMs} 毫秒`),
    '',`| 选手 | 手数 | ${reportGrades.join(' | ')} |`,'|---|---|---|---|---|---|---|---|---|',
    ...(['A','B'] as Seat[]).map(seat => `| ${seat} | ${grades[seat].total} | ${reportGrades.map(g=>grades[seat][g]).join(' | ')} |`)];
  if (report.error) lines.push('',`中断原因：${report.error}`);
  for (const game of report.games) {
    lines.push('',`## 第 ${game.number} 局 · 红 ${game.red} 对黑 ${game.black} · ${game.reason}`,'',
      '### 参赛引擎搜索','正分红优，负分黑优。下方评级来自独立评估引擎。',
      '| 手 | 选手 | 着法 | 红分 | 深度 | 节点 | 毫秒 | 实际线程 |','|---|---|---|---|---|---|---|---|',
      ...game.searches.map(s => `| ${s.ply} | ${s.seat} | ${s.played.name} ${s.played.iccs} | ${s.forced ? '唯一应着' : s.redScore ?? '—'} | ${s.depth} | ${s.nodes ?? '—'} | ${s.elapsedMs ?? '—'} | ${s.workers ?? '—'} |`),
      '',trendReportText(game.evaluation).replace(/^#/gm,'###'));
  }
  return lines.join('\n');
}
