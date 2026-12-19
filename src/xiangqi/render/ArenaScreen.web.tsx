/// <reference types="expo/types/global" />
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, type ReactNode, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AppIcon } from '../AppIcon';
import { ColorModeContext, useAppearance } from '../appearance';
import { arenaRoles, configError, roleNames, standings, type ArenaConfig, type ArenaGame, type Engine, type Role, type SearchSettings } from '../arena';
import { downloadBatch, downloadGame } from '../arenaFiles.web';
import { saveArenaGame } from '../arenaSave.web';
import { arenaReport, gameReport, type ArenaReport } from '../arenaReport';
import { engineLabels } from '../gameEngine';
import { reviewTrendMove } from '../trendMove';
import { redScoreLabel, type TrendReportData } from '../trendReport';
import { stateLabels, useArena } from '../useArena.web';
import { SchedulerPanel } from './SchedulerPanel.web';
import { ArenaMonitor } from './ArenaMonitor.web';
import { ArenaReportView, Grade } from './ArenaReportView.web';
import { ArenaList, Playback } from './ArenaWatch.web';
import { Board } from './BoardSurface';
import { MoveAnalysis } from './MoveAnalysis';
import { useWatchCandidates } from '../useWatchCandidates.web';
import { preview,request,type Caps } from '../arenaRemote.web';
import { useRemoteArena } from '../useRemoteArena.web';
import './arena.css';

const engines:Engine[] = ['cpp','pikafish','js'];
type WatchDisplay = {score:boolean;moveHint:boolean;candidates:boolean};
const defaultWatchDisplay:WatchDisplay = {score:true,moveHint:true,candidates:false};
function Amount({label,name,value,max,min=1,disabled,onChange}:{label:string;name?:string;value:number;max:number;
  min?:number;disabled?:boolean;onChange:(value:number)=>void}) {
  return <label className="ar-field">{label}<input type="number" inputMode="numeric" aria-label={name ?? label} required
    min={min} max={max} step={1} disabled={disabled} value={Number.isNaN(value) ? '' : value}
    onChange={e=>onChange(e.currentTarget.valueAsNumber)}/></label>;
}

function EngineFields({role,value,onChange,limits}:{role:Role;value:SearchSettings;limits?:Caps['maxThreads'];onChange:(value:SearchSettings)=>void}) {
  const name = roleNames[role];
  const limit = value.engine==='js' ? 1 : limits?.[value.engine] || (limits?.js!==undefined ? 1 : 32);
  return <div className="ar-engine">
    <div className="ar-row"><strong>{name}</strong><select aria-label={role==='judge' ? name : name+' 引擎'} value={value.engine}
      onChange={e=>onChange({...value,engine:e.target.value as Engine,threads:e.target.value==='js'||limits?.js!==undefined ? 1 : value.threads})}>
      {engines.map(engine=>limits && engine==='js' && limits.js===undefined ? null : <option key={engine} value={engine} disabled={!!limits&&!limits[engine]}>{engineLabels[engine]}</option>)}
    </select></div>
    <div className="ar-pair"><Amount label={limits?`线程数（最多 ${limit}）`:'线程数'} name={`${name} 线程数`} value={value.threads} max={limit} disabled={limit===1}
      onChange={threads=>onChange({...value,threads})}/>
    <Amount label="每步用时 (ms)" name={`${name} 每步用时`} value={value.timeMs} min={50} max={60000} onChange={timeMs=>onChange({...value,timeMs})}/></div>
  </div>;
}

