import { StatusBar } from 'expo-status-bar';
import { copyText } from './src/xiangqi/clipboard';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Redirect, router, Stack, useFocusEffect, usePathname, useLocalSearchParams } from 'expo-router';
import { FlatList, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text as NativeText, TextInput, type TextProps, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { usesCpp } from './src/xiangqi/analysisClient';
import { advanceStudyReview, readGameRecord, restoreGameRecord, reviewCheckNotice, useGame, type Settings } from './src/xiangqi/useGame';
import { deleteFolder, listFolders, listRecords, loadRecord, saveRecord, deleteRecord, insertRecordIfAbsent } from './src/xiangqi/recordLibrary';
import type { RecordFolder, RecordSummary, SavedRecord } from './src/xiangqi/recordLibrary.types';
import { moveToString } from './src/xiangqi/engine/chess-ai';
import type { GridPoint, PieceColor } from './src/xiangqi/types';
import { encode } from './src/xiangqi/setup';
import { SetupEditor } from './src/xiangqi/SetupEditor';
import { CheckNotice } from './src/xiangqi/render/CheckNotice';
import { Board } from './src/xiangqi/render/BoardSurface';
import { getPieceImage } from './src/xiangqi/render/PieceLayer';
import { MoveAnalysis, formatScore } from './src/xiangqi/render/MoveAnalysis';
import { COLORS } from './src/xiangqi/theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { pickLibraryFile, readRecordFile, writeRecordFile } from './src/xiangqi/recordFile';
import type { RecordFileInput } from './src/xiangqi/recordFileInput';
import { RecordFolderDialog, type LibraryImportResult } from './src/xiangqi/RecordFolderDialog';
import { applyStudyMove, deleteRecordVariation, exportPgn, getReviewPosition, maxRecordChars, mergeStudySnapshot, parseRecordText, recordLine, updatedAnnotations, withRecordAnnotation, type GameRecord, type RecordVariation } from './src/xiangqi/recordFormat';
import { studyBoardInput } from './src/xiangqi/studyInput';
import { variationForks, variationNeighbors, type VariationFork } from './src/xiangqi/recordNavigation';
import { ReplayNavigation, useReplayPlayback } from './src/xiangqi/ReplayNavigation';
import { useReviewAnalysis, type ReviewPage } from './src/xiangqi/useReviewAnalysis';
import type { ReviewAnalysisMode } from './src/xiangqi/reviewAnalysis';
import { SelfAnalysisPanel, TrendPanel } from './src/xiangqi/render/ReviewAnalysisPanels';
import { useGameAudio, type MoveSound } from './src/xiangqi/useGameAudio';
import { downloadSelfplayRecord, selfplayRecordId } from './src/xiangqi/selfplayRecords';
import { resultLabel } from './src/xiangqi/selfplayLibrary';
import { SelfplayArchive } from './src/xiangqi/SelfplayArchive';
import { useKeepAwake } from 'expo-keep-awake';

import { darkAppearance, lightAppearance, useAppearance, type AppAppearance } from './src/xiangqi/appearance';
import { AppIcon } from './src/xiangqi/AppIcon';

const TextColorContext=createContext(lightAppearance.text);
function Text({style,...props}:TextProps) {
  const color=useContext(TextColorContext);
  return <NativeText {...props} style={[{color,fontSize:16},style]}/>;
}

function Button({ label, onPress, disabled = false }: {
  label: string; onPress: () => void; disabled?: boolean;
}) {
  const styles=useStyles();
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }}
    onPress={onPress} style={({pressed})=>[styles.button, pressed && styles.pressed, disabled && styles.disabled]}>
    <Text style={styles.buttonText}>{label}</Text>
  </Pressable>;
}

function Choice({ label, options, value, change }: {
  label: string; options: [string, string]; value: boolean; change: (value: boolean) => void;
}) {
  const styles=useStyles();
  return <View style={styles.row}>
    <Text style={styles.label}>{label}</Text>
    {options.map((option, i) => {
      const active = value === (i === 0);
      return <Pressable key={option} accessibilityRole="radio" accessibilityLabel={label + ' ' + option}
        aria-checked={active} accessibilityState={{ checked: active }} onPress={() => change(i === 0)}
        style={[styles.option, active && styles.active]}>
        <Text style={active && styles.activeText}>{option}</Text>
      </Pressable>;
    })}
  </View>;
}

function sampleSummary(samples: ReturnType<typeof useGame>['samples']) {
  const elapsed = samples.map(s => s.totalMs).sort((a, b) => a - b);
  const percentile = (p: number) => elapsed[Math.ceil(elapsed.length * p) - 1];
  return `达 6 层 ${samples.filter(s => s.depth >= 6).length}/${samples.filter(s => !s.timing?.graph).length} · 超 5 秒 ${elapsed.filter(ms => ms > 5000).length} 次 · P50 ${percentile(0.5)} ms · P95 ${percentile(0.95)} ms · 最慢 ${elapsed.at(-1)} ms`;
}

type Session = { reviewFromStart: () => void; game: ReturnType<typeof useGame>; hold:boolean; setHold:(v:boolean)=>void;
  dialog:'new'|'settings'|null; setDialog:(v:'new'|'settings'|null)=>void;
  editing:boolean; setEditing:(v:boolean)=>void };
const SessionContext=createContext<Session|null>(null);
function useSession() {
  const value=useContext(SessionContext);
  if(!value) throw Error('Missing game session');
  return value;
}
export function GameLayout() {
  const styles=useStyles();
  const palette=useAppearance();
  const path=usePathname();
  const [dialog,setDialog]=useState<Session['dialog']>(null);
  const [hold,setHold]=useState(false);
  const [editing,setEditing]=useState(false);
  const game=useGame(!!dialog || hold || editing || path!=='/game');
  const {cursor,setCursor}=game;
  const replayStart = useRef(false);
  function reviewFromStart() {
    replayStart.current = true;
    router.push('/replay');
  }
  useEffect(()=>{
    if(!game.ready) return;
    if(path==='/replay' && cursor===null) {
      setCursor(replayStart.current ? 0 : game.length);
      replayStart.current = false;
    }
    if(path==='/game' && cursor!==null) setCursor(null);
  },[path,cursor,game.length,game.ready,setCursor]);
  const archived = useRef('');
  const [archiveError,setArchiveError] = useState('');
  useEffect(()=>{
    if(!game.ready || !game.finished || cursor!==null || game.archived || archived.current===game.id || (path!=='/game' && path!=='/')) return;
    let active=true;
    saveGameSnapshot(game).then(()=>{
      if(active){archived.current=game.id;game.markArchived(game.id);setArchiveError('');}
    }).catch(()=>{if(active)setArchiveError('历史棋谱保存失败，可手动保存');});
    return ()=>{active=false;};
  },[game.ready,game.finished,game.archived,game.id,game.body,cursor,path]); // eslint-disable-line react-hooks/exhaustive-deps
  return <SessionContext.Provider value={{reviewFromStart,game,hold,setHold,dialog,setDialog,editing,setEditing}}>
    <TextColorContext.Provider value={palette.text}><SafeAreaView style={styles.root}><StatusBar style={palette.dark ? "light" : "dark"}/>{!!(game.storageError || archiveError) && <Text>{game.storageError || archiveError}</Text>}{game.ready ? <Stack
      screenOptions={{headerShown:false, fullScreenGestureEnabled:Platform.OS==='ios', animation:'slide_from_right'}}>
      <Stack.Screen name="index" options={{gestureEnabled:false, animation:'none'}}/>
      <Stack.Screen name="records" options={{gestureEnabled:false, animation:'none'}}/>
      <Stack.Screen name="profile" options={{gestureEnabled:false, animation:'none'}}/>
    </Stack> : <Text>正在恢复对局…</Text>}</SafeAreaView></TextColorContext.Provider>
  </SessionContext.Provider>;
}
function FlipBoardButton() {
  const {game}=useSession();
  const styles=useStyles();
  const palette=useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel="翻转棋盘"
    accessibilityValue={{text:game.settings.flipped?'黑方在下':'红方在下'}}
    style={({pressed})=>[styles.iconButton,pressed && styles.pressed]} onPress={game.flipBoard}>
    <AppIcon name="flip" color={palette.accent}/>
  </Pressable>;
}
function useBoardLayout(replay:boolean,hasForks=false,analysis=false) {
  const {width,height,fontScale}=useWindowDimensions();
  const insets=useSafeAreaInsets();
  const wide=width>height && width>=(replay?540:768);
  const availableHeight=height-(replay?insets.top+insets.bottom:0);
  // Reserve space for playback controls and a readable note on short phones.
  const reserved=wide?120:replay?(analysis?340:314)+(hasForks?50:0)+48*Math.max(0,fontScale-1):210;
  const availableWidth=wide ? width-(analysis?348:330) : width-32;
  return {wide,boardWidth:Math.min(560,availableWidth,Math.max(replay?150:180,(availableHeight-reserved)*0.89))};
}
function BoardScreen({children,bar}:{children:ReactNode;bar:ReactNode}) {
  useKeepAwake();
  const styles=useStyles();
  const palette=useAppearance();
  const {game,hold}=useSession();
  const {wide,boardWidth}=useBoardLayout(false);
  const notice=game.finished && game.checkNotice!=='绝杀' ? null : game.checkNotice;
  return <View style={styles.screen}>
    <View style={styles.header}><Pressable accessibilityRole="button" accessibilityLabel="首页" style={styles.iconButton} onPress={()=>router.replace('/')}><AppIcon name="back" color={palette.accent}/></Pressable>
      <Text style={styles.heading}>{game.settings.red===game.settings.black ? (game.settings.red==='human'?'双人对弈':'AI 自弈') : '人机对弈'}</Text>
      <Text numberOfLines={1} style={styles.status}>{hold?'已暂停':game.engineError?'引擎连接异常':game.status}</Text>
      <FlipBoardButton/></View>
    <View style={[styles.body,wide && styles.columns]}>
      <View style={styles.boardShadow}><Board darkAppearance={palette.darkBoard} flipped={game.settings.flipped} showTargets={game.settings.showTargets!==false} prediction={game.prediction} state={game.state} maxWidth={boardWidth} onPressPoint={game.press}/>
        {notice && <CheckNotice label={notice} key={game.id+notice+game.turn+(game.cursor??game.length)}/>}</View>
      <ScrollView style={[styles.details,wide && styles.sidebar]} contentContainerStyle={styles.detailsContent}>{children}</ScrollView>
    </View>
    <View style={styles.bar}>{bar}</View>
  </View>;
}
const levels = ['入门','初级','中级','高级','大师'];
const budgets = [750,5000,10000,20000,60000];
function BoardAction({label,icon,onPress,disabled=false}:{label:string;icon:ComponentProps<typeof AppIcon>['name'];onPress:()=>void;disabled?:boolean}) {
  const styles=useStyles();
  const palette=useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled}
    style={({pressed})=>[styles.navItem,disabled && styles.disabled,pressed && styles.pressed]} onPress={onPress}>
    <AppIcon name={icon} color={palette.text} size={21}/><Text style={styles.tabLabel}>{label}</Text>
  </Pressable>;
}
function durationText(ms:number) {
  const seconds=Math.max(0,Math.floor(ms/1000));
  return seconds>=60 ? Math.floor(seconds/60)+' 分 '+seconds%60+' 秒' : seconds+' 秒';
}
function TimeSetting({value,change}:{value:number;change:(ms:number)=>void}) {
  const styles=useStyles();
  const [text,setText]=useState(()=>String(value/1000));
  useEffect(()=>setText(String(value/1000)),[value]);
  function update(raw:string) {
    if(!/^\d{0,2}(?:\.\d{0,2})?$/.test(raw)) return;
    setText(raw);
    const seconds=Number(raw);
    if(seconds>0) change(Math.round(Math.min(60,Math.max(0.05,seconds))*1000));
  }
  return <View style={styles.settingBlock}>
    <Text style={styles.label}>AI 每步用时</Text>
    <View style={styles.options}>
      {[5000,60000].map(preset => {
        const active=value===preset;
        return <Pressable key={preset} accessibilityRole="radio" accessibilityLabel={preset===5000?'AI 每步用时 5 秒':'AI 每步用时 1 分钟'}
          aria-checked={active} accessibilityState={{checked:active}} onPress={()=>change(preset)}
          style={[styles.option,active&&styles.active]}>
          <Text style={active&&styles.activeText}>{preset/1000} 秒</Text>
        </Pressable>;
      })}
    </View>
    <View style={styles.timeField}>
      <TextInput accessibilityLabel="自定义 AI 每步秒数" value={text} onChangeText={update}
        onBlur={()=>setText(String(value/1000))} keyboardType="decimal-pad" inputMode="decimal"
        style={styles.timeInput}/>
      <Text style={styles.secondaryLabel}>秒（0.05–60）</Text>
    </View>
  </View>;
}
function makeRecord(game: ReturnType<typeof useGame>): SavedRecord {
  const player = game.settings.red==='human' && game.settings.black==='ai' ? '红' :
    game.settings.black==='human' && game.settings.red==='ai' ? '黑' : '';
  const body=game.exportRecord();
  const outcome=parseRecordText(body).result;
  const complete=!!outcome && outcome!=='*';
  const winner=outcome==='1-0'?'红':'黑';
  const result = !complete ? '进行中' : outcome==='1/2-1/2' ? '和棋' : !player ? '已结束' : player===winner ? '胜利' : '失败';
  const ending=game.finished && (game.cursor??game.length)===game.length ? game.status : outcome==='1/2-1/2'?'和棋':winner+'方胜';
  const title = [result,complete ? ending : '对局棋谱',player && '执'+player,
    game.settings.level===undefined?'':levels[game.settings.level],game.started?durationText(((complete && game.updated) || Date.now())-game.started):''].filter(Boolean).join(' · ');
  return {id:game.id,saved:Date.now(),result,player,level:game.settings.level,started:game.started,title,plies:game.length,body};
}

