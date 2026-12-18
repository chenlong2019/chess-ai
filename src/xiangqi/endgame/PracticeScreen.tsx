import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useAppearance } from '../appearance';
import { tableResultText } from '../gameEngine';
import type { GameRecord, RecordMove } from '../recordFormat';
import { Board } from '../render/BoardSurface';
import { BoardWorkspace } from '../render/BoardWorkspace';
import { Sheet } from '../render/Sheet';
import { decodeSetup } from '../setup';
import type { PieceColor } from '../types';
import { useWindowLayout } from '../windowLayout';
import { endgames, localTablebase, pack, practiceSafety } from './builtin';
import { Action, ExerciseBoard, Header, Label, Loading, back, goalText, matchText, notation, originText, resultText, styles } from './components';
import { afterMove, moveCode, opposite, problemKey, readBoard, type Problem } from './library';
import { matchPrefix, movePoints, readStudy } from './lines';
import { savePractice, toggleFlag, useNotebook } from './storage';
import { usePracticeTables } from './usePracticeTables';
import { estimateText } from './teacher';
import teacherScores from './teacher-scores.json';
import { filterProblems, grade, type Answer, type Filter, type ProgressMap } from './training';

interface Props {confirmReplace:boolean; onPlay:(record:GameRecord, player:PieceColor)=>void}

export function PracticeScreen(props: Props) {
  const notebook = useNotebook();
  if (!notebook.ready) return <Loading error={notebook.error}/>;
  return <Queue {...props} progress={notebook.progress}/>;
}

function Queue({progress,...props}: Props & {progress:ProgressMap}) {
  const {p, filter, category, q} = useLocalSearchParams<{p?:string; filter?:Filter; category?:string; q?:string}>();
  // Keep the queue stable if solving a problem removes it from the current filter.
  const [initial] = useState(progress);
  const library = endgames();
  const list = useMemo(()=>filterProblems(library,initial,filter ?? 'all',String(category ?? ''),String(q ?? '')),[initial,filter,category,q,library]);
  const problem = p ? library.byKey.get(p) : list[0];
  if (!problem) return <View style={styles.center}><Label>没有找到这道题</Label><Action label="返回" onPress={back}/></View>;
  const index = list.indexOf(problem);
  const next = index>=0 && list.length>1 ? list[(index+1)%list.length] : undefined;
  return <Practice key={problem.id} problem={problem} {...props}
    next={next && (()=>router.setParams({p:problemKey(next)}))}/>;
}

