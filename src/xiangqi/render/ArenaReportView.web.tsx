import { useEffect, useRef, useState } from 'react';
import { arenaReportText, reportGrades, type ArenaReport } from '../arenaReport';
import { arenaRoles, roleNames } from '../arena';
import { engineLabels } from '../gameEngine';
import { exportArenaText } from '../arenaFiles.web';
import { redScoreLabel, type ReportGrade } from '../trendReport';
import { gradeColors } from './TrendMoveOverlay';

export function Grade({grade}:{grade:ReportGrade}) {
  return <span className="ar-grade"><i style={{background:grade==='未评级' ? 'var(--muted)' : gradeColors[grade]}}/>{grade}</span>;
}

export function ArenaReportView({report,initialGame,onClose,onJump}:{report:ArenaReport;initialGame:number;
  onClose:()=>void;onJump:(game:number,ply:number)=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index,setIndex] = useState(initialGame-1);
  const [filter,setFilter] = useState<ReportGrade | ''>('');
  const game = report.games[index];
  const {config,standings:score,grades,volume} = report;
  const name=volume?`xiangqi-arena-report-${volume.from}-${volume.to}`:'xiangqi-arena-report';
  const {moves,positions,counts} = game.evaluation;
  const rows = moves.filter(m=>!filter || m.grade===filter);
  useEffect(()=>{
    const element = dialog.current!;
    element.showModal();
    return ()=>element.close();
  },[]);
  return <dialog className="ar-report" ref={dialog} onCancel={onClose} aria-labelledby="ar-title">
    <header className="ar-row"><h2 id="ar-title">对弈测试报告</h2><button onClick={onClose}>关闭</button></header>
    <div className="ar-content">
      <div className="ar-row"><strong>{report.status} · {score.completed}/{config.games} 局</strong>
        <span>A 胜 {score.A}　和 {score.draws}　B 胜 {score.B}</span></div>
      <p>{arenaRoles.map(role=>`${roleNames[role]} ${engineLabels[config[role].engine]} · ${config[role].threads} 线程 · ${config[role].timeMs} ms`).join('　/　')}</p>
      {report.error && <p className="ar-error">{report.error}</p>}
      <div className="ar-scroll"><table><caption>{volume?'上方为全批胜负，下表为本卷着法':'全部已走着法按选手统计，未完局不计胜负'}</caption>
        <thead><tr><th>选手</th><th>手数</th>{reportGrades.map(g=><th key={g}>{g}</th>)}</tr></thead>
        <tbody>{(['A','B'] as const).map(seat=><tr key={seat}><th>{seat} · {engineLabels[config[seat].engine]}</th>
          <td>{grades[seat].total}</td>{reportGrades.map(g=><td key={g}>{grades[seat][g]}</td>)}</tr>)}</tbody>
      </table></div>
      <div className="ar-row ar-report-filter"><select aria-label="报告对局" value={index} onChange={e=>{setIndex(Number(e.target.value));setFilter('');}}>
        {report.games.map((g,i)=><option key={i} value={i}>第 {g.number} 局 · 红 {g.red} / 黑 {g.black} · {g.reason}</option>)}
      </select><select aria-label="筛选等级" value={filter} onChange={e=>setFilter(e.target.value as ReportGrade | '')}>
        <option value="">全部 {moves.length} 手</option>{reportGrades.map(g=><option key={g} value={g}>{g} · {counts.all[g]} 手</option>)}
      </select></div>
      <p>评分为红方视角，正分红优，负分黑优。点击实战着法可回到棋盘。</p>
      <div className="ar-scroll"><table>
        <thead><tr>{['手','选手','实战','评级','本手最佳','评估首选','红分变化','评级依据','实战深度 / 毫秒 / 线程','评估深度 / 毫秒 / 线程'].map(t=><th key={t}>{t}</th>)}</tr></thead>
        <tbody>{rows.map(m=>{
          const search = game.searches[m.ply-1], point = positions[m.ply-1];
          const metrics = (s:typeof point | typeof search)=>s.forced ? '唯一应着' : `${s.depth ?? '—'} / ${s.elapsedMs ?? '—'} / ${s.workers ?? '—'}`;
          return <tr key={m.ply}><td>{m.ply}</td><td>{game[m.side]} · {m.side==='red'?'红':'黑'}</td>
            <td><button className="ar-link" onClick={()=>onJump(game.number,m.ply)}>{m.played.name}</button></td>
            <td><Grade grade={m.grade}/></td><td>{m.best?.name ?? '—'}</td><td>{m.engineFirst?.name ?? '—'}</td>
            <td>{redScoreLabel(m.redScoreBefore)} → {redScoreLabel(m.redScoreAfter)}</td><td>{m.reason}</td>
            <td>{metrics(search)}</td><td>{metrics(point)}</td></tr>;
        })}</tbody>
      </table></div>
      {!rows.length && <p>没有匹配的着法</p>}
    </div>
    <footer className="ar-row"><span>报告保留生成时的进度</span><div className="ar-actions">
      <button onClick={()=>exportArenaText(arenaReportText(report),name+'.md','text/markdown')}>导出 Markdown</button>
      <button className="ar-primary" onClick={()=>exportArenaText(JSON.stringify(report,null,2),name+'.json','application/json')}>导出 JSON</button>
    </div></footer>
  </dialog>;
}