function studyRecordId(gameId:string,content:string) {
  let hash=2166136261;
  for(let i=0;i<content.length;i++) hash=Math.imul(hash^content.charCodeAt(i),16777619);
  return 'study-'+gameId+'-'+content.length+'-'+(hash>>>0).toString(36);
}

const pendingSnapshotSaves = new Map<string, Promise<void>>();

async function saveGameSnapshot(game:ReturnType<typeof useGame>) {
  const snapshot=makeRecord(game);
  // Automatic and manual saves of the same position can start before either insert finishes.
  const key=JSON.stringify({...snapshot,saved:undefined});
  const pending=pendingSnapshotSaves.get(key);
  if(pending) return pending;
  const writing=writeGameSnapshot(snapshot).finally(()=>pendingSnapshotSaves.delete(key));
  pendingSnapshotSaves.set(key,writing);
  return writing;
}

async function writeGameSnapshot(snapshot:SavedRecord) {
  const existing=await loadRecord(snapshot.id);
  if(!existing) return saveRecord(snapshot,null);
  const body=mergeStudySnapshot(existing.body,snapshot.body);
  if(body===null) {
    // Store the old analysis first. A failed or retried live save keeps it available.
    await insertRecordIfAbsent({...existing,id:studyRecordId(snapshot.id,existing.body),title:'推演 · '+existing.title});
  }
  return saveRecord({...snapshot,body:body??snapshot.body},existing.body);
}
function Navigation() {
  const styles=useStyles();
  const path=usePathname();
  const palette=useAppearance();
  const tabs=[['/','首页','home'],['/records','棋谱','book'],['/profile','我的','person']] as const;
  return <View style={styles.bar}>{tabs.map(([url,label,icon])=>{
    const selected=path===url;
    return <Pressable key={url} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{selected}}
      style={({pressed})=>[styles.navItem,pressed && styles.pressed]} onPress={()=>{if(!selected)router.dismissTo(url);}}>
      <AppIcon name={icon} size={22} color={selected?palette.accent:palette.secondaryText}/>
      <Text style={[styles.tabLabel,selected && styles.selectedTab]}>{label}</Text>
    </Pressable>;
  })}</View>;
}
function Primary({label,onPress}:{label:string;onPress:()=>void}) {
  const styles=useStyles();
  return <Pressable accessibilityRole="button" onPress={onPress} style={styles.saveAction}><Text style={styles.confirmText}>{label}</Text></Pressable>;
}
function Page({title,children,nav=false}:{title:string;children:ReactNode;nav?:boolean}) {
  const styles=useStyles();
  const palette=useAppearance();
  return <View style={styles.screen}>
    <ScrollView contentContainerStyle={styles.pageContent}>
      {!nav && <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.backLink}
        onPress={()=>router.canGoBack()?router.back():router.replace('/')}>
        <AppIcon name="back" color={palette.accent} size={18}/><Text style={styles.buttonText}>返回</Text>
      </Pressable>}
      <View style={styles.largeTitleRow}><Text accessibilityRole="header" style={styles.largeTitle}>{title}</Text>
        {title==='中国象棋' && <Pressable accessibilityRole="button" accessibilityLabel="设置"
          onPress={()=>router.push('/preferences')} style={styles.iconButton}><AppIcon name="sliders" color={palette.accent}/></Pressable>}
      </View>{children}
    </ScrollView>{nav && <Navigation/>}</View>;
}
function useRecords() {
  const [rows,setRows]=useState<RecordSummary[]>([]);
  const [error,setError]=useState('');
  useFocusEffect(useCallback(()=>{
    let active=true;
    listRecords().then(r=>{if(active){setRows(r);setError('');}})
      .catch(()=>{if(active)setError('棋谱读取失败');});
    return ()=>{active=false;};
  },[]));
  return {rows,error};
}
type MatchOptions =
  | { mode: 'ai'; level: number; side: '红方' | '黑方' | '随机' }
  | { mode: 'local' };

function useMatchEntry() {
  const { game, setHold, setEditing, setDialog } = useSession();
  const path = usePathname();
  const [pending, setPending] = useState<MatchOptions | null>(null);
  const active = game.hasSession && !game.finished;
  const currentMode = game.settings.red === 'human' && game.settings.black === 'human' ? 'local'
    : game.settings.red !== game.settings.black ? 'ai' : 'spectator';

  function enterBoard() {
    setPending(null);
    setDialog(null);
    setEditing(false);
    setHold(false);
    if (path === '/configure') router.replace('/game');
    else router.push('/game');
  }
  function start(options: MatchOptions) {
    const settings = { ...game.settings };
    if (options.mode === 'local') {
      settings.level = undefined;
      settings.red = settings.black = 'human';
    } else {
      const red = options.side === '红方' || (options.side === '随机' && Math.random() < 0.5);
      settings.red = red ? 'human' : 'ai';
      settings.black = red ? 'ai' : 'human';
      settings.level = settings.defaultLevel = options.level;
      settings.moveTimeMs = budgets[options.level];
    }
    game.apply(settings, 'red', true);
    enterBoard();
  }
  function choose(options: MatchOptions, quick = false) {
    if (quick && active && currentMode === options.mode) enterBoard();
    else if (active) setPending(options);
    else start(options);
  }
  return { game, active, currentMode, choose, resume: enterBoard, pending,
    cancel: () => setPending(null), confirm: () => { if (pending) start(pending); } };
}

function DismissibleModal({visible, onClose, backdropStyle, children}: {
  visible: boolean; onClose: () => void; backdropStyle: ComponentProps<typeof View>['style']; children: ReactNode;
}) {
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <View style={backdropStyle}>
      <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={onClose}/>
      {children}
    </View>
  </Modal>;
}

function ConfirmDialog({ show, cancel, confirm, title, message, action, busy = false }: {
  show: boolean; cancel: () => void; confirm: () => void;
  title: string; message: string; action: string; busy?: boolean;
}) {
  const colors = useAppearance();
  return <DismissibleModal visible={show} onClose={cancel} backdropStyle={[entryStyles.overlay, {backgroundColor: colors.backdrop}]}>
      <View accessibilityViewIsModal style={[entryStyles.alert, {backgroundColor: colors.surface}]}>
        <Text accessibilityRole="header" numberOfLines={2} style={[entryStyles.alertTitle, {color: colors.text}]}>{title}</Text>
        <Text style={[entryStyles.alertBody, {color: colors.secondaryText}]}>{message}</Text>
        <View style={[entryStyles.alertActions,{borderColor:colors.separator}]}>
          <Pressable accessibilityRole="button" disabled={busy} onPress={cancel} style={entryStyles.alertAction}>
            <Text style={[entryStyles.actionLabel,{color:colors.accent}]}>取消</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={confirm} style={[entryStyles.alertAction,{borderLeftWidth:StyleSheet.hairlineWidth,borderColor:colors.separator}]}>
            <Text style={[entryStyles.actionLabel,{color:colors.danger}]}>{action}</Text>
          </Pressable>
        </View>
      </View>
  </DismissibleModal>;
}

function ReplaceMatchDialog(props: { show: boolean; cancel: () => void; confirm: () => void }) {
  return <ConfirmDialog {...props} title="开始新对局？" message="当前棋局将被替换。想稍后复盘，可以先保存棋谱。" action="开始新局"/>;
}

function EntryRow({ title, detail, icon, onPress, divider = false }: {
  title: string; detail?: string; icon: 'users' | 'sliders' | 'book' | 'history';
  onPress: () => void; divider?: boolean;
}) {
  const colors = useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={detail}
    onPress={onPress} style={({pressed})=>[entryStyles.row,{backgroundColor:pressed?colors.secondarySurface:colors.surface}]}>
    <View style={[entryStyles.rowIcon,{backgroundColor:colors.tint}]}><AppIcon name={icon} color={colors.accent}/></View>
    <View style={[entryStyles.rowContent,divider && {borderBottomWidth:StyleSheet.hairlineWidth,borderColor:colors.separator}]}>
      <View style={entryStyles.rowCopy}>
        <Text style={[entryStyles.rowTitle,{color:colors.text}]}>{title}</Text>
        {detail && <Text style={[entryStyles.rowDetail,{color:colors.secondaryText}]}>{detail}</Text>}
      </View>
      <AppIcon name="chevron" size={16} color={colors.secondaryText}/>
    </View>
  </Pressable>;
}

export function HomeScreen() {
  const entry = useMatchEntry();
  const colors = useAppearance();
  const {rows,error} = useRecords();
  const {active, currentMode, game} = entry;
  const level = game.settings.defaultLevel ?? game.settings.level ?? 1;
  const resumeAI = active && currentMode === 'ai';
  const resumeLocal = active && currentMode === 'local';
  const aiLevel = resumeAI ? (game.settings.level ?? level) : level;
  const chosenSide = resumeAI && game.settings.red === 'ai' ? '执黑' : '执红';
  return <Page title="中国象棋" nav>
    <Pressable accessibilityRole="button" accessibilityLabel="人机对弈"
      accessibilityHint={resumeAI?'继续上一局人机对弈':'立即开始人机对弈'}
      onPress={()=>entry.choose({mode:'ai',level,side:'红方'},true)}
      style={({pressed})=>[entryStyles.hero,{backgroundColor:colors.hero,opacity:pressed?0.9:1}]}>
      <View style={entryStyles.heroCopy}>
        <Text style={[entryStyles.heroTitle,{color:colors.heroText}]}>人机对弈</Text>
        <Text style={[entryStyles.heroDetail,{color:colors.heroDetail}]}>{levels[aiLevel]} AI · {chosenSide}{resumeAI ? ' · '+game.length+' 手' : ''}</Text>
        <View style={[entryStyles.heroAction,{backgroundColor:colors.heroButton}]}>
          <Text style={[entryStyles.heroActionText,{color:colors.heroButtonText}]}>{resumeAI?'继续上一局':'开始对弈'}</Text>
          <AppIcon name="chevron" size={14} color={colors.heroButtonText}/>
        </View>
      </View>
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
        <View style={entryStyles.orbit}/>
        <Image accessible={false} resizeMode="contain" source={getPieceImage('black','rook',colors.darkBoard)} style={entryStyles.backPiece}/>
        <Image accessible={false} resizeMode="contain" source={getPieceImage('red','horse',colors.darkBoard)} style={entryStyles.frontPiece}/>
      </View>
    </Pressable>
    <View style={[entryStyles.group,{backgroundColor:colors.surface}]}>
      <EntryRow title="双人对弈" icon="users" detail={resumeLocal?'继续上一局 · 第 '+game.length+' 手':'两位玩家在同一设备轮流走棋'}
        onPress={()=>entry.choose({mode:'local'},true)} divider/>
      <EntryRow title="自定义人机对弈" icon="sliders" detail="选择 AI 难度与执棋方" onPress={()=>router.push('/configure')} divider={active && currentMode==='spectator'}/>
      {active && currentMode==='spectator' && <EntryRow title="继续上一局" icon="history" detail={'已走 '+game.length+' 手 · '+(game.turn==='red'?'红方':'黑方')+'行棋'} onPress={entry.resume}/>}
    </View>
    <View style={entryStyles.sectionHeader}>
      <Text accessibilityRole="header" style={[entryStyles.sectionTitle,{color:colors.text}]}>最近对局</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="查看全部棋谱" onPress={()=>router.push('/records')} style={entryStyles.historyLink}>
        <Text style={[entryStyles.linkText,{color:colors.accent}]}>查看全部</Text><AppIcon name="chevron" size={13} color={colors.accent}/>
      </Pressable>
    </View>
    {error || !rows.length ? <View style={[entryStyles.empty,{backgroundColor:colors.surface}]}>
      <AppIcon name="book" color={colors.secondaryText}/>
      <Text style={[entryStyles.emptyText,{color:colors.secondaryText}]}>{error || '暂无已保存的对局'}</Text>
    </View> : <View style={[entryStyles.group,{backgroundColor:colors.surface}]}>{rows.slice(0,3).map((r,i)=>
      <EntryRow key={r.id} icon="book" title={r.title} detail={new Date(r.saved).toLocaleDateString()+' · '+r.plies+' 手'}
        divider={i<Math.min(rows.length,3)-1} onPress={()=>router.push({pathname:'/records/[id]',params:{id:r.id,source:'home'}})}/>)}</View>}
    <ReplaceMatchDialog show={!!entry.pending} cancel={entry.cancel} confirm={entry.confirm}/>
  </Page>;
}

