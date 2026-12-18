import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, View } from 'react-native';
import { requestAnalysis, requestCpp, usesCpp } from '../analysisClient';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import { BoardWorkspace } from '../render/BoardWorkspace';
import { useWindowLayout } from '../windowLayout';
import { blindMove } from './benchmark';
import { endgames } from './builtin';
import { Action, ExerciseBoard, Header, Label, Loading, goalText, matchText, notation, originText, resultText, styles } from './components';
import { problemKey, type Problem } from './library';
import { saveTest, useNotebook } from './storage';
import { grade, poolFor, selectQuestions, summarize, type Answer, type Suite, type TestRun } from './training';

const players = {human:'自己', js:'JS', cpp:'C++'};
const suites = {verified:'精确题',book:'原谱题',win:'原谱求胜',draw:'原谱守和'};
type Config = Omit<TestRun,'answers'>;
type Active = {config:Config; list:Problem[]};

export function TestScreen() {
  const colors = useAppearance();
  const book = useNotebook();
  const [player,setPlayer] = useState<TestRun['player']>('human');
  const [count,setCount] = useState(10);
  const [suite,setSuite] = useState<Suite>('verified');
  const [budget,setBudget] = useState(200);
  const [active,setActive] = useState<Active>();
  const [report,setReport] = useState<TestRun>();
  const pool = book.ready ? poolFor(endgames(),suite) : [];
  const cancel = useCallback(()=>setActive(undefined),[]);
  const finish = useCallback((run:TestRun)=>{
    void saveTest(run); setReport(run); setActive(undefined);
  },[]);
  const start = (previous?:TestRun) => {
    const seed = previous?.seed ?? Math.floor(Math.random()*4294967296);
    const list = previous ? previous.answers.map(a=>endgames().byId.get(a.id)!) : selectQuestions(pool,count,seed);
    setActive({list,config:{player,suite:previous?.suite ?? suite,seed,budget:player==='human'?undefined:budget}});
  };
  if (!book.ready) return <Loading error={book.error}/>;
  if (active) return <Session {...active} onCancel={cancel} onFinish={finish}/>;
  if (report) return <Report run={report} close={()=>setReport(undefined)}/>;
  const {lastTest} = book;
  return <View style={[styles.screen,{backgroundColor:colors.bg}]}>
    <Header title="棋力测试" detail="每题只走第一手，交卷后统一查看结果"/>
    <ScrollView contentContainerStyle={styles.body}>
      <View style={[styles.card,{backgroundColor:colors.surface}]}>
        <Label style={styles.title}>测试对象</Label>
        <View style={styles.row}>{(['human','js','cpp'] as const).map(id=>id==='cpp' && !usesCpp ? null :
          <Action key={id} flex label={players[id]} selected={player===id} onPress={()=>setPlayer(id)}/>)}</View>
        {player!=='human' && <>
          <Label>每题思考时间</Label>
          <View style={styles.row}>{[200,1000,5000].map(ms=><Action key={ms} flex label={`${ms/1000} 秒`}
            selected={budget===ms} onPress={()=>setBudget(ms)}/>)}</View>
          <Label tone="secondaryText" style={styles.detail}>单线程独立搜索，关闭谱着、云库和残局图。{player==='cpp'?'使用当前设备的 C++ 引擎或已配置的对弈服务。':'JS 在本机运行。'}</Label>
        </>}
      </View>
      <View style={[styles.card,{backgroundColor:colors.surface}]}>
        <Label style={styles.title}>题组</Label>
        <View style={styles.row}>{(['verified','book'] as const).map(id=><Action key={id} flex label={suites[id]}
          selected={id===suite} onPress={()=>setSuite(id)}/>)}</View>
        <Label tone="secondaryText">{suite==='verified' ? `共 ${pool.length} 题，已核验全部合法首着。能保胜或守和的不同走法均可得分。` :
          `共 ${pool.length} 题。未验证的走法只统计与原谱是否吻合，不计入胜和成绩。`}</Label>
        <Label style={styles.title}>题数</Label>
        <View style={styles.row}>{[5,10,20].map(n=><Action key={n} flex label={`${n} 题`} selected={count===n} onPress={()=>setCount(n)}/>)}</View>
      </View>
      <Action primary label="开始测试" disabled={!pool.length} onPress={()=>start()}/>
      {lastTest && <View style={[styles.card,{backgroundColor:colors.surface}]}>
        <Label style={styles.title}>上次测试</Label>
        <Label tone="secondaryText">{players[lastTest.player]} · {suites[lastTest.suite]} · {lastTest.answers.length} 题{lastTest.budget?` · ${lastTest.budget} 毫秒/题`:''}</Label>
        <View style={styles.row}>
          <Action flex label="查看报告" onPress={()=>setReport(lastTest)}/>
          {lastTest.answers.every(a=>endgames().byId.has(a.id)) && <Action flex label="同题重测" onPress={()=>start(lastTest)}/>}
        </View>
        <Label tone="secondaryText" style={styles.detail}>同题重测沿用上次的题目和顺序，使用本次选择的测试对象与用时。</Label>
      </View>}
      {!!book.error && <Label tone="danger" accessibilityRole="alert">{book.error}</Label>}
    </ScrollView>
  </View>;
}