function LiveBoard({game,config,ply,select,flipped,following,watch,display}:{game?:ArenaGame;config:ArenaConfig;ply:number;flipped:boolean;following:boolean;watch:boolean;display?:WatchDisplay;select:(ply?:number)=>void}) {
  const colors = useAppearance();
  const host = useRef<HTMLDivElement>(null);
  const [width,setWidth] = useState(0);
  useEffect(()=>{
    const observer = new ResizeObserver(([entry])=>setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(host.current!);
    return ()=>observer.disconnect();
  },[]);
  const review = game?.review;
  const position = review?.history[ply] ?? review;
  const count = review?.history.length ?? 0;
  const trend = game && review ? reviewTrendMove(review.history,game.points,ply) : undefined;
  const arrow = watch && display && !display.moveHint ? undefined : trend;
  const showScore = !watch || !display || display.score;
  const move = game?.searches[ply-1]?.move;
  function player(side:'red'|'black') {
    const red = side==='red', seat = game?.[side] ?? (red ? 'A' : 'B');
    const settings = config[seat];
    const i = (ply%2===1)===red ? ply-1 : ply-2;
    const search = game?.searches[i];
    return <div className="ar-row ar-player"><strong><span className={red?'ar-red':'ar-black'}>{red?'红':'黑'}</span>
      {seat} · {engineLabels[settings.engine]}</strong><span>{search ? search.forced ? '唯一应着' :
        `深度 ${search.depth} · ${search.workers ?? '—'} 线程 · ${search.elapsedMs ?? '—'} ms` : `${settings.threads || '—'} 线程 · ${settings.timeMs || '—'} ms`}</span></div>;
  }
  return <section className="ar-card ar-board" aria-label="对局棋盘">
    {player(flipped?'red':'black')}
    <div ref={host} className="ar-canvas">{width>0 && <Board flipped={flipped} darkAppearance={colors.darkBoard} maxWidth={width}
      state={position ? {pieces:position.pieces,turn:position.turn,lastMove:review?.history[ply-1]?.move,selected:null,legalTargets:[]} : undefined}
      trendMove={arrow}/>}</div>
    {player(flipped?'black':'red')}
    {watch && game && <div className="ar-row ar-inspect" role="group" aria-label="本手分析">
      {move ? <><span className="ar-actions"><strong className={ply%2?'ar-red-text':''}>{move.name}</strong>
        <Grade grade={trend?.grade ?? '未评级'}/></span><span>最佳 <b>{trend?.best.name ?? '—'}</b></span>
        {showScore && <span>红分 {redScoreLabel(game.points[ply-1]?.redScore ?? null)} → {redScoreLabel(game.points[ply]?.redScore ?? null)}</span>}</>
        : <><strong>开局</strong>{showScore && <span>红分 {redScoreLabel(game.points[0]?.redScore ?? null)}</span>}</>}
    </div>}
    <div className="ar-row ar-steps"><button disabled={!ply} onClick={()=>select(0)}>开局</button>
      <button aria-label="上一手" disabled={!ply} onClick={()=>select(ply-1)}>‹</button>
      <span>第 {ply} 手</span><button aria-label="下一手" disabled={ply===count} onClick={()=>select(ply+1)}>›</button>
      <button disabled={following || !count} onClick={()=>select()}>{game && !game.reason ? '跟随' : '最新'}</button></div>
  </section>;
}

function MoveList({report,ply,onSelect,showScore=true}:{report?:TrendReportData;ply:number;onSelect:(ply:number)=>void;showScore?:boolean}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const el = list.current;
    const row = el?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!el) return;
    if (!row) { el.scrollTop=0; return; }
    if (row.offsetTop < el.scrollTop || row.offsetTop+row.offsetHeight > el.scrollTop+el.clientHeight) {
      el.scrollTop = row.offsetTop+row.offsetHeight-el.clientHeight/2;
    }
  },[ply]);
  return <div className="ar-moves">
    <div className={`ar-move${showScore?'':' ar-move-no-score'}`}><span>手</span><span>实战</span><span>评级</span><span>本手最佳</span>{showScore && <span>红分</span>}</div>
    <div className="ar-move-list" ref={list}>
      {!report?.moves.length && <div className="ar-empty"><AppIcon name="chart" size={32} color="currentColor"/>
        <strong>等待落子</strong><span>每手完成后显示评级与最佳着法</span></div>}
      {report?.moves.map(m=><button className={`ar-move${showScore?'':' ar-move-no-score'}`} key={m.ply} aria-current={ply===m.ply?'step':undefined}
        aria-label={`第 ${m.ply} 手 ${m.played.name} ${m.grade}`} onClick={()=>onSelect(m.ply)} title={m.reason}>
        <span>{m.ply}</span><strong className={m.side==='red'?'ar-red-text':''}>{m.played.name}</strong>
        <Grade grade={m.grade}/><span>{m.best?.name ?? '—'}</span>{showScore && <span>{redScoreLabel(m.redScoreAfter)}</span>}
      </button>)}
    </div>
  </div>;
}