export function ConfigureScreen() {
  const entry=useMatchEntry();
  const colors=useAppearance();
  const [level,setLevel]=useState(entry.game.settings.defaultLevel??entry.game.settings.level??1);
  const [side,setSide]=useState<'红方'|'黑方'|'随机'>('红方');
  return <Page title="自定义人机对弈">
    <Text style={[entryStyles.sectionTitle,{color:colors.text}]}>AI 难度</Text>
    <View style={[entryStyles.configGroup,{backgroundColor:colors.surface}]}>
      <View style={entryStyles.options}>{levels.map((label,i)=>
        <Chip key={label} label={label} selected={i===level} press={()=>setLevel(i)}/>)}</View>
      <Text style={[entryStyles.rowDetail,{color:colors.secondaryText}]}>{['适合熟悉棋子走法','适合日常休闲对弈','适合练习战术计算','适合耐心推演变化','使用最长搜索时间'][level]} · 每步最多 {budgets[level]/1000} 秒</Text>
    </View>
    <Text style={[entryStyles.sectionTitle,{color:colors.text}]}>执棋方</Text>
    <View style={[entryStyles.configGroup,{backgroundColor:colors.surface}]}><View style={entryStyles.options}>
      {(['红方','黑方','随机'] as const).map(label=><Chip key={label} label={label} selected={label===side} press={()=>setSide(label)}/>)}
    </View></View>
    <Primary label="开始对弈" onPress={()=>entry.choose({mode:'ai',level,side})}/>
    <ReplaceMatchDialog show={!!entry.pending} cancel={entry.cancel} confirm={entry.confirm}/>
  </Page>;
}

const entryStyles = StyleSheet.create({
  hero: {minHeight:160, flexDirection:'row', alignItems:'center', padding:22, borderRadius:22, overflow:'hidden'},
  heroCopy: {flex:1, zIndex:1, paddingRight:'35%', alignItems:'flex-start', gap:4},
  heroTitle: {fontSize:30, fontWeight:'700', letterSpacing:-0.8},
  heroDetail: {fontSize:15},
  heroAction: {flexDirection:'row', alignItems:'center', gap:6, marginTop:12, paddingHorizontal:13, minHeight:31, borderRadius:16},
  heroActionText: {fontSize:14, fontWeight:'600'},
  orbit: {position:'absolute', right:-28, bottom:-59, width:214, height:214, borderRadius:107, borderColor:'rgba(255,255,255,0.16)',borderWidth:1},
  backPiece: {position:'absolute',width:87,height:87,right:1,top:6,transform:[{rotate:'12deg'}]},
  frontPiece: {position:'absolute',width:119,height:119,right:33,bottom:0,transform:[{rotate:'-11deg'}]},
  group: {borderRadius:18, overflow:'hidden'},
  row: {flexDirection:'row', alignItems:'center', gap:12, paddingLeft:15},
  rowIcon: {width:38,height:38,borderRadius:11,alignItems:'center',justifyContent:'center'},
  rowContent: {flex:1,minHeight:72,alignItems:'center',flexDirection:'row',paddingVertical:10,paddingRight:16,gap:8},
  rowCopy: {flex:1, gap:3},
  rowTitle: {fontSize:17,fontWeight:'600'},
  rowDetail: {fontSize:14,lineHeight:20},
  sectionHeader: {flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
  sectionTitle: {fontSize:21,fontWeight:'700',letterSpacing:-0.5},
  historyLink: {minHeight:44,flexDirection:'row',alignItems:'center',gap:3},
  linkText: {fontSize:15,fontWeight:'500'},
  empty: {minHeight:68,alignItems:'center',justifyContent:'center',flexDirection:'row',gap:10,borderRadius:18},
  emptyText: {fontSize:15},
  configGroup: {padding:16,borderRadius:18,gap:12},
  options: {flexDirection:'row',flexWrap:'wrap',gap:8},
  overlay: {flex:1,justifyContent:'center',alignItems:'center',padding:24},
  alert: {width:'100%',maxWidth:320,borderRadius:18,overflow:'hidden'},
  alertTitle: {textAlign:'center',fontSize:18,fontWeight:'700',marginTop:22,paddingHorizontal:18},
  alertBody: {textAlign:'center',fontSize:15,lineHeight:22,paddingHorizontal:18,marginVertical:12},
  alertActions: {flexDirection:'row',borderTopWidth:StyleSheet.hairlineWidth},
  alertAction: {flex:1,minHeight:48,justifyContent:'center',alignItems:'center'},
  actionLabel: {fontWeight:'600',fontSize:17},
});
function Chip({label,selected,press}:{label:string;selected:boolean;press:()=>void}){
  const styles=useStyles();
  return <Pressable accessibilityRole="radio" aria-checked={selected} accessibilityState={{checked:selected}} onPress={press} style={[styles.option,selected&&styles.active]}><Text style={selected&&styles.activeText}>{label}</Text></Pressable>;
}
export function ProfileScreen(){
  const styles=useStyles();
  const {rows,error}=useRecords();
  const matches=rows.filter(r=>r.player!=='' && !r.id.startsWith('study-'));
  const counts=['胜利','失败','和棋'].map(v=>matches.filter(r=>r.result===v || (!r.result && r.title.startsWith(v))).length);
  let streak=0,longest=0;
  for(const row of [...matches].reverse()){
    if(row.result==='胜利'){streak++;longest=Math.max(longest,streak);}
    else if(row.result==='失败'||row.result==='和棋')streak=0;
  }
  const total=counts.reduce((a,b)=>a+b,0);
  const palette=useAppearance();
  return <Page title="我的" nav>
    <View style={styles.identity}><View style={styles.avatar}><AppIcon name="person" color={palette.accent} size={30}/></View>
      <Text style={styles.heading}>本地棋手</Text></View>
    <Text style={styles.sectionTitle}>人机对弈战绩</Text>
    <View style={styles.group}><View style={styles.scoreRow}>
      {[[counts[0],'胜'],[counts[1],'负'],[counts[2],'和']].map(([value,name])=><View key={name} style={styles.score}>
        <Text style={styles.scoreValue}>{value}</Text><Text style={styles.status}>{name}</Text></View>)}
    </View><View style={styles.infoRow}><Text>总局数</Text><Text style={styles.status}>{total}</Text></View>
    <View style={styles.infoRow}><Text>胜率</Text><Text style={styles.status}>{total?Math.round(counts[0]*100/total):0}%</Text></View>
    <View style={styles.infoRow}><Text>最长连胜</Text><Text style={styles.status}>{longest} 局</Text></View></View>
    {!!error && <Text>{error}</Text>}<Button label="偏好设置" onPress={()=>router.push('/preferences')}/>
    <Text style={styles.recordDate}>中国象棋 · V1.0</Text></Page>;
}
function PonderSetting({enabled,change}:{enabled:boolean;change:(enabled:boolean)=>void}) {
  const styles=useStyles();
  const palette=useAppearance();
  if (!usesCpp) return null;
  return <View>
    <View style={styles.group}><View style={styles.settingRow}>
      <Text style={styles.settingLabel}>对手回合思考</Text>
      <Switch accessibilityLabel="对手回合思考" value={enabled} onValueChange={change}
        trackColor={{false:palette.separator,true:palette.switchOn}}/>
    </View></View>
    <Text style={styles.status}>轮到你时，AI 会预判你的候选着法，提前计算应手。切到后台时暂停。</Text>
  </View>;
}

function CloudBookSettings({settings, change}: {settings: Settings; change: (patch: Partial<Settings>) => void}) {
  const styles = useStyles();
  const palette = useAppearance();
  if (Platform.OS !== 'ios' && Platform.OS !== 'web') return null;
  return <View>
    <Text style={styles.sectionTitle}>象棋云库</Text>
    <View style={styles.group}>
      {([['cloudOpening', '云库开局'], ['cloudEndgame', '云库残局']] as const).map(([key, label]) =>
        <View key={key} style={styles.settingRow}>
          <Text style={styles.settingLabel}>{label}</Text>
          <Switch accessibilityLabel={label} value={settings[key] === true}
            trackColor={{false:palette.separator,true:palette.switchOn}} onValueChange={enabled => change({[key]:enabled})}/>
        </View>)}
    </View>
    <Text style={styles.status}>{Platform.OS === 'web'
      ? '开启后，AI 会通过对弈服务查询相应阶段的云库着法。未命中时继续搜索。'
      : '开启后，AI 会在相应阶段向象棋云库查询当前局面的推荐着法。'}</Text>
  </View>;
}

export function PreferencesScreen(){
  const styles=useStyles();
  const {game}=useSession();
  const palette=useAppearance();
  function change(patch:Partial<Settings>){game.apply({...game.settings,...patch},game.turn,false);}
  return <Page title="偏好设置"><View style={styles.group}>
    {([['soundEffects','行棋音效','volume'],['music','背景音乐','music'],['showTargets','合法落点','target'],['flipped','黑方在下','flip']] as const).map(([key,label,icon])=>{
      const enabled=game.settings[key]??key==='showTargets';
      return <View key={key} style={styles.settingRow}><AppIcon name={icon} color={palette.secondaryText} size={21}/>
        <Text style={styles.settingLabel}>{label}</Text><Switch accessibilityLabel={label} value={enabled}
          trackColor={{false:palette.separator,true:palette.switchOn}} onValueChange={v=>change({[key]:v})}/></View>;
    })}</View>
    <PonderSetting enabled={game.settings.ponder===true} change={ponder=>change({ponder})}/>
    <CloudBookSettings settings={game.settings} change={change}/>
    <Text style={styles.sectionTitle}>默认 AI 难度</Text><View style={styles.actions}>{levels.map((label,i)=><Chip key={label} label={label} selected={(game.settings.defaultLevel??game.settings.level??1)===i} press={()=>change({defaultLevel:i})}/>)}</View></Page>;
}
export function ResultScreen(){
  return <Redirect href="/game"/>;
}
function SaveRecordButton({ label = '保存棋谱' }: { label?: string }) {
  const styles=useStyles();
  const { game } = useSession();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await saveGameSnapshot(game);
      setMessage('已保存到我的棋谱');
    } catch { setMessage('保存失败，请重试'); }
    finally { setBusy(false); }
  }
  return <Pressable accessibilityRole="button" disabled={busy} accessibilityState={{disabled:busy}}
    onPress={save} style={({pressed})=>[styles.saveAction,pressed && styles.pressed]}>
    <Text accessibilityLiveRegion="polite" style={styles.confirmText}>{busy?'保存中…':message || label}</Text>
  </Pressable>;
}

