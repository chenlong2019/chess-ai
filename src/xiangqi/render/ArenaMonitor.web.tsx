import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AppIcon } from '../AppIcon';
import { arenaSlots, type standings, type ArenaConfig } from '../arena';
import type { Preview } from '../arenaRemote.web';
import { engineLabels } from '../gameEngine';
import { INITIAL_PIECES } from '../initialPosition';
import { redScoreLabel } from '../trendReport';
import { stateLabels } from '../useArena.web';
import { Grade } from './ArenaReportView.web';
import { ArenaThumbnail } from './ArenaThumbnail.web';

type ArenaStatus = keyof typeof stateLabels;
const pageSize = 12;
type Slot = ReturnType<typeof arenaSlots<Preview>>[number];
type Filter = 'all' | Slot['group'];

function MonitorCard({slot,config,status,dark,onWatch,parallel}:{parallel?:boolean;slot:Slot;config:ArenaConfig;status:ArenaStatus;
  dark:boolean;onWatch:(number:number)=>void}) {
  const {game,number,red,black,group} = slot;
  const ply = game?.ply ?? 0;
  const move = game?.lastMove;
  const grade = game?.grade;
  const live = group==='current' && status==='running';
  const label = !game ? status==='stopped' ? '已取消' : '待开始' : game.reason ?? (!live ? stateLabels[status]
    : game.judging ? '评估中' : game.turn==='red' ? '红方思考' : '黑方思考');
  return <button className="ar-monitor-card" data-game={number} data-live={live} disabled={!game}
    aria-label={`${game?.reason?'回放':'观战'}第 ${number} 局`} aria-describedby={`ar-game-${number}`}
    onClick={()=>onWatch(number)}>
    <span className="ar-row ar-monitor-title"><strong>第 {number} 局</strong>
      <span className="ar-monitor-state">{label}</span>{game && <AppIcon name="chevron" size={15} color="var(--muted)"/>}</span>
    <span className="ar-row ar-opponents">
      <span><span className="ar-red">红</span>{red} · {engineLabels[config[red].engine]}</span>
      <span>{black} · {engineLabels[config[black].engine]}<span className="ar-black">黑</span></span>
    </span>
    <ArenaThumbnail pieces={game?.pieces ?? INITIAL_PIECES} lastMove={game?.lastMove} dark={dark}/>
    <span className="ar-row ar-monitor-detail" id={`ar-game-${number}`}>
      <span className="ar-visually-hidden">红 {red} 对黑 {black}，{label}</span>
      {game ? <><span>{ply} 手</span>{move && <strong className={ply%2?'ar-red-text':''}>{move.name}</strong>}
        {grade && <Grade grade={grade}/>}
        <span className="ar-monitor-score">红分 <b>{redScoreLabel(game.redScore ?? null)}</b></span></>
        : <span>{status==='stopped' ? '本局未开赛' : parallel ? '等待调度' : number===1 ? '等待开始测试' : `第 ${number-1} 局结束后开始`}</span>}
    </span>
  </button>;
}

interface MonitorProps {
  parallel?:boolean;
  games:Preview[];
  score:ReturnType<typeof standings>;
  config:ArenaConfig;
  status:ArenaStatus;
  dark:boolean;
  watching:boolean;
  progress:string;
  error:string;
  controls:ReactNode;
  warning:ReactNode;
  onClose:()=>void;
  onWatch:(number:number)=>void;
}

export function ArenaMonitor({parallel,games,score,config,status,dark,watching,progress,error,controls,warning,onClose,onWatch}:MonitorProps) {
  const [filter,setFilter] = useState<Filter>('all');
  const [page,setPage] = useState(()=>Math.floor(((games.length || 1)-1)/pageSize));
  const wrap = useRef<HTMLDivElement>(null);
  const bookmark = useRef({top:0,number:0});
  // Keep the filters mounted during a replay, but release the thumbnail grid.
  useLayoutEffect(()=>{
    if (watching) return;
    const {top,number} = bookmark.current;
    wrap.current?.closest('main')?.scrollTo({top});
    wrap.current?.querySelector<HTMLButtonElement>(`[data-game="${number}"]`)?.focus({preventScroll:true});
  },[watching]);
  if (watching) return null;

  const slots = arenaSlots(config,games);
  const filters:Record<Filter,string> = {all:'全部',current:status==='stopped'?'已停止':'当前局',
    finished:'已结束',waiting:status==='stopped'?'已取消':'待开始'};
  const matching = (key:Filter)=>key==='all' ? slots : slots.filter(slot=>slot.group===key);
  const filtered = matching(filter);
  const pages = Math.ceil(filtered.length/pageSize);
  const index = Math.min(page,Math.max(0,pages-1));
  function watch(number:number) {
    bookmark.current = {top:wrap.current?.closest('main')?.scrollTop ?? 0,number};
    onWatch(number);
  }
  function change(key:Filter,index=0) {
    setPage(index); setFilter(key);
    wrap.current?.closest('main')?.scrollTo({top:0});
  }
  return <div ref={wrap} className="ar-wrap ar-monitor">
    <header className="ar-row ar-header">
      <div className="ar-actions"><button onClick={onClose}><AppIcon name="back" color="currentColor" size={17}/>返回测试</button>
        <h1>对局监控室</h1></div>
      <div className="ar-actions ar-monitor-controls">{controls}</div>
    </header>
    {warning}
    {error && <p className="ar-error" role="alert">{error}</p>}
    <section className="ar-card ar-monitor-overview" aria-label="测试概况">
      <div><div className="ar-row"><strong>{stateLabels[status]}</strong><span>已完成 {score.completed} / {config.games} 局</span></div>
        <progress max={config.games} value={score.completed} aria-label="对局进度"/></div>
      <div className="ar-actions ar-monitor-results"><span>A 胜 <b>{score.A}</b></span><span>和棋 <b>{score.draws}</b></span><span>B 胜 <b>{score.B}</b></span></div>
      <div className="ar-monitor-activity"><strong>{progress || (games.length ? '点击棋盘查看逐手记录' : parallel?'等待分配计算资源':'按局号依次对弈')}</strong>
        <p>{engineLabels[config.judge.engine]} 评估 · 红分为正表示红方占优</p></div>
    </section>
    <div className="ar-row ar-monitor-tools">
      <div className="ar-tabs" role="group" aria-label="筛选对局">
        {(Object.keys(filters) as Filter[]).map(key=><button key={key} aria-pressed={filter===key}
          onClick={()=>change(key)}>{filters[key]} {matching(key).length}</button>)}
      </div>
      {pages>1 && <div className="ar-actions"><button disabled={!index} onClick={()=>change(filter,index-1)}>上一页</button>
        <span>{index+1} / {pages}</span><button disabled={index===pages-1} onClick={()=>change(filter,index+1)}>下一页</button></div>}
    </div>
    <section className="ar-monitor-grid" aria-label="对局棋盘总览">
      {filtered.slice(index*pageSize,(index+1)*pageSize).map(slot=><MonitorCard parallel={parallel} key={slot.number} slot={slot}
        config={config} status={status} dark={dark} onWatch={watch}/>)}
    </section>
    {!filtered.length && <div className="ar-card ar-empty"><strong>没有符合条件的对局</strong>
      <button onClick={()=>change('all')}>查看全部对局</button></div>}
  </div>;
}