function WatchSettings({value,onChange}:{value:WatchDisplay;onChange:(next:WatchDisplay)=>void}) {
  return <div className="ar-watch-config" role="group" aria-label="观战显示设置">
    <strong>显示设置</strong>
    {([['score','显示评分'],['moveHint','显示着法指示'],['candidates','显示候选着法']] as const).map(([key,label])=>
      <label key={key}><input type="checkbox" checked={value[key]} onChange={e=>onChange({...value,[key]:e.target.checked})}/>{label}</label>)}
  </div>;
}

function useArenaTheme(){
  const colors=useAppearance();
  return {'--panel':colors.surface,'--text':colors.text,'--muted':colors.secondaryText,'--edge':colors.separator,
    '--accent':colors.accent,'--on-accent':colors.onAccent,'--tint':colors.tint,'--danger':colors.danger,
    '--bg':colors.bg,'--subtle':colors.dark?'#26262e':'#f7f8fc',colorScheme:colors.dark?'dark':'light'} as CSSProperties;
}

function goHome() {
  if (router.canGoBack()) router.back(); else router.replace('/');
}

export default function ArenaScreen() {
  const {client,theme,mode} = useLocalSearchParams<{client?:string;theme?:string;mode?:string}>();
  if (client==='app') return <ColorModeContext.Provider value={theme==='dark'?'dark':'light'}>
    <ArenaEntry embedded/>
  </ColorModeContext.Provider>;
  return <ArenaEntry key={mode==='local'?'local':'cloud'} embedded={false} startLocal={mode==='local'}/>;
}