export function LibraryScreen() {
  const styles=useStyles();
  const colors=useAppearance();
  const {id,source,tab,batch,folder}=useLocalSearchParams<{id?:string;source?:string;tab?:string;batch?:string;folder?:string}>();
  const {game}=useSession();
  const selfplay=tab==='selfplay';
  const folderId=folder || null;
  const [entries, setEntries] = useState<RecordSummary[] | null>(null);
  const [folders, setFolders] = useState<RecordFolder[]>([]);
  const [refresh,setRefresh]=useState(0);
  const [error, setError] = useState('');
  const [feedback,setFeedback]=useState('');
  const [picking,setPicking]=useState(false);
  const [dialog,setDialog]=useState<{file:RecordFileInput|null}|null>(null);
  const [filter,setFilter]=useState('全部');
  const [removing,setRemoving]=useState('');
  const [deleteTarget,setDeleteTarget]=useState<RecordFolder|null>(null);
  const [deletingFolder,setDeletingFolder]=useState(false);
  const deleting=useRef(false);
  const currentFolder=folders.find(item=>item.id===folderId);
  const showFolder=useCallback((id:string|null)=>{
    setFilter('全部'); setRemoving(''); setFeedback(''); setDeleteTarget(null);
    router.setParams({folder:id ?? ''});
  },[]);
  useFocusEffect(useCallback(() => {
    if (selfplay) return;
    let active = true;
    setError('');
    setEntries(null);
    Promise.all([listFolders(),listRecords(folderId)]).then(([dirs,rows]) => {
      if(!active) return;
      if(folderId && !dirs.some(dir=>dir.id===folderId)) {
        showFolder(null);
        return;
      }
      setFolders(dirs); setEntries(rows);
    })
      .catch(() => { if (active) setError('无法读取棋谱列表'); });
    return () => { active = false; };
  }, [selfplay,folderId,refresh,showFolder]));
  async function pickFile() {
    if(picking) return;
    setPicking(true); setError('');
    try {
      const file=await pickLibraryFile();
      if(file) setDialog({file});
    } catch(e) {setError(e instanceof Error ? e.message : '无法读取文件，请重试');}
    finally {setPicking(false);}
  }
  async function removeFolder() {
    if(!deleteTarget || deleting.current) return;
    deleting.current=true; setDeletingFolder(true);
    try {
      await deleteFolder(deleteTarget.id);
      showFolder(null);
      setFeedback('已删除目录');
    } catch {
      setDeleteTarget(null);
      setError('未能删除目录，请重试');
    } finally {
      deleting.current=false; setDeletingFolder(false);
    }
  }
  function finishImport({folderId:target,message,recordId}:LibraryImportResult) {
    setDialog(null);
    if(target!==folderId) showFolder(target);
    else setRefresh(value=>value+1);
    setFilter('全部'); setFeedback(message);
    if(recordId) openRecord(recordId,target);
  }
  function openRecord(id:string,dir:string|null) {
    router.push({pathname:'/records/[id]',params:{id,source:'records',...(dir ? {folder:dir} : {})}});
  }
  async function remove(id:string){
    try{await deleteRecord(id);setEntries(rows=>rows?.filter(r=>r.id!==id)??[]);setRemoving('');}
    catch{setError('删除失败，请重试');}
  }
  const visible=entries?.filter(r=>filter==='全部'||r.result===filter||(!r.result && r.title.startsWith(filter)));
  // Keep links to the earlier /records?id=… format usable.
  if(id) return <Redirect href={{pathname:'/records/[id]',params:{id,source:source==='home'?'home':'records'}}}/>;
  return <View style={styles.screen}>
    <View style={styles.libraryTitle}><Text style={styles.largeTitle}>棋谱</Text>
      {!selfplay && <Button label={picking?'选择文件…':'导入棋谱'} disabled={picking} onPress={pickFile}/>}</View>
    <View style={styles.libraryTabs}>{([['我的棋谱',false],['自对弈',true]] as const).map(([label,remote])=><Pressable
      key={label} accessibilityRole="tab" accessibilityState={{selected:selfplay===remote}}
      style={[styles.libraryTab,selfplay===remote && styles.libraryTabActive]} onPress={()=>router.setParams({tab:remote?'selfplay':'local'})}>
      <Text style={selfplay===remote ? styles.buttonText : styles.status}>{label}</Text></Pressable>)}</View>
    {selfplay ? <SelfplayArchive settings={game.settings} initialBatch={batch} onSelectBatch={id=>router.setParams({batch:id})}
      onOpen={(selected,item)=>router.push({pathname:'/records/[id]',params:{id:selfplayRecordId(selected.id,item.id),
        source:'selfplay',batch:selected.id,gameId:item.id,number:String(item.number)}})}/> : <View style={styles.body}>
      <FlatList style={styles.details} contentContainerStyle={styles.detailsContent}
        data={visible ?? []} keyExtractor={entry=>entry.id}
        ListHeaderComponent={<View style={styles.librarySections}>
          {folderId ? <>
            <View style={styles.noteHeading}>
              <Pressable accessibilityRole="button" accessibilityLabel="返回棋谱根目录" onPress={()=>showFolder(null)}
                style={({pressed})=>[styles.folderBack, pressed && styles.pressed]}>
                <AppIcon name="back" size={16} color={colors.accent}/><Text style={styles.buttonText}>我的棋谱</Text>
              </Pressable>
              {currentFolder && <Pressable accessibilityRole="button" onPress={()=>setDeleteTarget(currentFolder)}
                style={({pressed})=>[styles.button,pressed && styles.pressed]}>
                <Text style={[styles.buttonText,{color:colors.danger}]}>删除目录</Text>
              </Pressable>}
            </View>
            <Text accessibilityRole="header" style={styles.heading}>{currentFolder?.name ?? '棋谱目录'}</Text>
          </> : <>
            <View style={styles.noteHeading}><Text accessibilityRole="header" style={styles.sectionTitle}>目录</Text>
              <Button label="新建目录" onPress={()=>setDialog({file:null})}/></View>
            {!!folders.length && <View style={styles.recordGroup}>{folders.map(item=><Pressable key={item.id}
              accessibilityRole="button" accessibilityLabel={'打开目录 '+item.name} onPress={()=>showFolder(item.id)}
              style={({pressed})=>[styles.folderRow,pressed && styles.pressed]}>
              <AppIcon name="folder" color={colors.accent}/><Text style={styles.folderName}>{item.name}</Text>
              <AppIcon name="chevron" size={15} color={colors.secondaryText}/>
            </Pressable>)}</View>}
            <Text accessibilityRole="header" style={styles.sectionTitle}>未归档棋谱</Text>
          </>}
          <View style={styles.actions}>{['全部','胜利','失败','和棋'].map(v=><Chip label={v} key={v} selected={v===filter} press={()=>setFilter(v)}/>)}</View>
          {!!feedback && <Text accessibilityLiveRegion="polite" style={styles.status}>{feedback}</Text>}
          {!!error && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{error}</Text>}
        </View>}
        ListEmptyComponent={error ? undefined : <Text style={styles.status}>{!entries ? '正在读取…' : entries.length ? '没有符合条件的棋谱' :
          folderId ? '目录里还没有棋谱，点「导入棋谱」添加。' : folders.length ? '没有未归档棋谱。' : '还没有棋谱。下棋时可在菜单里点「保存对局」。'}</Text>}
        renderItem={({item:entry})=><View style={styles.recordGroup}><Pressable accessibilityRole="button"
          onPress={()=>openRecord(entry.id,folderId)} style={({pressed})=>[styles.recordRow,pressed && styles.pressed]}>
          <View style={styles.recordSummary}><Text style={styles.recordTitle}>{entry.title}</Text>
            <Text style={styles.recordDate}>{new Date(entry.saved).toLocaleString()}</Text></View>
          <Text style={styles.status}>{entry.plies} 手</Text>
          <Text accessible={false} style={styles.recordDate}>›</Text>
        </Pressable><View style={styles.actions}>{removing===entry.id ?
          <><Button label="取消" onPress={()=>setRemoving('')}/><Button label="确认删除棋谱" onPress={()=>remove(entry.id)}/></> :
          <Button label="删除" onPress={()=>setRemoving(entry.id)}/>}</View></View>}/>
    </View>}
    {dialog && <RecordFolderDialog file={dialog.file} folders={folders} currentFolderId={folderId}
      settings={game.settings} onClose={()=>setDialog(null)} onDone={finishImport}/>}
    {deleteTarget && deleteTarget.id===folderId && !selfplay && <ConfirmDialog show busy={deletingFolder}
      title={`删除目录「${deleteTarget.name}」？`} message="目录中的棋谱将移到「未归档棋谱」。"
      action={deletingFolder?'删除中…':'确认删除目录'} cancel={()=>{if(!deleting.current) setDeleteTarget(null);}} confirm={removeFolder}/>}
    <Navigation/>
  </View>;
}

function PlaybackTool({label,description,disabled=false,onPress}:{
  label:string; description?:string; disabled?:boolean; onPress:()=>void;
}) {
  const styles=useStyles();
  return <Pressable accessibilityRole="button" accessibilityLabel={description??label} accessibilityState={{disabled}}
    disabled={disabled} onPress={onPress} style={({pressed})=>[styles.playbackTool,pressed && styles.pressed,disabled && styles.disabled]}>
    <Text numberOfLines={1} style={styles.playbackToolText}>{label}</Text>
  </Pressable>;
}

function ReplayOptions({onOpen,children}:{onOpen:()=>void;children:(close:()=>void)=>ReactNode}) {
  const styles=useStyles();
  const [open,setOpen]=useState(false);
  const close=()=>setOpen(false);
  return <>
    <PlaybackTool label="更多" description="更多棋谱操作" onPress={()=>{onOpen();setOpen(true);}}/>
    {open && <DismissibleModal visible onClose={close} backdropStyle={styles.backdrop}>
      <View accessibilityViewIsModal style={styles.card}>
        <View style={styles.header}><Text accessibilityRole="header" style={styles.heading}>棋谱操作</Text>
          <Button label="关闭" onPress={close}/></View>
        <ScrollView style={styles.settingsScroll} contentContainerStyle={styles.form}>{children(close)}</ScrollView>
      </View>
    </DismissibleModal>}
  </>;
}

function PgnActions({record,parsed,lineIndex}:{record:SavedRecord;parsed:GameRecord;lineIndex:number}) {
  const [pending,setPending]=useState<'copy'|'export'|null>(null);
  const [message,setMessage]=useState('');
  const hasVariations=!!parsed.variations?.length;
  async function transfer(action:'copy'|'export') {
    if(pending) return;
    setPending(action);
    setMessage('');
    try {
      const body=lineIndex===-1 ? record.body : JSON.stringify(recordLine(parsed,lineIndex));
      if(action==='copy') {
        const copied=await copyText(exportPgn(body,record.title));
        setMessage(copied ? 'PGN 已复制到剪贴板' : '复制失败，请重试');
      } else {
        await writeRecordFile(body,record.title);
      }
    } catch(e) {
      setMessage(action==='copy' ? '复制失败，请重试' : e instanceof Error ? e.message : '导出失败');
    } finally {setPending(null);}
  }
  return <>
    <Button label={hasVariations?'复制当前线路 PGN':'复制 PGN'} disabled={!!pending} onPress={()=>transfer('copy')}/>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    <Button label={pending==='export'?'正在导出…':hasVariations?'导出当前线路 PGN':'导出 PGN'} disabled={!!pending} onPress={()=>transfer('export')}/>
  </>;
}

function MoveAnnotation({ply,name,note,onEdit,onSave,studyMessage}:{
  ply:number; name?:string; note:string; onEdit?:()=>void; onSave:(value:string)=>void|Promise<void>; studyMessage?:string;
}) {
  const styles=useStyles();
  const colors=useAppearance();
  const [open,setOpen]=useState(false);
  const [draft,setDraft]=useState('');
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const title=ply ? `第 ${ply} 手${name ? ' · '+name : ''}` : '起始局面';
  const close=()=>{if(!saving)setOpen(false);};
  async function save() {
    if(saving) return;
    setSaving(true); setError('');
    try { await onSave(draft.trim()); setOpen(false); }
    catch(e) { setError(e instanceof Error ? e.message : '注解保存失败，请重试'); }
    finally { setSaving(false); }
  }
  return <View style={styles.noteCard}>
    <View style={styles.noteHeading}><Text numberOfLines={1} accessibilityLiveRegion={studyMessage?'polite':undefined}
      style={[styles.recordTitle,styles.noteTitle]}>{studyMessage??title}</Text>
      <Button label={note?'编辑注解':'添加注解'} onPress={()=>{onEdit?.();setDraft(note);setError('');setOpen(true);}}/></View>
    <ScrollView style={styles.noteScroll} accessibilityLabel="当前着法注解" showsVerticalScrollIndicator>
      <Text selectable style={note?styles.noteText:styles.notePlaceholder}>{note||'暂无注解'}</Text>
    </ScrollView>
    <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS==='ios'?'padding':undefined}>
        <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={close}/>
        <View style={styles.card} accessibilityViewIsModal>
          <ScrollView keyboardShouldPersistTaps="handled" style={styles.settingsScroll} contentContainerStyle={styles.form}>
            <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
            <View style={styles.noteHeading}><Text style={styles.recordTitle}>棋谱注解</Text>
              {!!draft && <Button label="清空" disabled={saving} onPress={()=>setDraft('')}/>}</View>
            <TextInput accessibilityLabel="棋谱注解" multiline value={draft} onChangeText={setDraft} editable={!saving}
              placeholder="写下这一步的想法" placeholderTextColor={colors.secondaryText} style={styles.noteInput}/>
            {!!error && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{error}</Text>}
          </ScrollView>
          <View style={styles.dialogFooter}><Pressable accessibilityRole="button" disabled={saving} onPress={close}
            style={styles.cancelButton}><Text style={styles.cancelText}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={saving} onPress={save} style={styles.confirmButton}>
              <Text style={styles.confirmText}>{saving?'保存中…':'保存注解'}</Text></Pressable></View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  </View>;
}

function MovePicker({notation,cursor,annotations,onPick,onOpen}:{
  notation:{turn:PieceColor;name:string}[]; cursor:number; annotations:Record<number,string>; onPick:(ply:number)=>void; onOpen?:()=>void;
}) {
  const styles=useStyles();
  const [open,setOpen]=useState(false);
  const {height,fontScale}=useWindowDimensions();
  const rowHeight=Math.max(48,Math.ceil(fontScale*24)+16);
  return <>
    <PlaybackTool label="着法列表" disabled={!notation.length} onPress={()=>{onOpen?.();setOpen(true);}}/>
    {open && <DismissibleModal visible onClose={()=>setOpen(false)} backdropStyle={styles.backdrop}>
      <View accessibilityViewIsModal style={[styles.card,{height:Math.min(height*0.78,600)}]}>
        <View style={styles.header}><Text accessibilityRole="header" style={styles.heading}>着法列表</Text>
          <Button label="关闭" onPress={()=>setOpen(false)}/></View>
        <FlatList data={notation} initialScrollIndex={Math.max(0,cursor-1)} keyExtractor={(_,i)=>String(i)}
          getItemLayout={(_,i)=>({index:i,length:rowHeight,offset:i*rowHeight})}
          renderItem={({item,index})=><Pressable accessibilityRole="button" accessibilityState={{selected:cursor===index+1}}
            onPress={()=>{onPick(index+1);setOpen(false);}} style={[styles.moveChoice,{height:rowHeight},cursor===index+1 && styles.libraryTabActive]}>
            <Text style={styles.status}>{index+1}. {item.turn==='red'?'红':'黑'}</Text>
            <Text style={cursor===index+1 ? styles.buttonText : undefined}>{item.name}</Text>
            {!!annotations[index+1] && <Text style={styles.recordDate}>有注解</Text>}
          </Pressable>}/>
      </View>
    </DismissibleModal>}
  </>;
}