type Mode = 'first' | 'feedback' | 'drill' | 'review';
function Practice({problem, next, onPlay, confirmReplace}: Props & {problem:Problem; next? :()=>void}) {
  const colors = useAppearance();
  const layout = useWindowLayout();
  const notebook = useNotebook();
  const {study, proof, id} = problem;
  const progress = notebook.progress[id];
  const notes = notebook.notes?.[study.number];
  const base = proof?.source?.line ?? -1;
  const [lineIndex,setLine] = useState(base);
  const [ply,setPly] = useState(0);
  const [mode,setMode] = useState<Mode>('first');
  const [answer,setAnswer] = useState<Answer>();
  const [alternative,setAlternative] = useState<string>();
  const [message,setMessage] = useState('');
  const [play,setPlay] = useState<false|'choose'|PieceColor>(false);
  const origin = endgames().byNumber.get(study.number)!;
  const line = useMemo(()=>readStudy(problem, origin, notes, lineIndex), [problem,origin,notes,lineIndex]);
  const displayed = alternative ? afterMove(line.setup(ply-1),alternative) : line.setup(ply);
  const turn = ply%2 ? opposite(study.turn) : study.turn;
  const lastCode = alternative ?? (ply ? moveCode(line.moves[ply-1]) : undefined);
  const lastMove = lastCode ? movePoints(lastCode) : undefined;
  const lastName = lastCode && notation(line.setup(ply-1),lastCode);
  const reading = mode==='review';
  const exercise = mode==='first' || (mode==='drill' && ply<line.drillEnd);
  const choices = reading ? line.choices(ply) : [];
  const following = reading && line.moves[ply] ? moveCode(line.moves[ply]) : undefined;
  const note = !alternative && line.note(ply);
  const solved = proof && Object.keys(proof.moves).filter(code=>proof.moves[code]===proof.outcome);
  const firstAnswer = mode==='feedback' && ply===1 ? answer : undefined;
  const checkFirst = problem.pieces===5 && firstAnswer?.verdict==='unknown';
  const tables = usePracticeTables(checkFirst ? study.setup : reading && ply<=line.drillEnd ? displayed : undefined,
    checkFirst ? study.turn : turn);
  const safety = tables.ready && firstAnswer && practiceSafety(problem,firstAnswer);
  const estimate = tables.ready && firstAnswer && estimateText(teacherScores,pack.sha256,firstAnswer,safety==='canHold');
  // Show an independent line only during review. Preserve the actual study
  // prefix so a repeated diagram isn't silently treated as a fresh start.
  const table = useMemo(()=>{
    if (!tables.ready || !reading || ply>line.drillEnd) return;
    const hit=localTablebase(readBoard(displayed),turn,line.history(ply),Array.from(line.bans(ply)?.keys() ?? []));
    if (hit?.outcome===undefined || hit.distance===undefined) return;
    return {move:notation(displayed,hit.code),text:tableResultText({outcome:hit.outcome,distance:hit.distance})};
  },[tables.ready,reading,ply,line,displayed,turn]);

  function show(position: number, branch: number, stage: Mode) {
    setAlternative(undefined); setMessage(''); setLine(branch); setPly(position); setMode(stage);
    if (stage==='first') setAnswer(undefined);
  }
  function attempt(code:string,elapsedMs:number) {
    const branch = line.follow(ply,code);
    if (!ply) {
      const feedback = grade(problem,code,elapsedMs);
      setAnswer(feedback);
      void savePractice(feedback);
    }
    if (branch===undefined) {
      setAlternative(code); setMode('feedback'); setPly(ply+1);
      return;
    }
    if (!ply) { show(1,branch,'feedback'); return; }
    // Use the selected branch's next move as the opponent's reply.
    const nextLine = branch === lineIndex ? line : readStudy(problem,origin,notes,branch);
    show(Math.min(nextLine.drillEnd,ply+2),branch,'drill');
  }
  function start(player: PieceColor) {
    if (confirmReplace && play==='choose') {setPlay(player); return;}
    setPlay(false);
    const prefix = line.moves.slice(0,alternative ? ply-1 : ply);
    if (alternative) {
      const [x,y,tx,ty] = Array.from(alternative,Number);
      prefix.push([opposite(turn),x,y,tx,ty] as RecordMove);
    }
    try {onPlay(matchPrefix(problem,prefix),player);}
    catch (e) {setMessage(e instanceof Error ? e.message : '无法开始对局');}
  }
  const header = <Header title={reading?'原谱演示':goalText(problem)} detail={originText(problem)}
    right={<Action plain label={progress?.favorite?'已收藏':'收藏'} onPress={()=>void toggleFlag(id,'favorite')}/>}/>;
  const footer = <View style={[styles.footer,{backgroundColor:colors.surface,borderColor:colors.separator}]}>
    {reading ? <>
      <Action flex label="上一步" disabled={!ply} onPress={()=>show(ply-1,lineIndex,'review')}/>
      <Action flex label="下一步" primary disabled={!following} onPress={()=>show(ply+1,lineIndex,'review')}/>
      <Action flex label="重练" onPress={()=>show(0,base,'first')}/>
    </> : <>
      <Action flex label="看原谱" onPress={()=>show(alternative ? ply-1 : ply, lineIndex, 'review')}/>
      <Action flex label="AI 实战" onPress={()=>setPlay('choose')}/>
      {next ? <Action flex primary label="下一题" onPress={next}/> : <Action flex primary label="返回题库" onPress={back}/>}
    </>}
  </View>;
  const panel = <ScrollView key={mode + ply} style={styles.flex} contentContainerStyle={styles.panel}>
    {mode==='first' && <>
      <Label style={styles.title}>{problem.title}</Label>
      <Label tone="secondaryText">{proof?.complete?'所有合法首着均已验证，可以有多个解。':
        proof || problem.successors?'部分首着已验证，其余仅供对照。':'请在棋盘上走出第一手。目标来自原谱，其他走法也可能成立。'}</Label>
      {proof?.source && <Label tone="secondaryText" style={styles.detail}>从图示局面重新起算，不继承原谱此前的重复与限着。</Label>}
    </>}
    {mode==='feedback' && ply===1 && answer && <>
      <Label accessibilityLiveRegion="polite" style={styles.title} tone={answer.verdict==='dropped' || safety==='betterMove'?'danger':'accent'}>{lastName} · {safety==='canHold'?'至少能守和':resultText(answer)}</Label>
      <Label>{matchText(answer)}{safety==='canHold'?'。残局表已证这步不会输，能否取胜还未确定。':
        safety==='betterMove'?'。另有走法至少能守和，起点的最佳结果未定。':
        answer.verdict==='unknown'?(answer.actual===undefined?'，暂不判对错。':'。起点的最佳结果未定，暂不判对错。'):''}</Label>
      {estimate && <Label tone="secondaryText">{estimate}</Label>}
      {!!solved?.length && <Label tone="secondaryText">{proof?.outcome===1?'保胜':'守和'}着法{proof?.complete?'':'（已验证部分）'}　{solved.map(c=>notation(study.setup,c)).join('、')}</Label>}
      {alternative && <Label tone="secondaryText">可从这一步转入 AI 实战，或回到原谱对照。</Label>}
    </>}
    {mode==='feedback' && ply>1 && <Label>第 {ply} 手 · {lastName} 未在本条线路中收录，可转入实战检验。</Label>}
    {mode==='drill' && <>
      <Label style={styles.title}>{exercise?`对方应着 · ${lastName}`:ply<line.moves.length?'已到本地棋规限制':'已走到这条谱线的末尾'}</Label>
      <Label tone="secondaryText">{exercise?`已走 ${ply} 手，请继续按谱行棋。`:ply<line.moves.length?
        '后续谱着涉及和棋或禁着，可点「看原谱」继续查看。':'若棋局尚未结束，可继续实战。'}</Label>
    </>}
    {reading && <>
      <Label style={styles.title}>{ply ? `第 ${ply} / ${line.moves.length} 手 · ${lastName}` : notes?.title ?? problem.title}</Label>
      {choices.length ? <View style={styles.wrap}>{choices.map(choice=><Action key={choice.lineIndex}
        label={`${choice.number} ${choice.name}`} onPress={()=>show(ply+1,choice.lineIndex,'review')}/>)}</View> :
        <Label tone="secondaryText">{following ? `下一手　${notation(displayed,following)}` : '本条谱线结束'}</Label>}
      {table && <Label tone="accent">精确残局表 · {turn==='red'?'红':'黑'}方{table.text}　建议 {table.move}</Label>}
      {!!note && <Label selectable>{note}</Label>}
    </>}
    {tables.failed ? <Action label="残局表加载失败，点击重试" onPress={tables.retry}/> :
      !tables.ready && <Label tone="secondaryText">正在查询精确残局表…</Label>}
    {!!message && <Label accessibilityRole="alert" tone="danger">{message}</Label>}
    {!!notebook.error && <Label accessibilityRole="alert" tone="danger">{notebook.error}</Label>}
    <View style={styles.wrap}>
      {mode==='feedback' && !alternative && line.drillEnd>2 &&
        <Action label="按谱续练" primary onPress={()=>show(2,lineIndex,'drill')}/>}
      {mode==='feedback' && alternative && ply>1 && <Action label="退回重试" onPress={()=>show(ply-1,lineIndex,'drill')}/>}
      {mode!=='first' && !reading && <Action label="重新练习" onPress={()=>show(0,base,'first')}/>}
      {reading && <><Action label="回到起点" disabled={!ply && lineIndex===base} onPress={()=>show(0,base,'review')}/>
        <Action label="从这里实战" onPress={()=>setPlay('choose')}/></>}
      <Action plain label={progress?.review?'移出复习':'加入复习'} onPress={()=>void toggleFlag(id,'review')}/>
    </View>
  </ScrollView>;
  return <>
    <BoardWorkspace layout={layout} header={header} footer={footer} fullBleed minPanelHeight={182} panel={()=>panel}>
      {width=>exercise ? <ExerciseBoard key={ply} width={width} setup={displayed} turn={turn} lastMove={lastMove} bans={line.bans(ply)}
        onMove={attempt} onError={setMessage}/> : <Board maxWidth={width} flipped={study.turn==='black'} darkAppearance={colors.darkBoard}
        state={{pieces:decodeSetup(displayed),turn,lastMove,selected:null,legalTargets:[]}}
        prediction={!choices.length && following ? {...movePoints(following),name:notation(displayed,following)} : null}
        variationArrows={choices} onSelectVariation={branch=>show(ply+1,branch,'review')}/>}
    </BoardWorkspace>
    <Sheet visible={!!play} onClose={()=>setPlay(false)}>
      <ScrollView contentContainerStyle={[styles.body,{paddingTop:20}]}>
        {play==='red' || play==='black' ? <>
          <Label style={styles.heading} accessibilityRole="header">开始新对局？</Label>
          <Label>当前棋局将被替换。想稍后复盘，可以先保存棋谱。</Label>
          <Action primary label="开始新局" onPress={()=>start(play)}/>
        </> : <>
          <Label style={styles.heading}>从当前局面开始实战</Label>
          <Label>{ply ? `已走 ${ply} 手，` : ''}轮到{turn==='red'?'红':'黑'}方。沿用对弈设置中的引擎与思考时间。</Label>
          <Action primary label={`我执${turn==='red'?'红':'黑'}先走`} onPress={()=>start(turn)}/>
          <Action label={`AI 执${turn==='red'?'红':'黑'}先走`} onPress={()=>start(opposite(turn))}/>
        </>}
        <Action plain label="取消" onPress={()=>setPlay(false)}/>
      </ScrollView>
    </Sheet>
  </>;
}