function Session({list,config,onCancel,onFinish}: Active & {onCancel:()=>void; onFinish:(run:TestRun)=>void}) {
  const [answers,setAnswers] = useState<Answer[]>([]);
  const [attempt,retry] = useState(0);
  const item = list[answers.length];
  const submit = useCallback((answer:Answer) => {
    const next = [...answers,answer];
    if (next.length === list.length) onFinish({...config,answers:next});
    else setAnswers(next);
  },[answers,config,list,onFinish]);
  const title = `第 ${answers.length+1} / ${list.length} 题`;
  return config.player==='human' ? <HumanQuestion key={item.id} {...{item,title,submit,onCancel}}/> :
    <EngineQuestion key={item.id+attempt} {...{item,title,submit,onCancel}} retry={()=>retry(v=>v+1)} engine={config.player} budget={config.budget!}/>;
}

interface QuestionProps {item:Problem; title:string; submit:(answer:Answer)=>void; onCancel:()=>void}
function HumanQuestion({item,title,submit,onCancel}: QuestionProps) {
  const layout = useWindowLayout();
  const colors = useAppearance();
  const [error,setError] = useState('');
  const respond = (code:string|null,elapsedMs=0)=>submit(grade(item,code,elapsedMs));
  return <BoardWorkspace layout={layout} minPanelHeight={100} fullBleed
    header={<Header title={title} detail={goalText(item)} onBack={onCancel}/>}
    footer={<View style={[styles.footer,{backgroundColor:colors.surface,borderColor:colors.separator}]}>
      <Action flex label="结束测试" onPress={onCancel}/><Action flex label="跳过本题" onPress={()=>respond(null)}/>
    </View>}
    panel={()=><View style={styles.panel}>
      <Label accessibilityLiveRegion="polite">{error || '走出第一手后自动进入下一题。'}</Label>
      <Label tone="secondaryText" style={styles.detail}>跳过将单独计数，提前结束不保存本轮。</Label>
    </View>}>
    {width=><ExerciseBoard width={width} setup={item.study.setup} turn={item.study.turn} onMove={respond} onError={setError}/>}
  </BoardWorkspace>;
}

function EngineQuestion({item,title,submit,onCancel,engine,budget,retry}: QuestionProps & {engine:'cpp'|'js'; budget:number; retry:()=>void}) {
  const colors = useAppearance();
  const [error,setError] = useState('');
  useFocusEffect(useCallback(()=>{
    let controller:AbortController | undefined;
    function run() {
      controller?.abort();
      controller = new AbortController();
      const {signal} = controller;
      setError('');
      void blindMove(engine,item.study.setup,item.study.turn,budget,signal,usesCpp ? requestCpp : null,
        (input,cancel)=>requestAnalysis('move',input,undefined,cancel)).then(({code,elapsedMs,depth,nodes})=>{
          if (!signal.aborted) submit({...grade(item,code,elapsedMs), depth,nodes});
        }).catch(e=>{if (!signal.aborted) setError(e instanceof Error ? e.message : '引擎测试失败');});
    }
    const timer = setTimeout(run, 50);
    const listener = AppState.addEventListener('change',state=>{
      clearTimeout(timer);
      if (state==='active') run(); else controller?.abort();
    });
    return ()=>{clearTimeout(timer); controller?.abort(); listener.remove();};
  },[budget,engine,item,submit]));
  return <View style={[styles.screen,{backgroundColor:colors.bg}]}>
    <Header title="引擎测试" onBack={onCancel}/>
    <View style={styles.center}>
      {!error && <ActivityIndicator size="large" color={colors.accent}/>}
      <Label style={styles.heading} accessibilityLiveRegion="polite">{title}</Label>
      <Label>{players[engine]} · 每题 {budget} 毫秒 · 无库搜索</Label>
      {error ? <><Label tone="danger" accessibilityRole="alert">{error}</Label>
        <Action label="重试本题" primary onPress={retry}/></> : null}
      <Action label="停止测试" onPress={onCancel}/>
    </View>
  </View>;
}