function VariationPicker({lines,selected,onOpen,onPick}:{
  lines:RecordVariation[]; selected:number; onOpen:()=>void; onPick:(index:number)=>void;
}) {
  const styles=useStyles();
  const [open,setOpen]=useState(false);
  const {height}=useWindowDimensions();
  const choices=useMemo(()=>[-1,...lines.map((_,index)=>index)], [lines]);
  return <>
    <PlaybackTool label={selected===-1?'主线 ▾':`变着 ${selected+1} ▾`}
      description={selected===-1?`主线 · ${lines.length} 条变着`:`变着 ${selected+1} · 切换线路`}
      onPress={()=>{onOpen();setOpen(true);}}/>
    {open && <DismissibleModal visible onClose={()=>setOpen(false)} backdropStyle={styles.backdrop}>
      <View accessibilityViewIsModal style={[styles.card,{maxHeight:height*0.78}]}>
        <View style={styles.header}><Text accessibilityRole="header" style={styles.heading}>选择复盘线路</Text>
          <Button label="关闭" onPress={()=>setOpen(false)}/></View>
        <FlatList data={choices} keyExtractor={i=>String(i)} renderItem={({item:i})=>{
          const branch=lines[i];
          return <Pressable accessibilityRole="button" accessibilityState={{selected:i===selected}}
            onPress={()=>{setOpen(false);onPick(i);}} style={[styles.moveChoice,styles.variationChoice,i===selected && styles.libraryTabActive]}>
            <Text style={styles.recordTitle}>{branch?[`${branch.study?'推演':'变着'} ${i+1}`,branch.firstMoveName].filter(Boolean).join(' · '):'主线'}</Text>
            {branch && <Text style={styles.status}>{`${branch.parent<0?'主线':'变着 '+(branch.parent+1)}第 ${branch.start+1} 手起 · ${branch.moves.length} 手`}</Text>}
          </Pressable>;
        }}/>
      </View>
    </DismissibleModal>}
  </>;
}

function forkChoiceLabel(index:number,lineIndex:number,continuation?:boolean) {
  const kind=continuation?'推演':index===0 ? (lineIndex===-1?'主线':'原续着') : '变着';
  return `${index+1} ${kind}`;
}

function ForkChoices({fork,onPick,onExpand}:{
  fork:VariationFork; onPick:(lineIndex:number,ply:number)=>void; onExpand:(ply:number)=>void;
}) {
  const styles=useStyles();
  return <View style={styles.forkRow}>
    <Pressable accessibilityRole="button" accessibilityLabel={`第 ${fork.ply} 手分支，查看全部 ${fork.choices.length} 种走法`}
      onPress={()=>onExpand(fork.ply)} style={({pressed})=>[styles.forkLabel,pressed && styles.pressed]}>
      <Text numberOfLines={1} style={styles.forkCaption}>{`第${fork.ply}手`}</Text>
      <Text numberOfLines={1} style={styles.forkName}>分支 ▾</Text>
    </Pressable>
    <ScrollView key={fork.ply} horizontal style={styles.forkScroll} contentContainerStyle={styles.forkOptions}
      accessibilityLabel={`第 ${fork.ply} 手的走法`}>
      {fork.choices.map(({lineIndex,ply,name,selected},index)=>{
        const label=forkChoiceLabel(index,lineIndex,fork.continuation);
        return <Pressable key={lineIndex} accessibilityRole="button" accessibilityState={{selected}}
          accessibilityLabel={`第 ${ply} 手，${label}，${name}`} onPress={()=>onPick(lineIndex,ply)}
          style={({pressed})=>[styles.forkChoice,selected && styles.forkSelected,pressed && styles.pressed]}>
          <Text numberOfLines={1} style={[styles.forkCaption,selected && styles.forkSelectedText]}>{label}</Text>
          <Text numberOfLines={1} style={[styles.forkName,selected && styles.forkSelectedText]}>{name}</Text>
        </Pressable>;
      })}
    </ScrollView>
  </View>;
}

function ForkChoiceSheet({fork,adjacent,onPick,onClose}:{
  fork:VariationFork; adjacent?:VariationFork; onPick:(index:number,ply:number)=>void; onClose:()=>void;
}) {
  const styles=useStyles();
  return <DismissibleModal visible onClose={onClose} backdropStyle={styles.backdrop}>
    <View accessibilityViewIsModal style={styles.card}>
      <View style={styles.header}><Text accessibilityRole="header" style={styles.heading}>选择分支</Text>
        <Button label="关闭" onPress={onClose}/></View>
      <ScrollView style={styles.settingsScroll} contentContainerStyle={styles.form}>
        {(adjacent?[fork,adjacent]:[fork]).map(group=><View key={group.ply}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>{`第 ${group.ply} 手 · ${group.choices.length} 种走法`}</Text>
          {group.choices.map(({lineIndex,ply,name,selected},i)=>{
            const label=forkChoiceLabel(i,lineIndex,group.continuation);
            return <Pressable key={lineIndex} accessibilityRole="button" accessibilityState={{selected}}
              accessibilityLabel={`第 ${ply} 手，${label}，${name}`} onPress={()=>onPick(lineIndex,ply)}
              style={({pressed})=>[styles.forkSheetChoice,selected && styles.forkSelected,pressed && styles.pressed]}>
              <Text style={styles.status}>{label}</Text><Text style={styles.recordTitle}>{name}</Text>
              {selected && <Text style={styles.forkSelectedText}>✓</Text>}
            </Pressable>;
          })}
        </View>)}
      </ScrollView>
    </View>
  </DismissibleModal>;
}

function DeleteReviewBranch({index,record,onDelete,onDone}:{index:number;record:GameRecord;
  onDelete:(change:ReturnType<typeof deleteRecordVariation>)=>Promise<boolean>;onDone:()=>void}) {
  const styles=useStyles();
  const colors=useAppearance();
  const [change,setChange]=useState<ReturnType<typeof deleteRecordVariation>|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  if(!change) return <Button label="删除当前分支" onPress={()=>setChange(deleteRecordVariation(record,index))}/>;
  const branch=record.variations![index];
  async function confirm() {
    if(!change || busy) return;
    setBusy(true); setError('');
    try {if(await onDelete(change)) onDone();}
    catch(e) {setError(e instanceof Error?e.message:'删除失败，请重试');}
    finally {setBusy(false);}
  }
  return <View style={styles.form}>
    <Text>{`删除第 ${branch.start+1} 手的「${branch.firstMoveName||'变着 '+(index+1)}」${change.removedCount>1?'及其 '+(change.removedCount-1)+' 条子分支':''}？`}</Text>
    {!!error && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{error}</Text>}
    <View style={styles.actions}><Button label="取消" disabled={busy} onPress={()=>setChange(null)}/>
      <Pressable accessibilityRole="button" disabled={busy} style={styles.button} onPress={confirm}>
        <Text style={[styles.buttonText,{color:colors.danger}]}>{busy?'删除中…':'确认删除'}</Text></Pressable></View>
  </View>;
}

export function RecordReviewScreen() {
  const {id,source,batch,gameId,number,folder}=useLocalSearchParams<{id:string;source?:string;batch?:string;gameId?:string;number?:string;folder?:string}>();
  return <RecordReview key={id} {...{id,source,batch,gameId,number,folder}}/>;
}

type StudyOrigin = {lineIndex:number;ply:number};
type LiveStudy = {record:SavedRecord;ply:number};

const reviewPages = [['record','棋谱'],['trend','局势图'],['analysis','自我分析']] as const;

function ReviewTabs({page,onSelect}:{page:ReviewPage;onSelect:(page:ReviewPage)=>void}) {
  const styles=useStyles();
  return <View accessibilityRole="tablist" style={styles.reviewTabs}>
    {reviewPages.map(([id,label])=><Pressable key={id} accessibilityRole="tab" accessibilityState={{selected:id===page}} aria-selected={id===page}
      onPress={()=>onSelect(id)} style={({pressed})=>[styles.reviewTab,id===page && styles.libraryTabActive,pressed && styles.pressed]}>
      <Text style={id===page?styles.selectedTab:styles.status}>{label}</Text>
    </Pressable>)}
  </View>;
}

function AdvantageBar({score,flipped}:{score?:number|null;flipped:boolean}) {
  const styles=useStyles();
  if(score==null) return <View accessible accessibilityLabel="局势未评分" style={[styles.advantageBar,styles.advantageUnknown]}/>;
  const red=0.5+0.46*Math.tanh(score/650);
  return <View accessible accessibilityLabel={score===0?'局势均衡':score>0?'红方占优':'黑方占优'}
    style={[styles.advantageBar,flipped && {flexDirection:'column-reverse'}]}>
    <View style={[styles.advantageBlack,{flex:1-red}]}/>
    <View style={[styles.advantageRed,{flex:red}]}/>
  </View>;
}