function ArenaEntry({embedded,startLocal=false}:{embedded:boolean;startLocal?:boolean}) {
  const [remote,setRemote]=useState(!startLocal);
  const [caps,setCaps]=useState<Caps>();
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [checking,setChecking]=useState(true);
  const probe=useRef<AbortController | null>(null);
  const theme=useArenaTheme();
  const refresh=useCallback(async()=>{
    probe.current?.abort();
    const controller = probe.current = new AbortController();
    setChecking(true);
    try {
      const {data}=await request<Caps>('/capabilities',{signal:controller.signal});
      if (controller.signal.aborted) return;
      setCaps(data);
      setMessage(data?.enabled?'':'云端服务暂未开放');
    } catch {
      if (!controller.signal.aborted) setMessage('暂时无法连接云端');
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  },[]);
  const expired=useCallback(()=>{
    setCaps(old=>old&&{...old,authenticated:false,scope:undefined});
    router.replace('/login?next=/arena' as never);
  },[]);
  useEffect(()=>{
    const timer=window.setTimeout(refresh,0);
    return ()=>{window.clearTimeout(timer);probe.current?.abort();};
  },[refresh]);
  const needsLogin = remote && !checking && caps?.enabled && !caps.authenticated;
  useEffect(()=>{
    if (needsLogin) router.replace('/login?next=/arena' as never);
  },[needsLogin]);
  async function logout() {
    setBusy(true);setMessage('');
    try {
      await request('/session',{method:'DELETE'});
      try {
        sessionStorage.removeItem('xq-cloud-'+caps?.scope+'-pending');
        sessionStorage.removeItem('xq-cloud-'+caps?.scope);
      } catch { /* Private browsing may block storage. */ }
      setCaps(old=>old&&{...old,authenticated:false,scope:undefined});
      await refresh();
    } catch(err) {
      setMessage(err instanceof Error?err.message:'登录状态更新失败');
    } finally {setBusy(false);}
  }
  const setMode=(value:'local'|'cloud')=>{setRemote(value==='cloud');router.setParams({mode:value});};
  if (!remote) return <LocalPage open={()=>{setMode('cloud');void refresh();}} caps={caps} refresh={refresh} message={message}/>;
  const local=embedded ? undefined : ()=>setMode('local');
  if (caps?.authenticated&&caps.scope) return <CloudPage key={caps.scope} caps={caps} scope={caps.scope}
    refresh={refresh} expired={expired} local={local} logout={()=>void logout()} notice={message}/>;
  return <main className="ar-page" style={theme}><div className="ar-wrap">
    {!embedded && <header className="ar-row ar-header">
      <button aria-label="返回首页" onClick={goHome}><AppIcon name="back" color="currentColor" size={18}/>首页</button>
    </header>}
    <section className="ar-card ar-cloud-login">
      <div className="ar-cloud-icon"><AppIcon name="cpu" size={26} color="currentColor"/></div>
      <h1>AI 对弈测试</h1>
      <p>登录账号后，云端任务会在关闭页面后继续运行。可在其他设备观战、查看报告和导出棋谱。</p>
      {caps?.enabled ? <div className="ar-actions">
        <button className="ar-primary" onClick={()=>router.push('/login?next=/arena' as never)}>去登录</button>
        <button onClick={()=>router.push('/register?next=/arena' as never)}>注册账号</button>
      </div> : <button disabled={checking} onClick={()=>void refresh()}>
        {checking?'正在连接云端…':'重新连接'}</button>}
      {message&&<p className="ar-error" role="alert">{message}</p>}
      {local&&<div className="ar-local-option"><span>在浏览器中计算或查看本机记录</span><button disabled={busy} onClick={local}>进入本地测试</button></div>}
    </section>
  </div></main>;
}
function LocalPage({open,caps,refresh,message}:{open:()=>void;caps?:Caps;refresh:()=>Promise<void>;message:string}){
  const state=useArena();
  const mode=<div className="ar-actions ar-cloud"><strong>本地运行</strong><button disabled={!state.ready||state.status==='running'} onClick={()=>{if(!state.saveError||!state.batch||window.confirm('当前本地测试未能保存，切换会丢失结果。确定切换吗？'))open();}}>云端运行</button>
    <span>{state.status==='running'?'请先暂停本地测试再切换':'本地测试由浏览器调度，关闭后暂停'}</span>
    {!caps?.enabled && message && <span>{message}，可继续本地运行。</span>}</div>;
  return <ArenaPage state={state} mode={mode} check={refresh} notice={message}/>;
}
function CloudPage({caps,scope,refresh,expired,local,logout,notice}:{caps:Caps;scope:string;refresh:()=>Promise<void>;expired:()=>void;local?:()=>void;logout:()=>void;notice:string}){
  const state=useRemoteArena(caps,scope,refresh,expired);
  const c=state.cloud;
  const mode=<div className="ar-actions ar-cloud">
    <strong>云端运行</strong>
    <select aria-label="历史批次" value={c.id} disabled={c.writing||c.loading||c.restoring} onChange={e=>c.select(e.target.value)}>
      <option value="">{c.restoring?'正在读取任务…':'新建云端测试'}</option>
      {c.id&&!c.history.some(b=>b.id===c.id)&&<option value={c.id}>正在读取批次…</option>}
      {c.history.map(b=><option key={b.id} value={b.id}>{new Date(b.createdAt).toLocaleString()} · {stateLabels[b.status]} · {b.standings.completed}/{b.config.games} 局</option>)}
    </select>
    {c.more&&<button onClick={()=>void c.list(c.more!)}>更多批次</button>}
    <span className="ar-sync">{c.synced?`上次同步 ${c.synced} · `:''}关页后继续运行</span>
    {local && <button onClick={local} disabled={c.writing}>本地运行</button>}
    <button disabled={c.writing} onClick={logout}>退出登录</button>
    {notice&&<p className="ar-error" role="alert">{notice}</p>}
    {c.pending&&!c.writing&&<><button onClick={c.retry}>确认上次操作</button><button onClick={c.discard}>放弃核对</button></>}
  </div>;
  return <ArenaPage key={c.id} state={state} mode={mode} limits={caps.maxThreads} embedded={!local}/>;
}
function ArenaPage({state,mode,check,notice,limits,embedded}:{limits?:Caps['maxThreads'];embedded?:boolean;state:ReturnType<typeof useArena>|ReturnType<typeof useRemoteArena>;mode:ReactNode;check?:()=>Promise<void>;notice?:string}) {
  const colors = useAppearance();
  const {config,setConfig,ready,saveError,status,health,locked,error,refresh,interrupt,run}=state;
  const cloud='cloud' in state?state.cloud:undefined;
  const batch='batch' in state?state.batch:undefined;
  const [choice,choose]=useState<number>();
  const selected=cloud?cloud.selected:choice,setSelected=cloud?cloud.setSelected:choose;
  const localGames=useMemo(()=>batch?.games.map(preview)??[],[batch]);
  const games=cloud?.games??localGames;
  const hasBatch=!!(batch||cloud?.row);
  const [cursor,setCursor] = useState<number>();
  const [watch,setWatch] = useState(false);
  const [monitor,setMonitor] = useState(false);
  const [flipped,setFlipped] = useState(false);
  const [tab,setTab] = useState<'games'|'moves'>('games');
  const [playing,setPlaying] = useState(false);
  const [expanded,setExpanded] = useState(false);
  const [report,setReport] = useState<ArenaReport>();
  const [watchDisplay,setWatchDisplay] = useState<WatchDisplay>(defaultWatchDisplay);
  const [saving,setSaving] = useState(false);
  const [savedGames,setSavedGames] = useState<Set<string>>(()=>new Set());
  const [saveNotice,setSaveNotice] = useState<{id:string;text:string;error?:boolean}|null>(null);
  const [showWatchSettings,setShowWatchSettings] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLElement>(null);
  const last = cloud ? games.find(g=>!g.reason) ?? games.at(-1) : games.at(-1);
  const game = cloud?cloud.game:selected?batch?.games[selected-1]:batch?.games.at(-1);
  const ply = Math.min(cursor ?? Infinity,game?.searches.length ?? 0);
  const candidatesEnabled=watch && watchDisplay.candidates;
  const candidateAnalysis=useWatchCandidates(candidatesEnabled?game:undefined,ply,candidatesEnabled);
  const watchedPosition=game?.review.history[ply] ?? game?.review;
  const plan = cloud?.row?.config??batch?.config??config;
  const showMoves = tab==='moves' && (!monitor || watch);
  const line = useMemo(()=>showMoves && game ? gameReport(game,plan) : undefined,[game,plan,showMoves]);
  const score = cloud?.row?.standings??standings(batch?.games ?? []);
  const running = status==='running'||status==='queued';
  const problem = configError(config)||cloud?.problem;
  const search = last && !last.reason ? last.judging?'judge':last[last.turn] : undefined;
  const activeCount=games.filter(g=>!g.reason).length;
  const progress = status==='queued'?'等待云端资源':cloud && activeCount>1 ? `正在调度 ${activeCount} 局 · 已完成 ${score.completed} 局` : last && search ? `第 ${last.number} 局 · ${search==='judge' ? last.ply ? `评估第 ${last.ply} 手后局面` : '评估开局' : `${roleNames[search]} 计算第 ${last.ply+1} 手`}` : '';
  const theme=useArenaTheme();
  const currentPart=cloud?.parts[cloud.part];
  const hasMoves=cloud?currentPart?.some(g=>g.ply):batch?.games[0].searches.length;
  function generate(){
    if(cloud)void cloud.exportPart((frozen,suffix)=>setReport(arenaReport(frozen,[stateLabels[status],suffix].filter(Boolean).join(' · '),cloud.row?.error?.message,cloud.row?.standings,!!suffix)));
    else if(batch)setReport(arenaReport(batch,stateLabels[status],error||undefined));
  }
  function start() {
    if (batch?.games.some(g=>g.searches.length) && !window.confirm('开始新测试会替换当前结果。请先导出需要保留的棋谱和报告。继续吗？')) return;
    setCursor(undefined); setSelected(undefined); setReport(undefined); setTab('games');
    void run(config);
  }
  function jump(number:number,step?:number) {
    setReport(undefined); setSelected(number); setCursor(step); setPlaying(false); setTab('moves');
    if (watch) page.current?.scrollTo({top:0});
    else board.current?.scrollIntoView({block:'nearest'});
  }
  function watchGame(number:number) {
    cloud?.setOverview(false);jump(number); setWatch(true); setFlipped(false);
    page.current?.scrollTo({top:0});
  }
  function seek(step?:number) {
    if (game) setSelected(game.number);
    setPlaying(false); setCursor(step);
  }
  function leaveWatch() {
    cloud?.setOverview(monitor);setWatch(false); setFlipped(false); setPlaying(false); setTab('games');
    setSelected(undefined); setCursor(undefined);
  }
  function back() {
    if (saveError && batch && !window.confirm('当前测试未能保存，离开会丢失结果。确定离开吗？')) return;
    if (running&&!cloud) interrupt('paused');
    goHome();
  }
  async function saveCurrentGame() {
    if(!game || !game.searches.length || saving) return;
    const id=game.review.id;
    setSaving(true); setSaveNotice(null);
    try {
      const result=await saveArenaGame(game,plan);
      setSavedGames(current=>new Set(current).add(id));
      setSaveNotice({id,text:result==='exists'?'这局已经在我的棋谱中':result==='native'?'已保存到应用棋谱':'已保存到我的棋谱'});
    } catch(err) {
      setSaveNotice({id,text:err instanceof Error?err.message:'保存失败，请重试',error:true});
    } finally {
      setSaving(false);
    }
  }
  const controls = !locked ? <button className="ar-primary" disabled={!!problem || !ready || cloud?.disabled} onClick={start}>
    <AppIcon name="play" color="currentColor" size={18}/>{!ready?'恢复测试中…':hasBatch?'开始新测试':'开始测试'}</button> : <>
    <button className="ar-primary" disabled={cloud?.disabled} onClick={()=>running?interrupt('paused'):void run()}>{running?'暂停测试':status==='failed'?'重试当前步骤':'继续测试'}</button>
    <button disabled={cloud?.writing||!!cloud?.pending} onClick={()=>interrupt('stopped')}>停止测试</button></>;
  const warning = saveError && <p className="ar-error" role="alert">无法在浏览器保存本次测试，请在离开前导出。</p>;
  return <main ref={page} className={watch?'ar-page ar-watch':'ar-page'} style={theme}>
    {monitor && <ArenaMonitor parallel={!!cloud?.scheduler} games={games} score={score} config={plan} status={status} dark={colors.darkBoard} watching={watch}
      progress={running ? progress : ''} error={error} controls={hasBatch && !locked ? null : controls} warning={warning}
      onClose={()=>{cloud?.setOverview(false);setMonitor(false);page.current?.scrollTo({top:0});}} onWatch={watchGame}/>}
    {(!monitor || watch) && <div className="ar-wrap">
      <header className="ar-row ar-header">{watch ? <>
        <div className="ar-actions"><button onClick={leaveWatch}><AppIcon name="back" color="currentColor" size={17}/>{monitor?'返回监控室':'退出观战'}</button>
          <h1>观战 · 第 {game?.number??selected} 局</h1></div>
        <div className="ar-actions"><span>{game?.reason ?? (running ? cursor===undefined ? '实时跟随' : '回看中' : stateLabels[status])}</span>
          {game?.number!==last?.number && last && <button onClick={()=>watchGame(last.number)}>查看最新对局</button>}
          <button aria-expanded={showWatchSettings} onClick={()=>setShowWatchSettings(!showWatchSettings)}>
            <AppIcon name="sliders" color="currentColor" size={17}/>{showWatchSettings?'收起设置':'显示设置'}</button>
          <button onClick={()=>setFlipped(!flipped)}><AppIcon name="flip" color="currentColor" size={17}/>翻转棋盘</button></div>
      </> : <><div className="ar-actions">{!embedded&&<button aria-label="返回首页" onClick={back}><AppIcon name="back" color="currentColor"/></button>}
        <h1>AI 对弈测试</h1><button className="ar-monitor-entry" disabled={!ready || (!hasBatch && !!problem)} onClick={()=>{cloud?.setOverview(true);setMonitor(true);}}>
          <AppIcon name="grid" size={17} color="currentColor"/>监控室</button></div>
        <div className="ar-actions ar-services">{limits?.js!==undefined&&<span><i className={limits.js?'ar-on':'ar-off'}/>JS {limits.js?'在线':'未连接'}</span>}{(['cpp','pikafish'] as const).map(id=>{
          const service = health[id];
          return <span key={id} title={service?.error ?? service?.version}>
            <i className={service ? service.error?'ar-off':'ar-on':''}/>{engineLabels[id]} {service ? service.error?'未连接':'在线':'检测中'}</span>;
        })}<button disabled={running} title={notice} onClick={()=>{void refresh();void check?.();}}>重新检测</button></div></>}
      </header>
      {!watch&&mode}
      {!watch&&cloud?.scheduler&&(cloud.id||cloud.scheduler.operator||cloud.scheduler.domains.includes('compute'))&&
        <SchedulerPanel key={cloud.id} batchId={cloud.id} scope={cloud.scope} rights={cloud.scheduler} refreshCapabilities={cloud.refreshCapabilities} onWatch={watchGame}/>}
      {warning}
      <div className={cloud?.row&&!watch ? `ar-grid ar-task${locked?' ar-locked':''}` : 'ar-grid'}>
        {!watch && <section className="ar-card ar-settings">
          <div className="ar-row"><h2><AppIcon name="sliders" color="var(--accent)" size={19}/>测试设置</h2>
            {cloud && locked && <button className="ar-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
              {expanded?'收起设置':'查看设置'}</button>}
          </div>
          <fieldset className={expanded?'ar-expanded':''} disabled={locked || !ready}>
            {arenaRoles.map(role=><EngineFields key={role} role={role} limits={limits} value={config[role]} onChange={value=>setConfig({...config,[role]:value})}/>)}
            <div className="ar-pair"><Amount label="对局数量" max={100} value={config.games} onChange={games=>setConfig({...config,games})}/>
              <Amount label="每局手数上限" max={1000} value={config.maxPlies} onChange={maxPlies=>setConfig({...config,maxPlies})}/></div>
            <label className="ar-check"><input type="checkbox" checked={config.alternate} onChange={e=>setConfig({...config,alternate:e.target.checked})}/>逐局交换红黑方</label>
          </fieldset>
          <p>{config.alternate?'首局 A 执红':'A 固定执红'}，达到手数上限计和。{cloud?.scheduler?'每次搜索使用一个线程，云端最多同时执行四个任务。':cloud?'':'JS 仅支持单线程。'}</p>
          {problem && <p className="ar-error" role="alert">{problem}</p>}
          {error && <p className="ar-error" role="alert">{error}</p>}
          <div className="ar-actions ar-run">{controls}</div>
          {running && <p className="ar-running">{progress}</p>}
        </section>}
        <div ref={board} className="ar-board-host">
          <LiveBoard game={game} ply={ply} config={plan} select={seek} flipped={flipped} following={cursor===undefined} watch={watch} display={watchDisplay}/>
          {watch && game && <Playback game={game} ply={ply} playing={playing} setPlaying={setPlaying} setCursor={setCursor}
            onSave={()=>void saveCurrentGame()} saving={saving} saved={savedGames.has(game.review.id)}/>}
          {watch && game && saveNotice?.id===game.review.id && <p className={saveNotice.error?'ar-error':'ar-success'}
            role={saveNotice.error?'alert':'status'}>{saveNotice.text}</p>}
          {watch && showWatchSettings && <WatchSettings value={watchDisplay} onChange={setWatchDisplay}/>}
          {candidatesEnabled && game && <div className="ar-candidates">
            <MoveAnalysis moves={candidateAnalysis.moves} turn={watchedPosition?.turn ?? 'red'} computer={false}/>
            {candidateAnalysis.error && <p className="ar-error" role="alert">候选着法加载失败：{candidateAnalysis.error}</p>}
          </div>}
        </div>
        <aside className="ar-results">
          <section className="ar-card ar-score"><div className="ar-row"><h2>对局进度</h2><span className="ar-status">{stateLabels[status]}</span></div>
            <div className="ar-row"><span>已完成 {score.completed} / {plan.games || '—'} 局</span><span>评估 · {engineLabels[plan.judge.engine]}</span></div>
            <progress max={plan.games || 1} value={score.completed} aria-label="对局进度"/>
            <div className="ar-scores">{[['A 胜',score.A],['和棋',score.draws],['B 胜',score.B]].map(([label,n])=><div key={label}><strong>{n}</strong>{label}</div>)}</div>
          </section>
          <section className="ar-card ar-log">
            <div className="ar-tabs"><button aria-pressed={tab==='games'} onClick={()=>setTab('games')}>对局列表</button>
              <button aria-pressed={tab==='moves'} onClick={()=>setTab('moves')}>逐手记录</button></div>
            {tab==='games' && !cloud && !saveError && <p>本浏览器保留最近一批测试，刷新后可继续。</p>}
            {tab==='games' ? <ArenaList games={games} config={plan} status={status} selected={game?.number}
              onSelect={number=>jump(number)} onWatch={watchGame}/> : <>
            <div className="ar-row"><strong>对局记录</strong>
            <select aria-label="查看对局" value={selected ?? ''} disabled={!last} onChange={e=>{setPlaying(false);setSelected(Number(e.target.value)||undefined);setCursor(undefined);}}>
              <option value="">{last?`最新 · 第 ${last.number} 局`:'暂无对局'}</option>
              {games.map(g=><option key={g.number} value={g.number}>第 {g.number} 局 · 红 {g.red} / 黑 {g.black} · {g.reason ?? '未完局'}</option>)}
            </select></div>
            {game && <p>{game.reason ?? `已走 ${game.searches.length} 手`} · 红 {game.red} / 黑 {game.black}</p>}
            <MoveList report={line} ply={ply} showScore={!watch || watchDisplay.score} onSelect={step=>{seek(step);board.current?.scrollIntoView({block:'nearest'});}}/></>}
            {watch && error && <p className="ar-error" role="alert">{error}</p>}
            {game && <div className="ar-row ar-export-title"><span>第 {game.number} 局 · 导出棋谱</span>
              {!watch && <button className="ar-link" onClick={()=>watchGame(game.number)}>进入观战</button>}</div>}
            <div className="ar-actions ar-export">
              <button disabled={!game?.searches.length} onClick={()=>game && void downloadGame(game,'pgn')}>本局 PGN</button>
              <button disabled={!game?.searches.length} onClick={()=>game && void downloadGame(game,'json')}>本局 JSON</button>
              <button disabled={!hasMoves||cloud?.loading||!!cloud?.retryExport} onClick={()=>cloud?void cloud.exportPart(downloadBatch):batch&&downloadBatch(batch)}>{cloud&&cloud.parts.length>1?'本卷 ZIP':'全部 ZIP'}</button>
            </div>
            {cloud&&cloud.parts.length>1&&<label className="ar-field">导出范围<select aria-label="导出范围" disabled={cloud.loading||!!cloud.retryExport} value={cloud.part} onChange={e=>cloud.setPart(Number(e.target.value))}>
              {cloud.parts.map((part,i)=><option key={i} value={i}>第 {part[0].number}–{part.at(-1)!.number} 局</option>)}
            </select></label>}
            {cloud?.retryExport&&<div className="ar-actions">
              <button className="ar-primary" onClick={cloud.retryExport}>继续读取</button>
              <button onClick={cloud.discardExport}>取消导出</button>
            </div>}
            <button className="ar-generate" disabled={!hasBatch||(!hasMoves&&!error)||cloud?.loading||!!cloud?.retryExport} onClick={generate}>
              <AppIcon name="chart" color="currentColor" size={18}/>{cloud?.loading?'读取棋谱中…':'生成报告'}</button>
          </section>
        </aside>
      </div>
    </div>}
    {report && <ArenaReportView report={report} initialGame={Math.max(1,report.games.findIndex(g=>g.number===game?.number)+1)} onClose={()=>setReport(undefined)} onJump={jump}/>}
  </main>;
}