function Report({run,close}: {run:TestRun;close:()=>void}) {
  const colors = useAppearance();
  const book = useNotebook();
  const comparison = book.lastTest === run ? book.comparison : undefined;
  const summary = summarize(run.answers);
  const ratio = (n:number,d:number)=>d ? `${n} / ${d}` : '—';
  const describe = (player:TestRun['player'],budget?:number)=>players[player]+(budget?` ${budget} 毫秒`:'');
  return <View style={[styles.screen,{backgroundColor:colors.bg}]}>
    <Header title="测试报告" detail={`${players[run.player]} · ${suites[run.suite]} · ${summary.total} 题`} onBack={close}
      right={<Action plain label="完成" onPress={close}/>}/>
    <ScrollView contentContainerStyle={styles.body}>
      <View style={[styles.card,{backgroundColor:colors.surface}]}>
        <Label style={styles.heading} tone="accent">胜和保持　{ratio(summary.kept,summary.known)}</Label>
        <Label>保胜 {ratio(summary.retainedWins,summary.wins)}　守和 {ratio(summary.retainedDraws,summary.draws)}</Label>
        <Label>原谱吻合 {ratio(summary.matched,summary.played)}（含变着）</Label>
        <Label>未验证 {summary.unknown} 题　跳过 {summary.skipped} 题</Label>
        <Label tone="secondaryText" style={styles.detail}>平均用时 {summary.averageMs===null?'—':`${summary.averageMs} 毫秒`}
          {run.budget?` · 预算 ${run.budget} 毫秒`:''}</Label>
        <Label tone="secondaryText" style={styles.detail}>题组编号 {run.seed}</Label>
        <Label tone="secondaryText" style={styles.detail}>胜和保持仅统计已验证的首着。此测试衡量选着，无法直接换算成等级分。</Label>
      </View>
      {comparison && <View style={[styles.card,{backgroundColor:colors.surface}]}>
        <Label style={styles.title}>同题对比</Label>
        <Label tone="secondaryText" style={styles.detail}>{describe(comparison.player,comparison.budget)} → {describe(run.player,run.budget)}</Label>
        {comparison.known>0 && <Label>胜和保持　{ratio(comparison.priorKept,comparison.known)} → {ratio(comparison.kept,comparison.known)}</Label>}
        {comparison.played>0 && <Label>原谱吻合　{ratio(comparison.priorMatched,comparison.played)} → {ratio(comparison.matched,comparison.played)}</Label>}
        <Label tone="secondaryText" style={styles.detail}>两次都作答 {comparison.played} 题，其中 {comparison.known} 题可对比胜和。</Label>
      </View>}
      {!!book.error && <Label tone="danger" accessibilityRole="alert">{book.error}</Label>}
      <Label style={styles.title}>逐题回看</Label>
      {run.answers.map((a,i)=>{
        const item = endgames().byId.get(a.id);
        if (!item) return null;
        return <Pressable key={a.id} accessibilityRole="button" onPress={()=>router.push({pathname:'/endgames/practice',
          params:{p:problemKey(item),filter:run.suite==='verified'?'verified':'all'}})}
          style={({pressed})=>[styles.card,styles.row,{backgroundColor:pressed?colors.secondarySurface:colors.surface}]}>
          <View style={styles.flex}>
            <Label tone={a.verdict==='dropped'?'danger':'text'}>{i+1}. {a.code?notation(item.study.setup,a.code)+' · ':''}{resultText(a)}</Label>
            <Label tone="secondaryText" style={styles.detail}>{originText(item)} · {matchText(a)}</Label>
            {(a.verdict==='dropped' || !a.code) && item.proof && <Label tone="accent" style={styles.detail}>
              {item.proof.outcome===1?'保胜示例':'守和示例'}　{notation(item.study.setup,item.proof.best)}</Label>}
            {a.code && <Label style={styles.detail} tone="secondaryText">{a.elapsedMs} 毫秒{a.depth!==undefined?` · 深度 ${a.depth}`:''}
              {a.nodes!==undefined?` · ${a.nodes} 节点`:''}</Label>}
          </View>
          <AppIcon name="chevron" color={colors.secondaryText}/>
        </Pressable>;
      })}
    </ScrollView>
  </View>;
}