function RecordReview({id,source,batch,gameId,number,folder,liveStudy,onReturn,replayOptions}:{
  id:string;source?:string;batch?:string;gameId?:string;number?:string;folder?:string;liveStudy?:LiveStudy;onReturn?:()=>void;
  replayOptions?:(close:()=>void,lineIndex:number,cursor:number)=>ReactNode;
}) {
  const styles=useStyles();
  const palette=useAppearance();
  const {game}=useSession();
  const home=source==='home';
  const fromReplay=source==='replay' || !!liveStudy;
  const destination=home?'/' : fromReplay?'/replay' : source==='selfplay'?{pathname:'/records' as const,params:{tab:'selfplay',batch}}:
    folder?{pathname:'/records' as const,params:{folder}}:'/records';
  const [review,setReview]=useState<ReturnType<typeof readGameRecord>['restored'] | null>(null);
  const [record,setRecord]=useState<SavedRecord|null>(null);
  const [localCopy,setLocalCopy]=useState(false);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const [cursor,setCursor]=useState(0);
  const {view}=useLocalSearchParams<{view?:string}>();
  const page:ReviewPage=view==='trend' || view==='analysis' ? view : 'record';
  const [analysisMode,setAnalysisMode]=useState<ReviewAnalysisMode>('normal');
  const [showAnalysisArrow,setShowAnalysisArrow]=useState(true);
  const [lineIndex,setLineIndex]=useState(-1);
  const [parsed,setParsed]=useState<GameRecord|null>(null);
  const [forkSheetPly,setForkSheetPly]=useState<number|null>(null);
  const [studyOrigin,setStudyOrigin]=useState<StudyOrigin|null>(null);
  const [selected,setSelected]=useState<GridPoint|null>(null);
  const [feedback,setFeedback]=useState('');
  const [saving,setSaving]=useState(false);
  const [conflict,setConflict]=useState(false);
  const writing=useRef<symbol|null>(null);
  const lines=parsed?.variations;
  const {wide,boardWidth}=useBoardLayout(true,!!lines?.length,page!=='record');
  const analysis=useReviewAnalysis(review,page,cursor,analysisMode);
  const {playing,toggle,stop,select:seek}=useReplayPlayback(cursor,review?.history.length??0,setCursor);
  const {previous,next}=useMemo(()=>variationNeighbors(lines??[],lineIndex,cursor,parsed?.moves.length),[lines,lineIndex,cursor,parsed?.moves.length]);
  const forks=useMemo(()=>parsed && review ? variationForks(parsed,lineIndex,review.history,
    review.history.length ? undefined : encode(review.pieces)) : [],[parsed,lineIndex,review]);
  const studyInput=useMemo(()=>review ? studyBoardInput(review,cursor,selected) : null,[review,cursor,selected]);
  const playedFork=forks.find(fork=>fork.ply===cursor);
  const upcomingFork=forks.find(fork=>fork.ply===cursor+1);
  const visibleFork=upcomingFork??playedFork??forks.find(fork=>fork.ply>cursor)??forks.at(-1);
  const boardArrows=useMemo(()=>upcomingFork?.choices.flatMap(({move,name,lineIndex},i)=>
    move?[{...move,name,lineIndex,number:i+1}]:[]),[upcomingFork]);
  const openFork=forks.find(fork=>fork.ply===forkSheetPly);
  const adjacentFork=openFork===playedFork?upcomingFork:openFork===upcomingFork?playedFork:undefined;
  // Keep the decoded record and playback cursor when only the viewing direction changes.
  const [recordSettings]=useState(game.settings);
  useEffect(()=>{
    const request=new AbortController();
    setReview(null); setRecord(null); setLocalCopy(false); setError(''); setCursor(0); stop();
    setParsed(null); setLineIndex(-1); setForkSheetPly(null);
    setSelected(null); setFeedback(''); setStudyOrigin(null); setConflict(false); setSaving(false);
    async function open() {
      const saved=await loadRecord(id);
      if(request.signal.aborted) return;
      const local=saved??liveStudy?.record;
      if(local) {
        const parsed=parseRecordText(local.body);
        const position=liveStudy ? {lineIndex:-1,ply:Math.min(liveStudy.ply,parsed.moves.length)} : getReviewPosition(parsed);
        setReview(restoreGameRecord(recordLine(parsed,position.lineIndex),recordSettings,'replay').restored);
        setLineIndex(position.lineIndex); setCursor(position.ply);
        setParsed(parsed);
        setRecord(local);
        setLocalCopy(!!saved);
        return;
      }
      if(source!=='selfplay' || !batch || !gameId) throw Error('未找到棋谱');
      const remote=await downloadSelfplayRecord(batch,gameId,number,recordSettings,request.signal);
      if(request.signal.aborted) return;
      setReview(remote.restored);
      setParsed(parseRecordText(remote.record.body));
      setRecord(remote.record);
    }
    open().catch(e=>{if(!request.signal.aborted)setError(e instanceof Error ? e.message : '读取棋谱失败');});
    return ()=>{request.abort();writing.current=null;};
  },[id,source,batch,gameId,number,recordSettings,retry,stop,liveStudy]);
  const position = review?.history[cursor] ?? review;
  const notice=useMemo(()=>review ? reviewCheckNotice(review,cursor) : null,[review,cursor]);
  const lastStep=review?.history[cursor-1];
  const replaySound=useMemo<{kind:MoveSound} | undefined>(()=>{
    if(!lastStep) return undefined;
    const {row,col}=lastStep.move.to;
    return {kind:notice==='将军' ? 'check' : lastStep.before[row][col] ? 'capture' : 'move'};
  },[lastStep,notice]);
  useGameAudio(false,game.settings.soundEffects,replaySound,notice==='绝杀');
  const notation=useMemo(()=>review?.history.map(({move:{from,to},before,turn})=>({turn,
    name:moveToString({fx:from.col,fy:from.row,tx:to.col,ty:to.row,piece:before[from.row][from.col]})}))??[],[review?.history]);
  function select(ply:number) {
    if(writing.current) return;
    setSelected(null); setFeedback(''); seek(ply);
  }
  function selectPage(next:ReviewPage) {
    if(next===page) return;
    stop(); setSelected(null); setFeedback(''); router.setParams({view:next});
  }
  function selectLine(index:number,ply?:number) {
    if(writing.current || !parsed || (index!==-1 && !lines?.[index])) return;
    stop(); setForkSheetPly(null);
    if(index===lineIndex) {
      if(ply!==undefined) select(ply);
      return;
    }
    try {
      const line=recordLine(parsed,index);
      const restored=restoreGameRecord(line,recordSettings,'replay').restored;
      setReview(restored); setLineIndex(index); setError('');
      select(ply ?? (index===-1 ? Math.min(lines?.[lineIndex]?.start??0,restored.history.length) : lines![index].start+1));
    } catch(e) { setError(e instanceof Error?e.message:'无法读取这条变着'); }
  }
  function showFork(ply:number) {
    if(writing.current) return;
    stop();
    setForkSheetPly(ply);
  }
  // Commit the tree and its displayed position together after the conditional write succeeds.
  async function persist(data:GameRecord,afterSave:()=>void,markRecent=false) {
    if(!record || writing.current || conflict) return false;
    const body=JSON.stringify(data);
    if(body.length>maxRecordChars) throw Error('棋谱超出保存容量');
    const saved={...record,body,saved:markRecent?Date.now():record.saved};
    const token=Symbol();
    writing.current=token;
    setSaving(true);
    try {
      // Editing a replay keeps its current folder, even if another screen removed the original folder.
      await saveRecord(localCopy ? {...saved,folderId:undefined} : saved,localCopy?record.body:null);
      if(writing.current!==token) return false;
      setRecord(saved); setParsed(data); setLocalCopy(true); afterSave();
      return true;
    } catch(e) {
      if(writing.current===token && e instanceof Error && 'code' in e && e.code==='RECORD_CHANGED') setConflict(true);
      throw e;
    } finally {if(writing.current===token) {writing.current=null;setSaving(false);}}
  }
  async function savePosition() {
    if(!parsed) return;
    stop(); setSelected(null);
    try {
      await persist({...parsed,reviewPosition:{lineIndex,ply:cursor}},()=>setFeedback('已保存棋局 · 第 '+cursor+' 手'),true);
    } catch(e) {setFeedback(e instanceof Error?e.message:'保存失败，请重试');}
  }
  async function deleteBranch(change:ReturnType<typeof deleteRecordVariation>) {
    const restored=restoreGameRecord(recordLine(change.record,change.lineIndex),recordSettings,'replay').restored;
    return persist(change.record,()=>{
      setReview(restored); setLineIndex(change.lineIndex); setCursor(change.ply);
      setForkSheetPly(null); setStudyOrigin(null); setSelected(null); setFeedback('已删除分支');
    });
  }
  async function studyPress(at:GridPoint,from?:GridPoint) {
    if(!studyInput || !parsed || !review || !position || !record || writing.current || conflict) return;
    stop();
    const action=from ? studyBoardInput(review,cursor,from).press(at) : studyInput.press(at);
    setFeedback(action.error??'');
    if(!action.move) {setSelected(action.selected);return;}
    try {
      const [,fx,fy,tx,ty]=action.move;
      const board=review.history[cursor]?.before??review.history[cursor-1]?.after??encode(position.pieces);
      const next=applyStudyMove(parsed,lineIndex,cursor,action.move,moveToString({fx,fy,tx,ty,piece:board[fy][fx]}));
      const origin=studyOrigin??{lineIndex,ply:cursor};
      if(next.record===parsed) {selectLine(next.lineIndex,next.ply);setStudyOrigin(origin);return;}
      const line=recordLine(next.record,next.lineIndex);
      const restored=advanceStudyReview(review,cursor,line);
      await persist(next.record,()=>{
        setStudyOrigin(origin); setReview(restored); setLineIndex(next.lineIndex); setCursor(next.ply); setSelected(null);
      });
    } catch(e) {
      setFeedback(e instanceof Error?e.message:'推演保存失败，请重试');
    }
  }
  function jumpVariation(target:{ply:number;lineIndex:number}) {
    const fork=forks.find(item=>item.ply===target.ply);
    if(fork && fork.ply!==cursor && fork.ply!==cursor+1) {
      select(fork.ply-1);
      return;
    }
    selectLine(target.lineIndex,target.ply);
  }
  async function saveNote(value:string) {
    if(!record || !review) return;
    if(writing.current) throw Error('正在保存推演，请稍后再试');
    const body=withRecordAnnotation(record.body,cursor,value,lineIndex);
    // A saved snapshot may still be the live game. Its continuation can
    // change after an undo, so copy notes only along the shared line.
    let alsoLive=false;
    if((game.id===record.id || liveStudy) && cursor<=game.length) {
      const live=parseRecordText(game.body), archived=recordLine(parseRecordText(record.body),lineIndex);
      alsoLive=live.setup===archived.setup && live.initialTurn===archived.initialTurn &&
        JSON.stringify(live.moves.slice(0,cursor))===JSON.stringify(archived.moves.slice(0,cursor));
    }
    const ok=await persist(parseRecordText(body),()=>{
      if(alsoLive) game.setAnnotation(cursor,value);
      setReview({...review,annotations:updatedAnnotations(review.annotations,cursor,value)});
    });
    if(!ok) throw Error('请重新载入棋谱后保存注解');
  }
  const best=analysis.result?.move;
  const isChart=page==='trend';
  const board=<View style={styles.boardShadow}><Board darkAppearance={palette.darkBoard} flipped={game.settings.flipped}
      maxWidth={isChart?boardWidth-18:boardWidth}
      variationArrows={page==='record' && !selected ? boardArrows : undefined}
      onSelectVariation={page==='record' && upcomingFork?index=>selectLine(index,upcomingFork.ply):undefined}
      prediction={page==='analysis' && showAnalysisArrow && !selected ? best : undefined}
      onPressPoint={isChart ? undefined : studyPress} showTargets={game.settings.showTargets!==false}
      state={position?{pieces:position.pieces,turn:position.turn,selected,legalTargets:studyInput?.legalTargets??[],lastMove:lastStep?.move}:undefined}/>
      {notice && <CheckNotice label={notice} key={lineIndex+':'+cursor+':'+notice}/>}</View>;
  return <View style={styles.screen}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel={home?'返回首页':liveStudy?'返回对局':fromReplay?'返回打谱':'返回棋谱列表'} style={styles.backLink}
        onPress={()=>{if(onReturn) onReturn(); else router.dismissTo(destination);}}>
        <AppIcon name="back" color={palette.accent} size={18}/><Text style={styles.buttonText}>{home?'首页':liveStudy?'对局':fromReplay?'打谱':'棋谱'}</Text>
      </Pressable>
      <Text numberOfLines={1} accessibilityRole="header" style={[styles.heading,styles.reviewHeading]}>{liveStudy?'打谱':record?.title??'棋谱复盘'}</Text>
      <Text style={styles.status}>{review ? `第 ${cursor} / ${review.history.length} 手` : ''}</Text>
      {review && <FlipBoardButton/>}
    </View>
    <View style={[styles.body,review && wide ? styles.columns : null]}>
    {review && position && <View style={styles.reviewBoard}>{board}
      {isChart && <AdvantageBar score={analysis.points[cursor]?.redScore} flipped={!!game.settings.flipped}/>}
    </View>}
    <View style={[styles.reviewPanel,wide && styles.reviewSidebar]}>
      {review && <ReviewTabs page={page} onSelect={selectPage}/>}
      {review && page==='record' && visibleFork && <ForkChoices fork={visibleFork} onPick={selectLine} onExpand={showFork}/>}
      {review && page==='record' && <View style={styles.playbackRow}>
        <PlaybackTool label={playing?'暂停':'自动播放'} disabled={!review.history.length} onPress={()=>{
          if(writing.current) return;
          setSelected(null); setFeedback(''); toggle();
        }}/>
        <PlaybackTool label="保存棋局" disabled={saving || conflict} onPress={savePosition}/>
        <MovePicker notation={notation} cursor={cursor} annotations={review.annotations} onOpen={stop} onPick={select}/>
        {!!lines?.length && <VariationPicker lines={lines} selected={lineIndex} onOpen={stop} onPick={selectLine}/>}
        <ReplayOptions onOpen={stop}>{close=> <>
          {record && <Text style={styles.recordTitle}>{record.title}</Text>}
          {(review.pgnHeaders?.Red || review.pgnHeaders?.Black) ? <Text style={styles.status}>
            {[review.pgnHeaders.Red && '红方 '+review.pgnHeaders.Red,review.pgnHeaders.Black && '黑方 '+review.pgnHeaders.Black,
              review.recordResult && review.recordResult!=='*' && resultLabel(review.recordResult)].filter(Boolean).join(' · ')}
          </Text> : null}
          {studyOrigin && <Button label="返回原谱" onPress={()=>{
            if(writing.current) return;
            selectLine(studyOrigin.lineIndex,studyOrigin.ply); setStudyOrigin(null); close();
          }}/>}
          {parsed && lineIndex>=0 && !conflict && <DeleteReviewBranch key={lineIndex} index={lineIndex} record={parsed} onDelete={deleteBranch} onDone={close}/>}
          {conflict && <Button label="重新载入最新棋谱" onPress={()=>{close();setRetry(v=>v+1);}}/>}
          {record && parsed && <PgnActions key={record.id+':'+lineIndex} record={record} parsed={parsed} lineIndex={lineIndex}/>}
          {replayOptions?.(close,lineIndex,cursor)}
        </>}</ReplayOptions>
      </View>}
      {review && page==='record' && <MoveAnnotation key={id+':'+lineIndex+':'+cursor} ply={cursor} name={notation[cursor-1]?.name}
        studyMessage={feedback || (selected?(position?.turn==='red'?'红方':'黑方')+'走棋 · 请选择落点':undefined)}
        note={review.annotations[cursor]??''} onEdit={stop} onSave={saveNote}/>}
      {review && page!=='record' && <ScrollView key={page} style={styles.analysisScroll} contentContainerStyle={styles.analysisContent}>
        {page==='trend' ? <TrendPanel points={analysis.points} cursor={cursor} length={review.history.length}
          mode={analysisMode} onModeChange={setAnalysisMode} onSelect={select} moveName={notation[cursor-1]?.name}
          error={analysis.error} onRetry={analysis.retry}/> :
          <SelfAnalysisPanel result={analysis.result} mode={analysisMode} onModeChange={setAnalysisMode}
            showHints={showAnalysisArrow} onShowHintsChange={setShowAnalysisArrow} busy={analysis.busy} error={analysis.error} onRetry={analysis.retry}
            onPlayMove={best && !saving && !conflict ? ()=>studyPress(best.to,best.from) : undefined}/>}
        {page==='analysis' && !!feedback && <Text accessibilityLiveRegion="polite" style={styles.status}>{feedback}</Text>}
        {(!!lines?.length || !!studyOrigin) && <View style={styles.analysisLine}>
          {!!lines?.length && <VariationPicker lines={lines} selected={lineIndex} onOpen={stop} onPick={selectLine}/>}
          {studyOrigin && <Button label="返回原谱" disabled={saving} onPress={()=>{
            selectLine(studyOrigin.lineIndex,studyOrigin.ply); setStudyOrigin(null);
          }}/>}
        </View>}
      </ScrollView>}
      {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
      {conflict && <Button label="重新载入最新棋谱" onPress={()=>setRetry(v=>v+1)}/>}
      {!record && !!error && <Button label="重新加载棋谱" onPress={()=>setRetry(v=>v+1)}/>}
      {!review && !error && <Text style={styles.status}>正在读取棋谱…</Text>}
    </View></View>
    {review && <View style={styles.bar}>
      <ReplayNavigation cursor={cursor} length={review.history.length} onSelect={select}
        onStepForward={upcomingFork?()=>showFork(upcomingFork.ply):undefined}
        onPreviousVariation={previous?()=>jumpVariation(previous):undefined}
        onNextVariation={next?()=>jumpVariation(next):undefined}/>
    </View>}
    {openFork && <ForkChoiceSheet fork={openFork} adjacent={adjacentFork} onPick={selectLine} onClose={()=>setForkSheetPly(null)}/>}
  </View>;
}
export function ReplayScreen() {
  useKeepAwake();
  const {game}=useSession();
  // GameLayout chooses the opening for a finished-game review and the last
  // move for a normal entry. Wait for that choice before capturing the line.
  return game.cursor===null ? null : <LiveReplay key={game.id} initialPly={game.cursor}/>;
}

function LiveReplay({initialPly}:{initialPly:number}) {
  const {game,setHold}=useSession();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [liveStudy]=useState<LiveStudy>(()=>{
    const snapshot=makeRecord(game);
    const {initialTurn,setup,moves}=parseRecordText(snapshot.body);
    const id=studyRecordId(snapshot.id,JSON.stringify([initialTurn,setup,moves]));
    return {record:{...snapshot,id,title:'推演 · '+snapshot.title},ply:initialPly};
  });
  const [studyImport,setStudyImport]=useState<{file:{name:string;data:ReturnType<typeof parseRecordText>};folders:RecordFolder[]}|null>(null);
  function leave() {if(router.canGoBack()) router.back(); else router.replace('/game');}
  async function importGame(previous:boolean,close:()=>void) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const text=previous?await AsyncStorage.getItem('xiangqi.saved-record.v1'):await readRecordFile();
      if (text===null) {
        if(previous) setMessage('本机还没有存档');
        return;
      }
      const data=parseRecordText(text);
      if(data.variations?.length) {
        const folders=await listFolders();
        const name=data.pgnHeaders?.Title || data.pgnHeaders?.Event || (previous?'旧存档':'导入棋谱');
        close();
        setStudyImport({file:{name,data},folders});
        return;
      }
      game.importRecord(text);
      setHold(false);
      close();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '棋谱操作失败');
    } finally { setBusy(false); }
  }
  return <>
    <RecordReview id={liveStudy.record.id} liveStudy={liveStudy} onReturn={leave} replayOptions={(close,lineIndex,ply)=><>
        {lineIndex===-1 && <Button label={ply<game.length?'从此续下（舍弃后续）':'继续对局'} onPress={()=>{
          close();game.continueHere(ply);setHold(false);router.dismissTo('/game');
        }}/>}
        <Button label="导入单局" disabled={busy} onPress={()=>importGame(false,close)}/>
        <SaveRecordButton label="保存实战对局"/><Button label="我的棋谱" onPress={()=>{close();router.push('/records');}}/>
        <Button label="读取旧存档" disabled={busy} onPress={()=>importGame(true,close)}/>
        {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
      </>}/>
    {studyImport && <RecordFolderDialog file={studyImport.file} folders={studyImport.folders} currentFolderId={null}
      settings={game.settings} onClose={()=>setStudyImport(null)} onDone={({recordId})=>{
        setStudyImport(null);
        if(recordId) router.push({pathname:'/records/[id]',params:{id:recordId,source:'replay'}});
      }}/>}
  </>;
}
export default function App() {
  const styles=useStyles();
  const {reviewFromStart,game,hold,setHold,dialog,setDialog,editing,setEditing}=useSession();
  const path=usePathname();
  const [menu,setMenu]=useState(false);
  const [menuAction,setMenuAction]=useState<'resign'|'restart'|null>(null);
  const [openResultId,setOpenResultId]=useState<string|null>(null);
  const showResult=path==='/game' && game.cursor===null && game.finished && !editing && !menu && !dialog &&
    openResultId===game.id;
  const [showSamples,setShowSamples]=useState(false);
  const [draft, setDraft] = useState<Settings>(game.settings);
  const [opening, setOpening] = useState<PieceColor>('red');
  const [side, setSide] = useState<PieceColor>('red');
  function undo() {
    if(!game.canUndo) return;
    setHold(game.undoReturnsToAI);
    game.undo();
  }
  function dismissResult() {
    setOpenResultId(null);
  }
  function reviewResult() {
    dismissResult();
    reviewFromStart();
  }
  function open(mode: 'new' | 'settings') {
    setDraft(mode === 'new' ? {...game.settings, moveTimeMs:5000} : game.settings);
    setSide(mode === 'new' ? opening : game.turn);
    setDialog(mode);
  }
  function confirm() {
    if (dialog === 'new') setOpening(side);
    game.apply(draft, side, dialog === 'new');
    setDialog(null);
    setHold(false);
  }
  return (
    <>
      {editing ? <SetupEditor initial={game.state.pieces} side={game.turn} onCancel={()=>setEditing(false)}
          onSave={(pieces,turn)=>{game.startSetup(pieces,turn);setEditing(false);setHold(false);}} /> :
      <BoardScreen bar={<>
        <BoardAction icon="menu" label="菜单" onPress={()=>{setMenuAction(null);setMenu(true);}}/>
        <BoardAction icon="sliders" label="设置" onPress={()=>{setMenuAction(null);open('settings');}}/>
        <BoardAction icon="undo" label="悔棋" disabled={!game.canUndo} onPress={undo}/>
        <BoardAction icon="book" label="打谱" onPress={()=>router.push('/replay')}/>
        <BoardAction icon="hint" label="提示" disabled={game.finished || game.settings[game.turn]==='ai'} onPress={game.requestHint}/>
      </>}>
          <View style={styles.gameInfo}><Text style={styles.recordTitle}>{game.settings.red===game.settings.black?(game.settings.red==='human'?'红黑双方轮流落子':'电脑自动行棋'):(game.settings.level===undefined?'AI':levels[game.settings.level]+' AI')+' · '+(game.settings.red==='human'?'你执红':'你执黑')}</Text>
            <Text style={styles.status}>第 {game.length} 手</Text></View>
          {game.finished && <View style={styles.actions}><SaveRecordButton key={game.id}/>
            <Button label="对局结果" onPress={()=>setOpenResultId(game.id)}/>
            <Button label="复盘本局" onPress={reviewFromStart}/></View>}
          {game.engineError && <Button label="重试 C++ 行棋" onPress={game.retry} />}
          {hold && <Button label="继续对局" onPress={()=>setHold(false)}/>}
          {game.engineError && <Text>{game.engineError}</Text>}
          {game.settings.candidatePanel && <>
            {game.liveEvaluation ? <Text>AI 搜索中　评分 {formatScore(game.liveEvaluation.score, game.turn)}　深度 {game.liveEvaluation.depth} 层</Text>
              : game.lastAI && <Text>{game.lastAI.sample.timing?.path === 'cpp' ? 'C++' : 'AI'} 上一步　{game.lastAI.name}　{game.lastAI.evaluation
                ? `评分 ${formatScore(game.lastAI.evaluation.score, game.lastAI.turn)}　${game.lastAI.sample.timing?.graph ? (game.lastAI.sample.timing.graph.distance === null ? '残局图和棋' : '距终局 ' + game.lastAI.sample.timing.graph.distance + ' 手') : '深度 ' + game.lastAI.evaluation.depth + ' 层'}`
                : game.lastAI.sample.timing?.book === 'chessdb-opening' ? '云库开局'
                : game.lastAI.sample.timing?.book === 'chessdb-endgame' ? '云库残局'
                : game.lastAI.sample.source === 'book' ? '开局谱' : game.lastAI.sample.source === 'forced' ? '唯一合法着' : '备用着法 · 暂无评分'}</Text>}
            <MoveAnalysis moves={game.candidates} turn={game.turn} finished={game.finished} />
          </>}
          {game.showHints && <View>
            <Text style={styles.label}>走法提示</Text>
            <Text>{game.hintText}</Text>
          </View>}
      </BoardScreen>}
      <DismissibleModal visible={menu || showResult} onClose={menu ? ()=>setMenu(false) : dismissResult} backdropStyle={styles.backdrop}>
        {showResult && <View accessibilityViewIsModal style={styles.card}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.heading}>对局结束</Text>
            <Button label="查看棋盘" onPress={dismissResult}/>
          </View>
          <ScrollView style={styles.settingsScroll} contentContainerStyle={styles.form}>
            <Text style={styles.recordTitle}>{game.status}</Text>
            <Text style={styles.status}>共 {game.length} 手{game.started && game.updated ? ' · 用时 '+durationText(game.updated-game.started) : ''}</Text>
            {game.canUndo && <Primary label="悔棋重走" onPress={undo}/>}
            <Button label="复盘本局" onPress={reviewResult}/>
            <Button label="再来一局" onPress={()=>{game.apply(game.settings,'red',true);setHold(false);}}/>
          </ScrollView>
        </View>}
        {menu && <View style={styles.card}><ScrollView contentContainerStyle={styles.form}>
          <Text style={styles.heading}>对局菜单</Text>
          {menuAction ? <>
            <Text>{menuAction==='resign'?'确定认输并结束本局吗？':'确定重新开始本局吗？'}</Text>
            <Button label="取消" onPress={()=>setMenuAction(null)}/>
            <Primary label={menuAction==='resign'?'确认认输':'确认重开'} onPress={()=>{
              if(menuAction==='resign') game.resign(game.settings.red===game.settings.black?game.turn:game.settings.red==='human'?'red':'black');
              else {game.apply(game.settings,'red',true);setHold(false);}
              setMenu(false);setMenuAction(null);
            }}/>
          </> : <>
          <Button label="保存并返回首页" onPress={()=>{setMenu(false);router.replace('/');}}/>
          {!game.finished && <Button label="认输" onPress={()=>setMenuAction('resign')}/>}
          <SaveRecordButton label="保存对局"/>
          <Button label="我的棋谱" onPress={()=>{setMenu(false);router.push('/records');}}/>
          <Button label="开始新局" onPress={()=>{setMenu(false);open('new');}}/>
          <Button label="重开本局" onPress={()=>setMenuAction('restart')}/>
          <Button label="摆设棋局" onPress={()=>{setMenu(false);setEditing(true);}}/>
          <Button label="关闭" onPress={()=>setMenu(false)}/></>}
        </ScrollView></View>}
      </DismissibleModal>
      <DismissibleModal visible={!!dialog} onClose={()=>setDialog(null)} backdropStyle={styles.backdrop}>
          <View style={styles.card}>
          <ScrollView style={styles.settingsScroll} contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={styles.heading}>{dialog === 'new' ? '开始新局' : '对局设置'}</Text>
            {(['red', 'black'] as const).map(color =>
              <Choice key={color} label={color === 'red' ? '红方' : '黑方'} options={['玩家', 'AI 电脑']}
                value={draft[color] === 'human'} change={human => setDraft({ ...draft, [color]: human ? 'human' : 'ai' })} />)}
            <Choice label={dialog === 'new' ? '先手方' : '行棋方'} options={['红方', '黑方']}
              value={side === 'red'} change={red => setSide(red ? 'red' : 'black')} />
            <Choice label="预测箭头" options={['开','关']} value={draft.predictionArrow}
              change={predictionArrow=>setDraft({...draft,predictionArrow})}/>
            <Choice label="候选着法面板" options={['开','关']} value={draft.candidatePanel}
              change={candidatePanel=>setDraft({...draft,candidatePanel})}/>
            <Choice label="走法提示" options={['开', '关']} value={draft.hints}
              change={hints => setDraft({ ...draft, hints })} />
            {draft.red!==draft.black && <PonderSetting enabled={draft.ponder===true}
              change={ponder=>setDraft(current=>({...current,ponder}))}/>}
            {dialog === 'settings' && <>
              <CloudBookSettings settings={draft} change={patch=>setDraft(current=>({...current,...patch}))}/>
              <Choice label="背景音乐" options={['开', '关']} value={draft.music}
                change={music => setDraft({ ...draft, music })} />
              <Choice label="行棋音效" options={['开', '关']} value={draft.soundEffects}
                change={soundEffects => setDraft({ ...draft, soundEffects })} />
            </>}
            {usesCpp && <View style={styles.row}><Text style={styles.label}>搜索线程</Text>
              {(['auto', 1, 2, 4] as const).map(n => <Pressable key={n} accessibilityRole="radio"
                accessibilityState={{checked:draft.cppThreads === n}} onPress={() => setDraft({...draft, cppThreads:n})}
                style={[styles.option, draft.cppThreads === n && styles.active]}>
                <Text style={draft.cppThreads === n && styles.activeText}>{n === 'auto' ? '自动' : n + ' 线程'}</Text>
              </Pressable>)}
            </View>}
            {usesCpp && <TimeSetting value={draft.moveTimeMs} change={moveTimeMs=>setDraft({...draft,moveTimeMs})}/>}
            {dialog === 'settings' && <View>
              <Text style={styles.heading}>AI 性能采样（{game.samples.length}/30）</Text>
              <Text>记录最近的 AI 搜索和备用着法。整步耗时从本次思考开始计至提交落子。</Text>
              {game.samples.length > 0 && <Text selectable>{sampleSummary(game.samples)}</Text>}
              {game.samples.length > 0 && <Button label={showSamples ? '收起采样数据' : '查看采样数据'} onPress={() => setShowSamples(!showSamples)} />}
              {showSamples && <Text selectable>{JSON.stringify(game.samples)}</Text>}
              {game.samples.map((s, i) => <Text selectable key={i}>
                {s.ply}. {s.name}　{s.timing?.path ?? '未知路径'}{s.timing?.workers ? ' ×' + s.timing.workers : ''}　{s.timing?.graph ? `残局图 · ${s.timing.graph.positions} 局面 · ${s.timing.graph.cached ? '复用' : '首次求解'}` : `${s.depth} 层`}　预算 {s.timing?.budget ?? '—'} ms　搜索 {s.timing?.searchMs ?? '—'} ms　整步 {s.totalMs} ms{s.timing?.ponderMs !== undefined ? `　采用预搜 · ${s.timing.ponderMs} ms` : ''}{s.source === 'backup' ? '（备用）' : ''}
              </Text>)}
            </View>}
          </ScrollView>
          <View style={styles.dialogFooter}>
            <Pressable accessibilityRole="button" style={styles.cancelButton} onPress={()=>setDialog(null)}>
              <Text style={styles.cancelText}>取消</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={styles.confirmButton} onPress={confirm}>
              <Text style={styles.confirmText}>确定</Text>
            </Pressable>
          </View>
          </View>
      </DismissibleModal>
    </>
  );
}

function createStyles(p:AppAppearance) {
  return StyleSheet.create({
    screen:{flex:1,backgroundColor:p.bg},
    root:{flex:1,backgroundColor:p.bg},
    pageContent:{width:'100%',maxWidth:640,alignSelf:'center',paddingHorizontal:20,paddingTop:14,paddingBottom:36,gap:14},
    largeTitleRow:{minHeight:59,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
    largeTitle:{fontSize:33,lineHeight:42,fontWeight:'700',letterSpacing:-1.2,color:p.text},
    libraryTitle:{width:'100%',maxWidth:640,alignSelf:'center',paddingHorizontal:20,paddingTop:14,minHeight:79,
      flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
    libraryTabs:{width:'92%',maxWidth:608,alignSelf:'center',flexDirection:'row',padding:3,marginBottom:8,borderRadius:14,backgroundColor:p.secondarySurface},
    libraryTab:{flex:1,minHeight:44,alignItems:'center',justifyContent:'center',borderRadius:11}, libraryTabActive:{backgroundColor:p.surface},
    librarySections:{gap:8},
    folderRow:{minHeight:52,paddingHorizontal:16,paddingVertical:8,flexDirection:'row',alignItems:'center',gap:12,
      borderBottomWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    folderName:{flex:1,fontSize:16,color:p.text},folderBack:{alignSelf:'flex-start',minHeight:44,flexDirection:'row',alignItems:'center',gap:4},
    header:{minHeight:54,paddingHorizontal:16,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
    heading:{fontSize:21,fontWeight:'700',letterSpacing:-0.5,color:p.text},
    sectionTitle:{fontSize:17,fontWeight:'600',color:p.text,marginTop:6},
    status:{flexShrink:1,fontSize:14,color:p.secondaryText},
    navItem:{flex:1,minHeight:54,gap:3,alignItems:'center',justifyContent:'center'},
    tabLabel:{fontSize:12,color:p.secondaryText}, selectedTab:{fontWeight:'600',color:p.accent},
    body:{flex:1,minHeight:0,alignItems:'center',gap:10},
    columns:{flexDirection:'row',justifyContent:'center',alignItems:'flex-start'},
    details:{flex:1,width:'100%',maxWidth:640,minHeight:0},
    detailsContent:{paddingHorizontal:16,paddingTop:8,paddingBottom:20,gap:10}, sidebar:{maxWidth:300},
    bar:{minHeight:56,flexDirection:'row',alignItems:'center',justifyContent:'space-around',
      borderTopWidth:StyleSheet.hairlineWidth,borderColor:p.separator,backgroundColor:p.surface},
    actions:{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:6},
    button:{minHeight:44,paddingHorizontal:12,borderRadius:11,justifyContent:'center',backgroundColor:p.surface},
    buttonText:{fontSize:16,fontWeight:'500',color:p.accent},
    saveAction:{minHeight:48,paddingHorizontal:18,borderRadius:13,alignItems:'center',justifyContent:'center',backgroundColor:p.accent},
    recordGroup:{borderRadius:15,overflow:'hidden',backgroundColor:p.surface},
    gameInfo:{minHeight:54,borderRadius:14,backgroundColor:p.surface,paddingHorizontal:16,gap:8,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
    recordRow:{minHeight:70,flexDirection:'row',alignItems:'center',gap:12,paddingHorizontal:16,paddingVertical:12,backgroundColor:p.surface},
    recordSummary:{flex:1,gap:5}, recordTitle:{fontSize:17,fontWeight:'600',color:p.text},
    recordDate:{fontSize:13,lineHeight:18,color:p.secondaryText},
    reviewHeading:{flex:1,minWidth:0},
    reviewTabs:{flexDirection:'row',backgroundColor:p.secondarySurface,padding:3,borderRadius:12,flexShrink:0},
    reviewTab:{flex:1,minHeight:44,justifyContent:'center',alignItems:'center',borderRadius:9},
    reviewBoard:{flexDirection:'row',alignItems:'stretch',gap:6},
    advantageBar:{width:12,borderRadius:6,overflow:'hidden',borderWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    advantageUnknown:{backgroundColor:p.secondarySurface},
    advantageBlack:{backgroundColor:p.dark?'#424551':'#454550'},advantageRed:{backgroundColor:p.dark?'#DD806F':'#B75343'},
    analysisScroll:{flex:1,minHeight:0},analysisContent:{gap:8,paddingBottom:8},
    analysisLine:{flexDirection:'row',alignItems:'center',gap:8},
    reviewPanel:{flex:1,width:'100%',maxWidth:640,minHeight:0,alignSelf:'center',paddingHorizontal:12,paddingBottom:8,gap:6},
    reviewSidebar:{maxWidth:300,alignSelf:'stretch'},
    forkRow:{flexDirection:'row',alignItems:'stretch',gap:4,flexShrink:0},
    forkLabel:{minWidth:44,minHeight:46,alignItems:'center',justifyContent:'center'},
    forkScroll:{flex:1,minWidth:0},
    forkOptions:{flexGrow:1,gap:3},
    forkChoice:{flexGrow:1,minWidth:59,minHeight:46,paddingHorizontal:2,alignItems:'center',justifyContent:'center',borderRadius:9,backgroundColor:p.surface},
    forkCaption:{fontSize:12,lineHeight:16,color:p.secondaryText},
    forkName:{fontSize:14,lineHeight:20,fontWeight:'600',color:p.text},
    forkSelected:{backgroundColor:p.tint},
    forkSelectedText:{color:p.accent,fontWeight:'700'},
    forkSheetChoice:{minHeight:48,flexDirection:'row',alignItems:'center',gap:12,paddingHorizontal:12,marginTop:4,borderRadius:9},
    playbackRow:{flexDirection:'row',alignItems:'stretch',flexShrink:0,gap:4},
    playbackTool:{flex:1,minWidth:0,minHeight:44,alignItems:'center',justifyContent:'center',borderRadius:10,backgroundColor:p.surface},
    playbackToolText:{color:p.accent,fontSize:15,fontWeight:'500'},
    noteCard:{flex:1,minHeight:0,borderRadius:14,paddingHorizontal:12,paddingVertical:4,backgroundColor:p.surface,overflow:'hidden'},
    noteScroll:{flex:1,minHeight:0},
    noteTitle:{flex:1,minWidth:0},
    notePlaceholder:{fontSize:15,lineHeight:23,color:p.secondaryText},
    noteHeading:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
    moveChoice:{flexDirection:'row',alignItems:'center',gap:16,paddingHorizontal:20,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    variationChoice:{minHeight:48,flexDirection:'column',alignItems:'flex-start',justifyContent:'center',gap:2,paddingVertical:6},
    noteText:{fontSize:16,lineHeight:23,color:p.text,paddingBottom:8},
    noteInput:{minHeight:100,maxHeight:170,fontSize:16,lineHeight:23,textAlignVertical:'top',padding:12,borderRadius:12,color:p.text,backgroundColor:p.secondarySurface},
    pressed:{opacity:0.72},disabled:{opacity:0.44},backdrop:{flex:1,backgroundColor:p.backdrop,justifyContent:'flex-end',alignItems:'center'},
    card:{width:'100%',maxWidth:520,maxHeight:'90%',backgroundColor:p.surface,borderTopLeftRadius:22,borderTopRightRadius:22,overflow:'hidden'},
    settingsScroll:{flexGrow:0,flexShrink:1,minHeight:0},form:{paddingHorizontal:20,paddingVertical:18,gap:12},
    dialogFooter:{flexDirection:'row',flexShrink:0,gap:12,padding:16,borderTopWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    cancelButton:{flex:1,minHeight:48,alignItems:'center',justifyContent:'center',borderRadius:12,backgroundColor:p.secondarySurface},
    confirmButton:{flex:1,minHeight:48,alignItems:'center',justifyContent:'center',borderRadius:12,backgroundColor:p.accent},
    cancelText:{fontSize:16,fontWeight:'600',color:p.text},confirmText:{fontSize:16,fontWeight:'600',color:p.onAccent},
    row:{minHeight:48,flexDirection:'row',alignItems:'center',gap:6},label:{flex:1,fontSize:15,fontWeight:'500',color:p.text},
    option:{minHeight:44,minWidth:50,paddingHorizontal:10,justifyContent:'center',alignItems:'center',borderRadius:10,backgroundColor:p.secondarySurface},
    settingBlock:{gap:8},options:{flexDirection:'row',flexWrap:'wrap',gap:8},
    timeField:{minHeight:48,flexDirection:'row',alignItems:'center',gap:8},
    timeInput:{minWidth:74,minHeight:44,paddingHorizontal:12,borderRadius:10,backgroundColor:p.secondarySurface,
      fontSize:16,color:p.text},
    secondaryLabel:{fontSize:14,color:p.secondaryText},
    active:{backgroundColor:p.accent},activeText:{fontWeight:'600',color:p.onAccent},
    group:{backgroundColor:p.surface,borderRadius:17,paddingHorizontal:16,overflow:'hidden'},
    infoRow:{minHeight:48,flexDirection:'row',alignItems:'center',justifyContent:'space-between',borderTopWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    settingRow:{minHeight:57,flexDirection:'row',alignItems:'center',gap:12,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    settingLabel:{flex:1,fontSize:16}, identity:{flexDirection:'row',alignItems:'center',gap:14,backgroundColor:p.surface,borderRadius:18,padding:16},
    avatar:{width:52,height:52,borderRadius:26,alignItems:'center',justifyContent:'center',backgroundColor:p.tint},
    scoreRow:{flexDirection:'row',paddingVertical:16},score:{flex:1,alignItems:'center',gap:4},
    scoreValue:{fontSize:28,fontWeight:'600',fontVariant:['tabular-nums']},
    iconButton:{width:44,height:44,alignItems:'center',justifyContent:'center',borderRadius:22,backgroundColor:p.surface},
    backLink:{alignSelf:'flex-start',minHeight:44,flexDirection:'row',alignItems:'center',gap:2},
    boardShadow:{backgroundColor:p.darkBoard?p.bg:COLORS.board,shadowColor:p.darkBoard?p.bg:'#4A4A44',shadowOpacity:0.22,shadowRadius:14,shadowOffset:{width:0,height:8},elevation:8},
  });
}
const dayStyles=createStyles(lightAppearance);
const nightStyles=createStyles(darkAppearance);
function useStyles(){return useAppearance().dark?nightStyles:dayStyles;}
