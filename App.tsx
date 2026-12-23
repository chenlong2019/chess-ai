import { StatusBar } from 'expo-status-bar';
import { copyText } from './src/xiangqi/clipboard';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Redirect, router, Stack, useFocusEffect, usePathname, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, FlatList, Image, Platform, Pressable, ScrollView, StyleSheet, Switch, Text as NativeText, TextInput, type TextProps, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usesCpp, usesPikafish } from './src/xiangqi/analysisClient';
import { analysisEngineLabels, analysisEngineName, availableAnalysisEngines, type AnalysisEngine } from './src/xiangqi/analysisEngine';
import { engineLabels, gameEngine, searchLabel, swapEngines, tableResultText, usesOpeningBooks, type EngineSettings } from './src/xiangqi/gameEngine';
import { advanceStudyReview, readGameRecord, restoreGameRecord, reviewCheckNotice, useGame, type Settings } from './src/xiangqi/useGame';
import { defaultAILevel, editMoveTime, effectiveMoveTimeMs, levelMoveTimesMs, moveTimePresets, newGameMoveTime, sampleSummary, selectedMoveTime, type MoveTimeDraft } from './src/xiangqi/moveTime';
import { deleteFolder, listFolders, listRecords, loadRecord, saveRecord, deleteRecord, deleteRecords, insertRecordIfAbsent } from './src/xiangqi/recordLibrary';
import { AI_RECORD_TITLE, type RecordFolder, type RecordSummary, type SavedRecord } from './src/xiangqi/recordLibrary.types';
import { moveToString } from './src/xiangqi/engine/chess-ai';
import type { GridPoint, PieceColor } from './src/xiangqi/types';
import { encode } from './src/xiangqi/setup';
import { SetupEditor } from './src/xiangqi/SetupEditor';
import { CheckNotice } from './src/xiangqi/render/CheckNotice';
import { CommentaryPanel, CommentaryToggle } from './src/xiangqi/render/Commentary';
import { Board } from './src/xiangqi/render/BoardSurface';
import { BoardWorkspace } from './src/xiangqi/render/BoardWorkspace';
import { useFullscreenBoard } from './src/xiangqi/render/useFullscreenBoard';
import { Sheet } from './src/xiangqi/render/Sheet';
import { useWindowLayout } from './src/xiangqi/windowLayout';
import { getPieceImage } from './src/xiangqi/render/PieceLayer';
import { MoveAnalysis, formatScore } from './src/xiangqi/render/MoveAnalysis';
import { COLORS } from './src/xiangqi/theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { pickLibraryFile, readRecordFile, writeRecordFile } from './src/xiangqi/recordFile';
import type { RecordFileInput } from './src/xiangqi/recordFileInput';
import { RecordFolderDialog, type LibraryImportResult } from './src/xiangqi/RecordFolderDialog';
import { RecordCheck } from './src/xiangqi/RecordCheck';
import { RecordList } from './src/xiangqi/RecordList';
import { applyStudyMove, deleteRecordVariation, exportPgn, getReviewPosition, maxRecordChars, mergeStudySnapshot, parseRecordText, recordLine, updatedAnnotations, withRecordAnnotation, type GameRecord } from './src/xiangqi/recordFormat';
import { studyBoardInput } from './src/xiangqi/studyInput';
import { variationForks, variationNeighbors } from './src/xiangqi/recordNavigation';
import { ReplayJumpMenu, ReplayNavigation, useReplayPlayback } from './src/xiangqi/ReplayNavigation';
import { DeleteReviewBranch, ReviewMenu, ReviewPagePicker, VariationPicker } from './src/xiangqi/ReviewMenu';
import { ReplayNote, notePreviewHeight } from './src/xiangqi/ReplayNote';
import { useReviewAnalysis, type ReviewPage } from './src/xiangqi/useReviewAnalysis';
import type { ReviewAnalysisMode } from './src/xiangqi/reviewAnalysis';
import { TrendReport } from './src/xiangqi/render/TrendReport';
import { RecordInfoSheet } from './src/xiangqi/render/RecordInfoSheet';
import { PasswordEditorSheet, ProfileEditorSheet } from './src/xiangqi/render/AccountEditor';
import { reviewTrendMove } from './src/xiangqi/trendMove';
import { SelfAnalysisPanel, TrendPanel, TrendTimePicker } from './src/xiangqi/render/ReviewAnalysisPanels';
import { SoundEffectsContext, useGameAudio, type MoveSound } from './src/xiangqi/useGameAudio';
import { downloadSelfplayRecord, selfplayRecordId } from './src/xiangqi/selfplayRecords';
import { resultLabel } from './src/xiangqi/selfplayLibrary';
import { SelfplayArchive } from './src/xiangqi/SelfplayArchive';
import { useKeepAwake } from 'expo-keep-awake';

import { ColorModeContext, darkAppearance, lightAppearance, useAppearance, type AppAppearance, type ColorMode } from './src/xiangqi/appearance';
import { AppIcon } from './src/xiangqi/AppIcon';
import { Navigation } from './src/xiangqi/MainNavigation';
import { useAdminUsername, useAppAccess, WebAccountContext } from './src/admin/AppAccess';
import { localEndgame } from './src/xiangqi/endgame/builtin';
import { PracticeScreen } from './src/xiangqi/endgame/PracticeScreen';
import { accountOrigin, signOutAccount } from './src/xiangqi/account';
import { toAccountProfile, type AccountInfo, type AccountProfile } from './src/xiangqi/account.types';
import { useAuthGate } from './src/xiangqi/useAuth';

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

function IconAction({ label, icon, onPress, disabled=false, busy=false, danger=false }: {
  label: string; icon: ComponentProps<typeof AppIcon>['name']; onPress: () => void;
  disabled?: boolean; busy?: boolean; danger?: boolean;
}) {
  const styles=useStyles();
  const colors=useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={label}
    disabled={disabled} accessibilityState={{ disabled, busy }}
    onPress={onPress} style={({pressed})=>[styles.iconButton, pressed && styles.pressed, disabled && styles.disabled]}>
    <AppIcon name={icon} size={21} color={danger ? colors.danger : colors.accent}/>
  </Pressable>;
}

function recordDateLabel(saved: number) {
  if (!Number.isFinite(saved)) return '';
  const date=new Date(saved), now=new Date(), pad=(value:number)=>String(value).padStart(2,'0');
  const sameDay=(a:Date,b:Date)=>a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate();
  if(sameDay(date,now)) return `今天 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const yesterday=new Date(now.getFullYear(),now.getMonth(),now.getDate()-1);
  if(sameDay(date,yesterday)) return `昨天 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${date.getFullYear()}/${pad(date.getMonth()+1)}/${pad(date.getDate())}`;
}

function recordResultTone(result: RecordSummary['result'], colors: AppAppearance) {
  if(result==='胜利') return { foreground: colors.switchOn, background: colors.dark ? '#153629' : '#EAF7EE' };
  if(result==='失败') return { foreground: colors.danger, background: colors.dark ? '#3A1D22' : '#FFF1F0' };
  if(result==='和棋') return { foreground: colors.accent, background: colors.tint };
  return { foreground: colors.secondaryText, background: colors.secondarySurface };
}

function LibraryFilter({ label, count, selected, press }: { label:string; count:number; selected:boolean; press:()=>void }) {
  const styles=useStyles();
  const colors=useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected}}
    onPress={press} style={({pressed})=>[styles.filterChip,
      {backgroundColor:selected?colors.accent:colors.surface,borderColor:selected?colors.accent:colors.separator},pressed&&styles.pressed]}>
    <Text style={[styles.filterChipLabel,{color:selected?colors.onAccent:colors.text}]}>{label}</Text>
    <Text style={[styles.filterChipCount,{color:selected?colors.onAccent:colors.secondaryText}]}>{count}</Text>
  </Pressable>;
}

function CountBadge({ count }: { count:number }) {
  const styles=useStyles();
  const colors=useAppearance();
  return <View style={[styles.countBadge,{backgroundColor:colors.secondarySurface}]}>
    <Text style={[styles.countBadgeText,{color:colors.secondaryText}]}>{count}</Text>
  </View>;
}

function LibraryEmpty({ icon, title, detail, busy=false }: {
  icon: ComponentProps<typeof AppIcon>['name']; title:string; detail?:string; busy?:boolean;
}) {
  const styles=useStyles();
  const colors=useAppearance();
  return <View style={[styles.libraryEmpty,{backgroundColor:colors.surface,borderColor:colors.separator}]}>
    <View style={[styles.libraryEmptyIcon,{backgroundColor:colors.tint}]}>
      {busy ? <ActivityIndicator color={colors.accent}/> : <AppIcon name={icon} size={25} color={colors.accent}/>}
    </View>
    <Text style={[styles.libraryEmptyTitle,{color:colors.text}]}>{title}</Text>
    {!!detail && <Text style={[styles.libraryEmptyDetail,{color:colors.secondaryText}]}>{detail}</Text>}
  </View>;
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
  const path=usePathname();
  // The web console has a separate login. Native access follows the signed-in account.
  const publicRoute=path==='/login' || path==='/register' || path==='/rooms/lan' ||
    path==='/docs' || path.startsWith('/docs/') || (Platform.OS==='web' && path==='/admin');
  const auth=useAuthGate(path,!publicRoute);
  const [dialog,setDialog]=useState<Session['dialog']>(null);
  const [hold,setHold]=useState(false);
  const [editing,setEditing]=useState(false);
  const game=useGame(!!dialog || hold || editing || path!=='/game' || (!publicRoute && auth.state!=='authenticated'), localEndgame);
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
  if(!publicRoute && auth.state!=='authenticated') return null;
  return <SessionContext.Provider value={{reviewFromStart,game,hold,setHold,dialog,setDialog,editing,setEditing}}>
    <ColorModeContext.Provider value={game.settings.colorMode ?? 'system'}>
      <SoundEffectsContext.Provider value={game.settings.soundEffects}>
        <WebAccountContext.Provider value={auth.account}>
          <AppShell archiveError={archiveError}/>
        </WebAccountContext.Provider>
      </SoundEffectsContext.Provider>
    </ColorModeContext.Provider>
  </SessionContext.Provider>;
}

function AppShell({archiveError}:{archiveError:string}) {
  const styles=useStyles();
  const palette=useAppearance();
  const game=useSession().game;
  return <TextColorContext.Provider value={palette.text}><SafeAreaView style={styles.root}>
    <StatusBar style={palette.dark ? "light" : "dark"}/>
    {!!(game.storageError || archiveError) && <Text>{game.storageError || archiveError}</Text>}
    {game.ready ? <Stack
      screenOptions={{headerShown:false, fullScreenGestureEnabled:Platform.OS==='ios', animation:'slide_from_right'}}>
      <Stack.Screen name="index" options={{gestureEnabled:false, animation:'none'}}/>
      <Stack.Screen name="jieqi" options={{gestureEnabled:false, animation:'none'}}/>
      <Stack.Screen name="records" options={{gestureEnabled:false, animation:'none'}}/>
      <Stack.Screen name="profile" options={{gestureEnabled:false, animation:'none'}}/>
      <Stack.Screen name="admin" options={{gestureEnabled:false, animation:'none'}}/>
      <Stack.Screen name="rooms/index" options={{animation:'slide_from_right'}}/>
      <Stack.Screen name="rooms/[mode]" options={{animation:'slide_from_right'}}/>
    </Stack> : <Text>正在恢复对局…</Text>}
  </SafeAreaView></TextColorContext.Provider>;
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
function BoardScreen({children,bar,display}:{children:ReactNode;bar:ReactNode;display:ReturnType<typeof useFullscreenBoard>}) {
  // Browsers may decline or still be acquiring the lock when a player returns to a study.
  useKeepAwake(undefined,{suppressDeactivateWarnings:Platform.OS==='web'});
  const styles=useStyles();
  const palette=useAppearance();
  const {game,hold}=useSession();
  const fromEndgame=useLocalSearchParams<{from?:string}>().from==='endgame';
  const layout=useWindowLayout();
  const {roomy,split}=layout;
  const notice=game.finished && game.checkNotice==='将军' ? null : game.checkNotice;
  const title=game.settings.red===game.settings.black ? (game.settings.red==='human'?'双人对弈':'AI 自弈') : '人机对弈';
  const status=hold?'已暂停':game.engineError?`${engineLabels[game.engine]} 引擎不可用`:game.status;
  const headerWidth=split ? layout.railWidth : layout.width - (roomy ? 48 : 32);
  const compactTitle=headerWidth < 410 * layout.fontScale;
  const narrowTitle=headerWidth < 280 * layout.fontScale;
  const header=<View style={[styles.header,roomy && styles.tabletHeader,split && styles.railHeader,narrowTitle && {gap:4}]}>
    <Pressable accessibilityRole="button" accessibilityLabel={fromEndgame?'返回残局练习':'首页'} style={styles.iconButton}
      onPress={()=>fromEndgame ? router.canGoBack() ? router.back() : router.replace('/endgames') : router.replace('/')}><AppIcon name="back" color={palette.accent}/></Pressable>
    <View style={[styles.boardTitle,(split || compactTitle) && styles.stackedTitle]}>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.heading,narrowTitle && {fontSize:18}]}>{title}</Text>
      <Text numberOfLines={split ? 2 : 1} style={[styles.status,roomy && styles.tabletStatus]}>{status}{roomy && ` · 第 ${game.length} 手`}</Text>
    </View>
    <CommentaryToggle enabled={game.settings.commentary === true} compact={compactTitle} onPress={game.toggleCommentary}/>
    <FlipBoardButton/>
  </View>;
  const showAnalysis=game.showCandidatePanel || game.showHints;
  // Keep the board still when a hint appears or the turn changes.
  const minPanelHeight=roomy ? (game.settings.candidatePanel ? 320 : 176) : 100;
  const playerInfo=game.settings.red===game.settings.black
    ? (game.settings.red==='human'?'红黑双方轮流落子':engineMatchLabel(game.settings))
    : (game.settings.level===undefined?'AI':levels[game.settings.level]+' AI')+' · '+
      (game.settings.red==='human'?'你执红':'你执黑')+(game.engine==='auto'?'':' · '+engineLabels[game.engine]);
  const fullscreenControls=display.fullscreen ? {
    back:<Pressable accessibilityRole="button" accessibilityLabel="返回" accessibilityHint="退出全屏棋盘，返回对局"
      onPress={display.exit} style={({pressed})=>[styles.iconButton,pressed && styles.pressed]}>
      <AppIcon name="back" color={palette.accent}/>
    </Pressable>,
    status:<View style={styles.turnIndicator}>
      {!game.finished && <View style={[styles.turnDot,{backgroundColor:game.turn==='red'?palette.danger:palette.text}]}/>}
      <Text accessibilityLiveRegion="polite" numberOfLines={2} style={styles.turnText}>{status}</Text>
    </View>,
  } : undefined;
  return <View onAccessibilityEscape={display.fullscreen ? display.exit : undefined} style={styles.screen}>
    <Stack.Screen options={{gestureEnabled:!display.fullscreen}}/>
    {display.fullscreen && <StatusBar hidden/>}
    <BoardWorkspace layout={layout} header={header} minPanelHeight={minPanelHeight} fullscreenControls={fullscreenControls}
      footer={<View style={[styles.bar,split && styles.railBar]}>{bar}</View>}
      panel={height=><ScrollView style={styles.panelScroll} contentContainerStyle={[
        styles.detailsContent, roomy && styles.tabletContent, split && styles.railContent,
      ]}>
        {roomy && <MatchPlayers stacked={split}/>}
        {game.commentary && <CommentaryPanel content={game.commentary}/>}
        {!roomy && <View style={styles.gameInfo}>
          <Text style={[styles.recordTitle,{flexShrink:1}]}>{playerInfo}</Text>
          <Text style={styles.status}>第 {game.length} 手</Text></View>}
        {children}
        {roomy && game.length>0 && <RecentMoves compact={!split} limit={split ? (showAnalysis ? 6 : 12) : height>260 ? 8 : 4}/>}
      </ScrollView>}>
      {boardWidth=><View style={styles.boardShadow}>
        <Board darkAppearance={palette.darkBoard} flipped={game.settings.flipped} showTargets={game.settings.showTargets!==false} prediction={game.prediction} state={game.state} maxWidth={boardWidth} onPressPoint={game.press}/>
        {notice && <CheckNotice label={notice} key={game.id+notice+game.turn+(game.cursor??game.length)}/>}
      </View>}
    </BoardWorkspace>
  </View>;
}
const levels = ['入门','初级','中级','高级','大师'];
const colorModes: [ColorMode, string][] = [['system','跟随App'],['light','浅色'],['dark','深色']];

function MatchPlayers({stacked}:{stacked:boolean}) {
  const {game}=useSession();
  const {settings}=game;
  const styles=useStyles();
  const palette=useAppearance();
  return <View style={[styles.players,stacked && {flexDirection:'column',alignItems:'stretch'}]}>
    {(['red','black'] as const).map(color=>{
      const ai=settings[color]==='ai';
      const engine=color==='red' ? settings.redEngine : settings.blackEngine;
      const name=ai ? (settings.level===undefined || settings.red===settings.black ? 'AI' : levels[settings.level]+' AI') : settings.red===settings.black ? '玩家' : '你';
      return <View key={color} style={[styles.player,!stacked && {flex:1},!game.finished && game.turn===color && styles.highlight]}>
        <Image accessible={false} source={getPieceImage(color,'king',palette.darkBoard)} style={styles.playerImage}/>
        <View style={{flex:1,gap:3}}>
          <Text style={styles.recordTitle}>{color==='red'?'红方':'黑方'} · {name}</Text>
          {ai && <Text style={styles.status}>{engineLabels[engine]} · {effectiveMoveTimeMs(settings)/1000} 秒</Text>}
        </View>
      </View>;
    })}
  </View>;
}

function RecentMoves({limit,compact}:{limit:number;compact:boolean}) {
  const {game}=useSession();
  const styles=useStyles();
  const first=Math.max(0,Math.ceil(game.length/2)*2-limit);
  return <View style={[styles.recent,compact && {padding:8}]}>
    {!compact && <Text accessibilityRole="header" style={styles.recordTitle}>最近着法</Text>}
    <View style={styles.recentGrid}>{game.notation.slice(first).map(({turn,name},index)=>{
      const ply=first+index+1;
      return <View key={ply} style={[styles.recentMove,compact && {width:'25%'},ply===game.length && styles.highlight]}>
        <Text style={styles.recordDate}>{ply}.</Text>
        <Text style={turn==='red'?styles.redSide:styles.status}>{turn==='red'?'红':'黑'}</Text>
        <Text style={styles.moveName}>{name}</Text>
      </View>;
    })}</View>
  </View>;
}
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
function TimeSetting({draft,change}:{draft:MoveTimeDraft;change:(draft:MoveTimeDraft)=>void}) {
  const styles=useStyles();
  const options = [...moveTimePresets, 'custom'] as const;
  return <View style={styles.settingBlock}>
    <Text style={styles.label}>AI 每步搜索时间</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel="AI 每步搜索时间" style={styles.options}>
      {options.map(choice => {
        const active=draft.choice===choice;
        const label=choice==='custom' ? '自定义' : choice/1000+' 秒';
        return <Pressable key={choice} accessibilityRole="radio" accessibilityLabel={'AI 每步搜索时间 '+label}
          aria-checked={active} accessibilityState={{checked:active}} onPress={()=>change({...draft,choice})}
          style={[styles.option,active&&styles.active]}>
          <Text style={active&&styles.activeText}>{label}</Text>
        </Pressable>;
      })}
    </View>
    {draft.choice==='custom' && <View style={styles.timeField}>
      <TextInput accessibilityLabel="自定义 AI 每步搜索秒数" value={draft.seconds} onChangeText={seconds=>change({...draft,seconds})}
        selectTextOnFocus keyboardType="decimal-pad" inputMode="decimal"
        style={styles.timeInput}/>
      <Text style={styles.secondaryLabel}>秒（0.05–60）</Text>
    </View>}
    {!selectedMoveTime(draft) && <Text accessibilityRole="alert" style={styles.secondaryLabel}>请输入 0.05–60 之间的秒数，最多三位小数。</Text>}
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
  const aiVsAi=game.settings.red==='ai' && game.settings.black==='ai';
  const title = aiVsAi ? AI_RECORD_TITLE : [result,complete ? ending : '对局棋谱',player && '执'+player,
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
function Primary({label,onPress,disabled=false}:{label:string;onPress:()=>void;disabled?:boolean}) {
  const styles=useStyles();
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{disabled}} onPress={onPress}
    style={[styles.saveAction,disabled&&styles.disabled]}><Text style={styles.confirmText}>{label}</Text></Pressable>;
}
function Page({title,children,nav=false,expanded=false,home=false}:{title:string;children:ReactNode;nav?:boolean;expanded?:boolean;home?:boolean}) {
  const styles=useStyles();
  const palette=useAppearance();
  return <View testID={home ? 'home-page' : undefined} style={styles.screen}>
    <ScrollView contentContainerStyle={[styles.pageContent,home&&styles.homePageContent,expanded&&styles.expandedPage]}>
      {!nav && <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.backLink}
        onPress={()=>router.canGoBack()?router.back():router.replace('/')}>
        <AppIcon name="back" color={palette.accent} size={18}/><Text style={styles.buttonText}>返回</Text>
      </Pressable>}
      {!!title && <View style={styles.largeTitleRow}><Text accessibilityRole="header" style={styles.largeTitle}>{title}</Text></View>}{children}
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
  | ({ mode: 'ai'; level: number; side: '红方' | '黑方' | '随机' } & Pick<Settings, 'moveTimeMs' | 'customMoveTime'>)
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
      settings.moveTimeMs = options.moveTimeMs;
      settings.customMoveTime = options.customMoveTime;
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

function ConfirmDialog({ show, cancel, confirm, title, message, action, busy = false }: {
  show: boolean; cancel: () => void; confirm: () => void;
  title: string; message: string; action: string; busy?: boolean;
}) {
  const colors = useAppearance();
  return <Sheet visible={show} onClose={cancel} alert>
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
  </Sheet>;
}

function ReplaceMatchDialog(props: { show: boolean; cancel: () => void; confirm: () => void }) {
  return <ConfirmDialog {...props} title="开始新对局？" message="当前棋局将被替换。想稍后复盘，可以先保存棋谱。" action="开始新局"/>;
}

export function EndgamePracticeScreen() {
  const {game,setDialog,setEditing,setHold}=useSession();
  return <PracticeScreen confirmReplace={game.hasSession && !game.finished} onPlay={(record,player)=>{
    game.startEndgame(record, player);
    setDialog(null); setEditing(false); setHold(false);
    router.push({pathname:'/game',params:{from:'endgame'}});
  }}/>;
}

function EntryRow({ title, detail, icon, onPress, divider = false }: {
  title: string; detail?: string; icon: ComponentProps<typeof AppIcon>['name'];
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
  const {active, currentMode, game} = entry;
  const {columns,roomy}=useWindowLayout();
  const level = game.settings.defaultLevel ?? game.settings.level ?? defaultAILevel;
  const resumeAI = active && currentMode === 'ai';
  const resumeLocal = active && currentMode === 'local';
  const aiLevel = resumeAI ? (game.settings.level ?? level) : level;
  const chosenSide = resumeAI && game.settings.red === 'ai' ? '执黑' : '执红';
  return <Page title="" nav expanded={columns} home>
    <View style={columns ? entryStyles.columns : entryStyles.stack}>
      <Pressable accessibilityRole="button" accessibilityLabel="人机对弈"
        accessibilityHint={resumeAI?'继续上一局人机对弈':'立即开始人机对弈'}
        onPress={()=>entry.choose({mode:'ai',level,...newGameMoveTime(game.settings,level),side:'红方'},true)}
        style={({pressed})=>[entryStyles.hero,roomy && entryStyles.largeHero,columns && entryStyles.column,{backgroundColor:colors.hero,opacity:pressed?0.9:1}]}>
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
          <Image accessible={false} resizeMode="contain" source={getPieceImage('black','rook',colors.darkBoard)} style={[entryStyles.backPiece,roomy && entryStyles.largeBackPiece]}/>
          <Image accessible={false} resizeMode="contain" source={getPieceImage('red','horse',colors.darkBoard)} style={[entryStyles.frontPiece,roomy && entryStyles.largeFrontPiece]}/>
        </View>
      </Pressable>
      <View style={[entryStyles.group,columns && {flex:1,justifyContent:'center'},{backgroundColor:colors.surface}]}>
        <EntryRow title="残局库" icon="book" detail="残局练习、AI 实战与棋力测试" onPress={()=>router.push('/endgames')} divider/>
        <EntryRow title="联网对弈" icon="users" detail="登录游戏账号，用房间号或邀请链接对弈"
          onPress={()=>router.push('/rooms')} divider/>
        <EntryRow title="局域网对弈" icon="target" detail="连接同一局域网内的房间服务"
          onPress={()=>router.push('/rooms/lan')} divider/>
        <EntryRow title="双人对弈" icon="users" detail={resumeLocal?'继续上一局 · 第 '+game.length+' 手':'两位玩家在同一设备轮流走棋'}
          onPress={()=>entry.choose({mode:'local'},true)} divider/>
        <EntryRow title="AI 对弈测试" icon="cpu" detail="云端批量对弈、实时观战与评估报告" onPress={()=>router.push('/arena')} divider/>
        <EntryRow title="自定义人机对弈" icon="sliders" detail="选择 AI 难度与执棋方" onPress={()=>router.push('/configure')} divider={active && currentMode==='spectator'}/>
        {active && currentMode==='spectator' && <EntryRow title="继续上一局" icon="history" detail={'已走 '+game.length+' 手 · '+(game.turn==='red'?'红方':'黑方')+'行棋'} onPress={entry.resume}/>}
      </View>
    </View>
    <ReplaceMatchDialog show={!!entry.pending} cancel={entry.cancel} confirm={entry.confirm}/>
  </Page>;
}

export function ConfigureScreen() {
  const entry=useMatchEntry();
  const colors=useAppearance();
  const [level,setLevel]=useState(entry.game.settings.defaultLevel??entry.game.settings.level??defaultAILevel);
  const [timeDraft,setTimeDraft]=useState(()=>editMoveTime(newGameMoveTime(entry.game.settings,level)));
  const time=selectedMoveTime(timeDraft);
  const [side,setSide]=useState<'红方'|'黑方'|'随机'>('红方');
  function selectLevel(next: number) {
    if (next === level) return;
    setLevel(next);
    setTimeDraft(editMoveTime({moveTimeMs:levelMoveTimesMs[next]}));
  }
  return <Page title="自定义人机对弈">
    <Text style={[entryStyles.sectionTitle,{color:colors.text}]}>AI 难度</Text>
    <View style={[entryStyles.configGroup,{backgroundColor:colors.surface}]}>
      <View style={entryStyles.options}>{levels.map((label,i)=>
        <Chip key={label} label={label} selected={i===level} press={()=>selectLevel(i)}/>)}</View>
      <TimeSetting draft={timeDraft} change={setTimeDraft}/>
    </View>
    <Text style={[entryStyles.sectionTitle,{color:colors.text}]}>执棋方</Text>
    <View style={[entryStyles.configGroup,{backgroundColor:colors.surface}]}><View style={entryStyles.options}>
      {(['红方','黑方','随机'] as const).map(label=><Chip key={label} label={label} selected={label===side} press={()=>setSide(label)}/>)}
    </View></View>
    <Primary label="开始对弈" disabled={!time} onPress={()=>{if(time) entry.choose({mode:'ai',level,...time,side});}}/>
    <ReplaceMatchDialog show={!!entry.pending} cancel={entry.cancel} confirm={entry.confirm}/>
  </Page>;
}

const entryStyles = StyleSheet.create({
  stack: {gap:14}, columns: {flexDirection:'row',gap:24}, column: {flex:1,minWidth:0,gap:14},
  largeHero: {minHeight:200,padding:28},
  largeBackPiece: {width:110,height:110,right:10},
  largeFrontPiece: {width:145,height:145,right:54},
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
  row: {flexGrow:1,flexDirection:'row', alignItems:'center', gap:12, paddingLeft:15},
  rowIcon: {width:38,height:38,borderRadius:11,alignItems:'center',justifyContent:'center'},
  rowContent: {flex:1,alignSelf:'stretch',minHeight:72,alignItems:'center',flexDirection:'row',paddingVertical:10,paddingRight:16,gap:8},
  rowCopy: {flex:1, gap:3},
  rowTitle: {fontSize:17,fontWeight:'600'},
  rowDetail: {fontSize:14,lineHeight:20},
  sectionTitle: {fontSize:21,fontWeight:'700',letterSpacing:-0.5},
  configGroup: {padding:16,borderRadius:18,gap:12},
  options: {flexDirection:'row',flexWrap:'wrap',gap:8},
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
  const webAccount=useContext(WebAccountContext);
  // Do not transfer an open profile editor to an account signed in from another tab.
  return <ProfileDetails key={webAccount?.username} webAccount={webAccount}/>;
}
function ProfileDetails({webAccount}:{webAccount:AccountInfo|null}){
  const styles=useStyles();
  const session=useAppAccess();
  const readProfile=session?.refresh;
  const {rows,error}=useRecords();
  const [account,setAccount]=useState<AccountProfile|null>(null);
  const adminUsername=useAdminUsername();
  const isAdmin=!!account && adminUsername===account.username;
  const [accountLoaded,setAccountLoaded]=useState(false);
  const [accountNotice,setAccountNotice]=useState<{type:'success'|'error';message:string}|null>(null);
  const [accountEditor,setAccountEditor]=useState<'profile'|'password'|null>(null);
  const [accountBusy,setAccountBusy]=useState(false);
  useFocusEffect(useCallback(()=>{
    let active=true;
    setAccountNotice(null);
    if (!readProfile) {
      setAccount(webAccount ? toAccountProfile(webAccount) : null);
      setAccountLoaded(true);
      return;
    }
    readProfile().catch(()=>null).then(profile=>{if(active){setAccount(profile);setAccountLoaded(true);}});
    return ()=>{active=false;};
  },[readProfile,webAccount]));
  async function logoutAccount(){
    if(accountBusy) return;
    setAccountBusy(true);
    const ok=session ? await session.logout().then(()=>true,()=>false) : await signOutAccount();
    if(ok){setAccount(null);setAccountEditor(null);setAccountBusy(false);router.replace('/login?next=/profile&notice=logged-out' as never);return;}
    setAccountBusy(false); setAccountNotice({type:'error',message:'退出登录失败，请稍后重试'});
  }
  const matches=rows.filter(r=>r.player!=='' && !r.id.startsWith('study-'));
  const counts=['胜利','失败','和棋'].map(v=>matches.filter(r=>r.result===v || (!r.result && r.title.startsWith(v))).length);
  let streak=0,longest=0;
  for(const row of [...matches].reverse()){
    if(row.result==='胜利'){streak++;longest=Math.max(longest,streak);}
    else if(row.result==='失败'||row.result==='和棋')streak=0;
  }
  const total=counts.reduce((a,b)=>a+b,0);
  const palette=useAppearance();
  return <><Page title="" nav>
    <View style={styles.identity}><View style={styles.avatar}>
      {account?.avatar ? <Image accessibilityLabel="账号头像" source={{uri:account.avatar}} style={styles.avatarImage}/>
        : <AppIcon name="person" color={palette.accent} size={30}/>}</View>
      <View style={{flex:1}}><Text style={styles.heading}>{account ? account.nickname : '本地棋手'}</Text>
        <Text style={styles.status}>{account ? '账号已登录' : accountLoaded ? '未登录' : '正在读取…'}</Text></View></View>
    <Text style={styles.sectionTitle}>账号信息</Text>
    <View style={styles.group}>
      {account ? <>
        <View style={styles.infoRow}><Text>用户名</Text><Text style={styles.status}>{account.username}</Text></View>
        <View style={styles.infoRow}><Text>昵称</Text><Text style={styles.status}>{account.nickname}</Text></View>
        <View style={styles.infoRow}><Text>账号身份</Text><Text style={styles.status}>{isAdmin?'管理员':'普通用户'}</Text></View>
        <View style={styles.infoRow}><Text>{isAdmin?'游戏会话有效期':'会话有效期'}</Text><Text style={styles.status}>暂不失效</Text></View>
        <View style={styles.infoRow}><Text>云端功能</Text><Text style={styles.status}>任务、观战与报告</Text></View>
      </> : <View style={styles.infoRow}><Text>登录状态</Text><Text style={styles.status}>
        {accountLoaded ? '未登录' : '正在读取…'}</Text></View>}
      <View style={styles.infoRow}><Text>账号服务</Text>
        <Text selectable style={[styles.status,{marginLeft:12,textAlign:'right'}]}>{accountOrigin}</Text></View>
    </View>
    {!!accountNotice && <View accessibilityLiveRegion="polite"
      style={[styles.accountNotice,{backgroundColor:accountNotice.type==='error'?(palette.dark?'#3A1D22':'#FFF1F0'):palette.tint}]}>
      <AppIcon name={accountNotice.type==='error'?'alert':'check'} size={19} color={accountNotice.type==='error'?palette.danger:palette.accent}/>
      <Text style={[styles.accountNoticeText,{color:accountNotice.type==='error'?palette.danger:palette.accent}]}>{accountNotice.message}</Text>
    </View>}
    {account && <>
      <Text style={styles.sectionTitle}>账号管理</Text>
      <View style={styles.accountGroup}>
        <Pressable accessibilityRole="button" accessibilityLabel="修改个人信息" accessibilityHint="修改昵称和头像"
          testID="account-edit-profile" onPress={()=>{setAccountNotice(null);setAccountEditor('profile');}}
          style={({pressed})=>[styles.accountAction,pressed&&styles.accountActionPressed]}>
          <View style={[styles.accountActionIcon,{backgroundColor:palette.tint}]}><AppIcon name="edit" size={20} color={palette.accent}/></View>
          <View style={styles.accountActionCopy}>
            <Text style={styles.accountActionTitle}>修改个人信息</Text>
            <Text style={styles.accountActionDetail}>修改昵称与头像</Text>
          </View>
          <AppIcon name="chevron" size={16} color={palette.secondaryText}/>
        </Pressable>
        {!isAdmin && <Pressable accessibilityRole="button" accessibilityLabel="修改密码" accessibilityHint="更新登录密码"
          testID="account-edit-password" onPress={()=>{setAccountNotice(null);setAccountEditor('password');}}
          style={({pressed})=>[styles.accountAction,styles.accountActionDivider,pressed&&styles.accountActionPressed]}>
          <View style={[styles.accountActionIcon,{backgroundColor:palette.tint}]}><AppIcon name="lock" size={20} color={palette.accent}/></View>
          <View style={styles.accountActionCopy}>
            <Text style={styles.accountActionTitle}>修改密码</Text>
            <Text style={styles.accountActionDetail}>更新密码并退出其他设备</Text>
          </View>
          <AppIcon name="chevron" size={16} color={palette.secondaryText}/>
        </Pressable>}
      </View>
    </>}
    <View style={styles.actions}>
      {account
        ? <Button label="打开云端测试" onPress={()=>router.push('/arena')}/>
        : <Button label="登录 / 注册" onPress={()=>router.push('/login?next=/profile')}/>}
    </View>
    <Text style={styles.sectionTitle}>人机对弈战绩</Text>
    <View style={styles.group}><View style={styles.scoreRow}>
      {[[counts[0],'胜'],[counts[1],'负'],[counts[2],'和']].map(([value,name])=><View key={name} style={styles.score}>
        <Text style={styles.scoreValue}>{value}</Text><Text style={styles.status}>{name}</Text></View>)}
    </View><View style={styles.infoRow}><Text>总局数</Text><Text style={styles.status}>{total}</Text></View>
    <View style={styles.infoRow}><Text>胜率</Text><Text style={styles.status}>{total?Math.round(counts[0]*100/total):0}%</Text></View>
    <View style={styles.infoRow}><Text>最长连胜</Text><Text style={styles.status}>{longest} 局</Text></View></View>
    {!!error && <Text>{error}</Text>}<Button label="偏好设置" onPress={()=>router.push('/preferences')}/>
    <Button label="文档中心" onPress={()=>router.push('/docs')}/>
    <Text style={styles.recordDate}>中国象棋 · V1.0</Text>
    {account && <Pressable accessibilityRole="button" accessibilityLabel="退出登录" disabled={accountBusy}
      accessibilityState={{disabled:accountBusy}} onPress={()=>void logoutAccount()}
      style={({pressed})=>[styles.logoutButton, accountBusy&&styles.disabled, pressed&&styles.pressed]}>
      <Text style={styles.logoutText}>{accountBusy?'退出中…':'退出登录'}</Text>
    </Pressable>}</Page>
    {accountEditor==='profile' && account && <ProfileEditorSheet account={account}
      onClose={()=>setAccountEditor(null)}
      onSaved={profile=>{setAccount(profile);setAccountEditor(null);setAccountNotice({type:'success',message:'个人信息已保存'});}}/>}
    {accountEditor==='password' && <PasswordEditorSheet onClose={()=>setAccountEditor(null)}
      onSaved={()=>{setAccountEditor(null);setAccountNotice({type:'success',message:'密码已修改，其他设备已退出登录'});}}/>}
  </>;
}
function engineMatchLabel({redEngine, blackEngine}: EngineSettings) {
  return `红 ${engineLabels[redEngine]} · 黑 ${engineLabels[blackEngine]}`;
}

function EngineChoices({settings, change}: {settings: Settings; change: (patch: Partial<EngineSettings>) => void}) {
  const styles = useStyles();
  const same = settings.redEngine === settings.blackEngine;
  const forcedCpp = settings.redEngine === 'cpp' || settings.blackEngine === 'cpp';
  const forcedPikafish = settings.redEngine === 'pikafish' || settings.blackEngine === 'pikafish';
  return <View style={styles.settingBlock}>
    <View style={styles.engineHeader}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>AI 引擎</Text>
      <Pressable accessibilityRole="button" disabled={same} accessibilityState={{disabled:same}}
        onPress={()=>change(swapEngines(settings))} style={({pressed})=>[styles.swapButton, same && styles.disabled, pressed && styles.pressed]}>
        <Text style={styles.buttonText}>互换引擎</Text>
      </Pressable>
    </View>
    <View style={styles.engineGroup}>
      {([['redEngine','红方'], ['blackEngine','黑方']] as const).map(([key, side]) =>
        <View key={key} style={styles.engineRow} accessibilityRole="radiogroup" accessibilityLabel={`${side} AI 引擎`}>
          <Text style={styles.engineSide}>{side}</Text>
          {(['auto','cpp','pikafish','js'] as const).map(value=>{
            const selected = settings[key] === value;
            const label = value === 'auto' ? '自动' : value === 'pikafish' ? 'Pikafish' : `${engineLabels[value]} 引擎`;
            return <Pressable key={value} accessibilityRole="radio" accessibilityLabel={`${side} ${label}`}
              aria-checked={selected} accessibilityState={{checked:selected}} onPress={()=>change({[key]: value})}
              style={({pressed})=>[styles.engineOption, selected && styles.active, pressed && styles.pressed]}>
              <Text style={[styles.engineText, selected && styles.activeText]}>{label}</Text>
            </Pressable>;
          })}
        </View>)}
    </View>
    <Text style={styles.status}>自动（默认）优先使用 C++，不可用时改用本地 JS。指定引擎后，搜索失败会暂停对局。</Text>
    {!usesCpp && forcedCpp && <Text accessibilityRole="alert" style={styles.engineAlert}>当前设备没有 C++ 引擎。请选择自动或 JS 引擎。</Text>}
    {!usesPikafish && forcedPikafish && <Text accessibilityRole="alert" style={styles.engineAlert}>当前设备没有 Pikafish 引擎。请选择其他引擎。</Text>}
    {usesPikafish && forcedPikafish && <Text style={styles.status}>{Platform.OS === 'web'
      ? '网页端 Pikafish 由本机的 pikafish:serve 服务提供，引擎与 NNUE 权重均不上传。'
      : 'Pikafish 为离线引擎：首次使用需通过文件共享把 pikafish.nnue 放入本 App 的 Documents 目录，此后无需联网。'}</Text>}
    {(settings.redEngine !== 'auto' || settings.blackEngine !== 'auto') &&
      <Text style={styles.status}>指定引擎会跳过开局谱和云库，自弈时对双方生效。</Text>}
  </View>;
}

function AnalysisEngineChoices({value, change}: {value: AnalysisEngine; change: (engine: AnalysisEngine) => void}) {
  const styles = useStyles();
  return <View style={styles.settingBlock}>
    <Text accessibilityRole="header" style={styles.sectionTitle}>分析引擎</Text>
    <View style={styles.engineGroup}>
      <View style={styles.engineRow} accessibilityRole="radiogroup" accessibilityLabel="分析引擎">
        {availableAnalysisEngines().map(choice => {
          const selected = value === choice;
          const label = choice === 'auto' ? '自动' : analysisEngineLabels[choice];
          return <Pressable key={choice} accessibilityRole="radio" accessibilityLabel={label}
            aria-checked={selected} accessibilityState={{checked:selected}} onPress={()=>change(choice)}
            style={({pressed})=>[styles.engineOption, selected && styles.active, pressed && styles.pressed]}>
            <Text style={[styles.engineText, selected && styles.activeText]}>{label}</Text>
          </Pressable>;
        })}
      </View>
    </View>
    <Text style={styles.status}>打谱的局势图、自我分析按此引擎搜索；候选着法与评分也按此引擎，Pikafish 用 MultiPV 给出 NNUE 评分，C++/JS 沿用本地候选快评。与对弈 AI 的选择相互独立。</Text>
    {value === 'pikafish' && !usesPikafish &&
      <Text accessibilityRole="alert" style={styles.engineAlert}>当前设备没有 Pikafish 引擎。请选择其他引擎。</Text>}
  </View>;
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
    <Text style={styles.status}>人机对弈时，C++ 引擎会在你的回合提前计算应手。切到后台时暂停。</Text>
  </View>;
}

function BookSettings({settings, change}: {settings: Settings; change: (patch: Partial<Settings>) => void}) {
  const styles = useStyles();
  const palette = useAppearance();
  return <>
    <View>
      <Text style={styles.sectionTitle}>{Platform.OS==='web'?'在线残局库':'本地残局库'}</Text>
      <View style={styles.group}><View style={styles.settingRow}>
        <Text style={styles.settingLabel}>精确残局表与谱着</Text>
        <Switch accessibilityLabel="精确残局表与谱着" value={settings.localEndgame!==false}
          trackColor={{false:palette.separator,true:palette.switchOn}} onValueChange={localEndgame=>change({localEndgame})}/>
      </View></View>
      <Text style={styles.status}>自动对弈优先查三子、四子和部分五子残局表。单马带仕相对单士或光将最多支持八子，含将帅。棋规允许时直接采用已验证着法，其他谱着仅用于排序。手选引擎和棋力测试时停用。</Text>
    </View>
    {(Platform.OS === 'ios' || Platform.OS === 'web') && <View>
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
      ? '仅自动模式通过对弈服务查询云库。未命中时继续搜索。'
      : '仅自动模式向象棋云库查询当前局面的推荐着法。'}</Text>
    </View>}
  </>;
}

export function PreferencesScreen(){
  const styles=useStyles();
  const {game}=useSession();
  const palette=useAppearance();
  function change(patch:Partial<Settings>){game.apply({...game.settings,...patch},game.turn,false);}
  const {columns}=useWindowLayout();
  const difficulty=<>
    <Text style={styles.sectionTitle}>默认 AI 难度</Text>
    <View style={styles.actions}>{levels.map((label,i)=><Chip key={label} label={label}
      selected={(game.settings.defaultLevel??game.settings.level??defaultAILevel)===i} press={()=>change({defaultLevel:i})}/>)}</View>
  </>;
  return <Page title="偏好设置" expanded={columns}>
    <View style={columns ? entryStyles.columns : entryStyles.stack}>
      <View style={columns ? entryStyles.column : entryStyles.stack}>
        <Text style={styles.sectionTitle}>颜色切换</Text>
        <View style={styles.group}>
          <View style={styles.colorModeRow}>
            <AppIcon name="sliders" color={palette.secondaryText} size={21}/>
            <Text style={styles.settingLabel}>颜色</Text>
            <View style={styles.options}>
              {colorModes.map(([mode,label]) => <Chip key={mode} label={label}
                selected={(game.settings.colorMode ?? 'system') === mode}
                press={()=>change({colorMode:mode})}/>)}
            </View>
          </View>
        </View>
        {columns && <Text style={[styles.sectionTitle,{minHeight:38}]}>棋盘与声音</Text>}
        <View style={styles.group}>
          {([['soundEffects','行棋音效','volume'],['music','背景音乐','music'],['showTargets','合法落点','target'],
            ['showScore','显示评分','chart'],['commentary','AI 解说','commentary'],['flipped','黑方在下','flip']] as const).map(([key,label,icon])=>{
            const enabled=game.settings[key]??key==='showTargets';
            return <View key={key} style={styles.settingRow}><AppIcon name={icon} color={palette.secondaryText} size={21}/>
              <Text style={styles.settingLabel}>{label}</Text><Switch accessibilityLabel={label} value={enabled}
                trackColor={{false:palette.separator,true:palette.switchOn}} onValueChange={v=>change({[key]:v})}/></View>;
          })}
        </View>
        {columns && difficulty}
      </View>
      <View style={columns ? entryStyles.column : entryStyles.stack}>
        <EngineChoices settings={game.settings} change={change}/>
        <AnalysisEngineChoices value={game.settings.analysisEngine} change={analysisEngine=>change({analysisEngine})}/>
        {(game.settings.redEngine !== 'js' || game.settings.blackEngine !== 'js') &&
          <PonderSetting enabled={game.settings.ponder===true} change={ponder=>change({ponder})}/>}
        <BookSettings settings={game.settings} change={change}/>
        {!columns && difficulty}
      </View>
    </View>
  </Page>;
}
export function ResultScreen(){
  return <Redirect href="/game"/>;
}
function SaveRecordButton({ label = '保存棋谱', secondary = false }: { label?: string; secondary?: boolean }) {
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
    onPress={save} style={({pressed})=>[secondary ? styles.button : styles.saveAction,pressed && styles.pressed]}>
    <Text accessibilityLiveRegion="polite" style={secondary ? styles.buttonText : styles.confirmText}>{busy?'保存中…':message || label}</Text>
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
  const [info,setInfo]=useState<{record:SavedRecord;parsed:GameRecord}|null>(null);
  const [filter,setFilter]=useState('全部');
  const [removing,setRemoving]=useState('');
  const [selected,setSelected]=useState<Set<string>|null>(null);
  const [confirming,setConfirming]=useState(false);
  const [deleteTarget,setDeleteTarget]=useState<RecordFolder|null>(null);
  const [busy,setBusy]=useState(false);
  const deleting=useRef(false);
  const currentFolder=folders.find(item=>item.id===folderId);
  const showFolder=useCallback((id:string|null)=>{
    setFilter('全部'); setRemoving(''); setFeedback(''); setDeleteTarget(null);
    router.setParams({folder:id ?? ''});
  },[]);
  useFocusEffect(useCallback(() => {
    setSelected(null); setConfirming(false); setRemoving('');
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
    deleting.current=true; setBusy(true);
    try {
      await deleteFolder(deleteTarget.id);
      showFolder(null);
      setFeedback('已删除目录');
    } catch {
      setDeleteTarget(null);
      setError('未能删除目录，请重试');
    } finally {
      deleting.current=false; setBusy(false);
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
  async function showRecordInfo(entry:RecordSummary) {
    if(busy || deleting.current || selected) return;
    setError('');
    try {
      const saved=await loadRecord(entry.id);
      if(!saved) throw Error('未找到棋谱');
      setInfo({record:saved,parsed:parseRecordText(saved.body)});
    } catch(e) {
      setError(e instanceof Error ? e.message : '读取棋谱信息失败，请重试');
    }
  }
  async function remove(id:string){
    try{await deleteRecord(id);setEntries(rows=>rows?.filter(r=>r.id!==id)??[]);setRemoving('');}
    catch{setError('删除失败，请重试');}
  }
  const visible=useMemo(()=>{
    if(!entries) return [];
    if(filter==='全部') return entries;
    return entries.filter(r=>r.result===filter || (!r.result && r.title.startsWith(filter)));
  },[entries,filter]);
  const filterCounts=useMemo(()=>{
    const counts:{全部:number;胜利:number;失败:number;和棋:number}={全部:entries?.length??0,胜利:0,失败:0,和棋:0};
    for(const entry of entries??[]) for(const key of ['胜利','失败','和棋'] as const)
      if(entry.result===key || (!entry.result && entry.title.startsWith(key))) counts[key]++;
    return counts;
  },[entries]);
  const allSelected=visible.length>0 && selected?.size===visible.length;
  function changeSelection(next:Set<string>|null) {
    if(deleting.current) return;
    setSelected(next); setRemoving(''); setFeedback(''); setError('');
  }
  function openOrSelect(id:string) {
    if(!selected) return openRecord(id,folderId);
    if(deleting.current) return;
    setError('');
    setSelected(previous=>{
      if(!previous) return null;
      const next=new Set(previous);
      if(next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function changeFilter(value:string) {
    if(value===filter || deleting.current) return;
    if(selected) changeSelection(new Set());
    setFilter(value); setRemoving('');
  }
  async function removeSelected() {
    if(!selected?.size || deleting.current) return;
    deleting.current=true; setBusy(true); setError('');
    try {
      const removed=await deleteRecords([...selected],folderId);
      if(removed===selected.size) setEntries(rows=>rows?.filter(row=>!selected.has(row.id)) ?? null);
      else setRefresh(value=>value+1);
      setSelected(null);
      setFeedback(`已删除 ${removed} 局棋谱` + (removed<selected.size ? `，另有 ${selected.size-removed} 局已移走或删除` : ''));
    } catch {
      setError('批量删除失败，请重试');
    } finally {
      deleting.current=false; setBusy(false); setConfirming(false);
    }
  }
  // Keep links to the earlier /records?id=… format usable.
  if(id) return <Redirect href={{pathname:'/records/[id]',params:{id,source:source==='home'?'home':'records'}}}/>;
  return <View style={styles.screen}>
    {!selfplay && selected && <View style={styles.libraryTitle}>
      <Text style={styles.largeTitle}>批量删除</Text>
      <Button label="取消" disabled={busy} onPress={()=>changeSelection(null)}/>
    </View>}
    <View style={styles.libraryTabs}>{([['我的棋谱',false],['自对弈',true]] as const).map(([label,remote])=><Pressable
      key={label} accessibilityRole="tab" accessibilityState={{selected:selfplay===remote}}
      style={[styles.libraryTab,selfplay===remote && styles.libraryTabActive]} onPress={()=>router.setParams({tab:remote?'selfplay':'local'})}>
      <Text style={selfplay===remote ? styles.buttonText : styles.status}>{label}</Text></Pressable>)}</View>
    {selfplay ? <SelfplayArchive settings={game.settings} initialBatch={batch} onSelectBatch={id=>router.setParams({batch:id})}
      onOpen={(selected,item)=>router.push({pathname:'/records/[id]',params:{id:selfplayRecordId(selected.id,item.id),
        source:'selfplay',batch:selected.id,gameId:item.id,number:String(item.number)}})}/> : <View style={styles.body}>
      <RecordList key={folderId} contentContainerStyle={styles.libraryContent} data={visible} extraData={selected}
        ListHeaderComponent={<View style={styles.librarySections}>
          {folderId ? <>
            <View style={styles.noteHeading}>
              <Pressable accessibilityRole="button" accessibilityLabel="返回棋谱根目录" onPress={()=>showFolder(null)}
                style={({pressed})=>[styles.folderBack,{backgroundColor:colors.tint}, pressed && styles.pressed]}>
                <AppIcon name="back" size={16} color={colors.accent}/><Text style={styles.folderBackText}>我的棋谱</Text>
              </Pressable>
              {!selected && <View style={styles.actions}>
                <IconAction label="批量删除" icon="trash" danger disabled={busy || picking || !visible.length}
                  onPress={()=>changeSelection(new Set())}/>
                <IconAction label="导入棋谱" icon="fileImport" disabled={picking} busy={picking} onPress={pickFile}/>
                {currentFolder && <Pressable accessibilityRole="button" onPress={()=>setDeleteTarget(currentFolder)}
                  style={({pressed})=>[styles.folderDeleteButton,{backgroundColor:colors.surface},pressed && styles.pressed]}>
                  <Text style={[styles.buttonText,{color:colors.danger}]}>删除目录</Text>
                </Pressable>}
              </View>}
            </View>
            <View style={styles.sectionHeading}>
              <Text accessibilityRole="header" style={styles.libraryFolderTitle}>{currentFolder?.name ?? '棋谱目录'}</Text>
              <CountBadge count={entries?.length ?? 0}/>
            </View>
          </> : !selected && <>
            <View style={styles.noteHeading}>
              <View style={styles.sectionHeading}>
                <Text accessibilityRole="header" style={styles.librarySectionTitle}>目录</Text>
                <CountBadge count={folders.length}/>
              </View>
              <View style={styles.actions}>
                <IconAction label="新建目录" icon="folderPlus" disabled={busy} onPress={()=>setDialog({file:null})}/>
                <IconAction label="批量删除" icon="trash" danger disabled={busy || picking || !visible.length}
                  onPress={()=>changeSelection(new Set())}/>
                <IconAction label="导入棋谱" icon="fileImport" disabled={picking} busy={picking} onPress={pickFile}/>
              </View>
            </View>
            {!!folders.length && <View style={[styles.folderGroup,{backgroundColor:colors.surface,borderColor:colors.separator}]}>{folders.map((item,index)=><Pressable key={item.id}
              accessibilityRole="button" accessibilityLabel={'打开目录 '+item.name} onPress={()=>showFolder(item.id)}
              style={({pressed})=>[styles.folderRow,index===folders.length-1 && styles.folderRowLast,pressed && styles.pressed]}>
              <View style={[styles.folderIcon,{backgroundColor:colors.tint}]}><AppIcon name="folder" size={20} color={colors.accent}/></View>
              <Text style={styles.folderName}>{item.name}</Text>
              <AppIcon name="chevron" size={16} color={colors.secondaryText}/>
            </Pressable>)}</View>}
          </>}
          {!folderId && <View style={styles.sectionHeading}>
            <Text accessibilityRole="header" style={styles.librarySectionTitle}>未归档棋谱</Text>
            <CountBadge count={entries?.length ?? 0}/>
          </View>}
          <View style={styles.filterRow}>{(['全部','胜利','失败','和棋'] as const).map(v =>
            <LibraryFilter label={v} key={v} count={filterCounts[v]} selected={v===filter} press={()=>changeFilter(v)}/>)}</View>
          {!!feedback && <View accessibilityLiveRegion="polite" style={[styles.libraryNotice,{backgroundColor:colors.tint}]}>
            <AppIcon name="check" size={16} color={colors.accent}/>
            <Text style={[styles.libraryNoticeText,{color:colors.accent}]}>{feedback}</Text>
          </View>}
          {!selected && !!error && <View accessibilityLiveRegion="polite" style={[styles.libraryNotice,{backgroundColor:colors.dark?'#3A1D22':'#FFF1F0'}]}>
            <AppIcon name="alert" size={16} color={colors.danger}/>
            <Text style={[styles.libraryNoticeText,{color:colors.danger}]}>{error}</Text>
          </View>}
        </View>}
        ListEmptyComponent={error ? undefined : !entries ? <LibraryEmpty icon="book" title="正在读取…" busy/> :
          entries.length===0 ? <LibraryEmpty icon="book"
            title={folderId ? '目录里还没有棋谱' : folders.length ? '没有未归档棋谱' : '还没有棋谱'}
            detail={folderId ? '点击右上角导入图标添加棋谱。' : folders.length ? '已归档的棋谱在目录中，新保存的对局会出现在这里。' : '下棋时可在菜单里点「保存对局」，或点击右上角导入棋谱。'}/> :
          <LibraryEmpty icon="book" title="没有符合条件的棋谱" detail="试试切换上方的筛选条件。"/>}
        renderItem={({item:entry,onLayout})=>{
          const checked=!!selected?.has(entry.id);
          const tone=recordResultTone(entry.result,colors);
          return <View onLayout={onLayout} style={[styles.libraryRecordCard,
            {backgroundColor:selected&&checked?colors.tint:colors.surface,borderColor:selected&&checked?colors.accent:colors.separator}]}>
            <View style={styles.libraryRecordMain}>
              <Pressable accessibilityRole={selected?'checkbox':'button'} aria-checked={selected?checked:undefined}
                accessibilityState={selected ? {checked,disabled:busy} : undefined} disabled={busy} onPress={()=>openOrSelect(entry.id)}
                accessibilityHint={!selected?'长按查看棋谱信息':undefined} delayLongPress={450}
                onLongPress={!selected && removing!==entry.id ? ()=>void showRecordInfo(entry) : undefined}
                style={({pressed})=>[styles.libraryRecordOpen,selected&&styles.libraryRecordOpenSelected,pressed&&styles.pressed]}>
                {selected ? <RecordCheck checked={checked}/> : <View style={[styles.libraryRecordIcon,{backgroundColor:colors.tint}]}>
                  <AppIcon name="book" size={21} color={colors.accent}/></View>}
                <View style={styles.libraryRecordCopy}>
                  <Text style={styles.libraryRecordTitle} numberOfLines={2}>{entry.title}</Text>
                  <View style={styles.libraryRecordMeta}>
                    {!!entry.result && <View style={[styles.libraryResultBadge,{backgroundColor:tone.background}]}>
                      <Text style={[styles.libraryResultText,{color:tone.foreground}]}>{entry.result}</Text></View>}
                    <Text style={styles.libraryRecordDate} numberOfLines={1}>{recordDateLabel(entry.saved)}</Text>
                  </View>
                </View>
                <View style={styles.libraryRecordEnd}>
                  <View style={[styles.libraryPliesBadge,{backgroundColor:colors.secondarySurface}]}>
                    <Text style={styles.libraryPliesText}>{entry.plies} 手</Text></View>
                  {!selected && <AppIcon name="chevron" size={14} color={colors.secondaryText}/>}
                </View>
              </Pressable>
              {!selected && removing!==entry.id && <Pressable accessibilityRole="button" accessibilityLabel="删除"
                onPress={()=>setRemoving(entry.id)} style={({pressed})=>[styles.libraryRecordDelete,pressed&&styles.pressed]}>
                <AppIcon name="trash" size={18} color={colors.secondaryText}/>
              </Pressable>}
            </View>
            {!selected && removing===entry.id && <View style={[styles.libraryRecordConfirm,{backgroundColor:colors.secondarySurface,borderTopColor:colors.separator}]}>
              <Text style={styles.libraryConfirmText}>删除这局棋谱？</Text>
              <View style={styles.actions}>
                <Pressable accessibilityRole="button" onPress={()=>setRemoving('')}
                  style={({pressed})=>[styles.libraryConfirmButton,{backgroundColor:colors.surface,borderColor:colors.separator},pressed&&styles.pressed]}>
                  <Text style={[styles.libraryConfirmButtonText,{color:colors.text}]}>取消</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={()=>remove(entry.id)}
                  style={({pressed})=>[styles.libraryConfirmButton,{backgroundColor:colors.surface,borderColor:colors.danger},pressed&&styles.pressed]}>
                  <Text style={[styles.libraryConfirmButtonText,{color:colors.danger}]}>确认删除棋谱</Text>
                </Pressable>
              </View>
            </View>}
          </View>;
        }}/>
      {selected && !!error && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{error}</Text>}
    </View>}
    {dialog && <RecordFolderDialog file={dialog.file} folders={folders} currentFolderId={folderId}
      settings={game.settings} onClose={()=>setDialog(null)} onDone={finishImport}/>}
    {info && <RecordInfoSheet record={info.record} parsed={info.parsed}
      review={{history:info.parsed.moves,pgnHeaders:info.parsed.pgnHeaders,recordResult:info.parsed.result,annotations:info.parsed.annotations}}
      source="records" onClose={()=>setInfo(null)}/>}
    {deleteTarget && deleteTarget.id===folderId && !selfplay && <ConfirmDialog show busy={busy}
      title={`删除目录「${deleteTarget.name}」？`} message="目录中的棋谱将移到「未归档棋谱」。"
      action={busy?'删除中…':'确认删除目录'} cancel={()=>{if(!deleting.current) setDeleteTarget(null);}} confirm={removeFolder}/>}
    {selected && confirming && <ConfirmDialog show busy={busy} title={`删除选中的 ${selected.size} 局棋谱？`}
      message={'棋谱及其批注和变着将永久删除。\n此操作无法撤销。'} action={busy?'删除中…':'确认删除'}
      cancel={()=>{if(!deleting.current) setConfirming(false);}} confirm={removeSelected}/>}
    {selected && !selfplay ? <View style={[styles.bar,{backgroundColor:colors.surface,borderTopColor:colors.separator}]}><View style={styles.selectionBar}>
      <Pressable accessibilityRole="button" disabled={busy || !visible.length}
        accessibilityState={{disabled:busy || !visible.length}} onPress={()=>changeSelection(new Set(allSelected ? [] : visible.map(row=>row.id)))}
        style={({pressed})=>[styles.selectionButton,{backgroundColor:colors.secondarySurface},pressed&&styles.pressed,(busy || !visible.length)&&styles.disabled]}>
        <Text style={styles.buttonText}>{allSelected?'取消全选':'全选'}</Text>
      </Pressable>
      <Text accessibilityLiveRegion="polite" style={styles.selectionCount}>已选 {selected.size} 局</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="删除所选棋谱" disabled={busy || !selected.size}
        accessibilityState={{disabled:busy || !selected.size}} onPress={()=>setConfirming(true)}
        style={({pressed})=>[styles.selectionButton,{backgroundColor:colors.secondarySurface},pressed && styles.pressed,!selected.size && styles.disabled]}>
        <AppIcon name="trash" size={17} color={colors.danger}/>
        <Text style={[styles.buttonText,{color:colors.danger}]}>删除</Text>
      </Pressable>
    </View></View> : <Navigation/>}
  </View>;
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

function MoveAnnotation({ply,name,note,onClose,onSave}:{
  ply:number; name?:string; note:string; onClose:()=>void; onSave:(value:string)=>void|Promise<void>;
}) {
  const styles=useStyles();
  const colors=useAppearance();
  const [draft,setDraft]=useState(note);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const title=ply ? `第 ${ply} 手${name ? ' · '+name : ''}` : '起始局面';
  const close=()=>{if(!saving)onClose();};
  async function save() {
    if(saving) return;
    setSaving(true); setError('');
    try { await onSave(draft.trim()); onClose(); }
    catch(e) { setError(e instanceof Error ? e.message : '注解保存失败，请重试'); }
    finally { setSaving(false); }
  }
  return <Sheet visible onClose={close}>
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
  </Sheet>;
}

interface MoveListProps {
  notation:{turn:PieceColor;name:string}[];
  cursor:number;
  annotations:Record<number,string>;
  onPick:(ply:number)=>void;
}

function MoveList({notation,cursor,annotations,onPick}:MoveListProps) {
  const styles=useStyles();
  const {fontScale}=useWindowDimensions();
  const rowHeight=Math.max(48,Math.ceil(fontScale*24)+16);
  const list=useRef<FlatList<(typeof notation)[number]>>(null);
  const [height,setHeight]=useState(0);
  useEffect(()=>{
    if (!height || !notation.length) return;
    const centered=(cursor-0.5)*rowHeight-height/2;
    const offset=Math.max(0,Math.min(centered,notation.length*rowHeight-height));
    list.current?.scrollToOffset({offset,animated:false});
  },[cursor,height,notation.length,rowHeight]);
  return <FlatList ref={list} style={styles.moveList} data={notation} extraData={cursor}
    onLayout={e=>setHeight(e.nativeEvent.layout.height)} keyExtractor={(_,i)=>String(i)}
    getItemLayout={(_,i)=>({index:i,length:rowHeight,offset:i*rowHeight})}
    renderItem={({item,index})=>{
      const selected=cursor===index+1;
      const red=item.turn==='red';
      return <Pressable accessibilityRole="button" accessibilityState={{selected}} aria-selected={selected}
        accessibilityLabel={`第 ${index+1} 手，${red?'红方':'黑方'}，${item.name}${annotations[index+1]?'，有注解':''}`}
        onPress={()=>onPick(index+1)} style={({pressed})=>[styles.moveChoice,{height:rowHeight},(selected || pressed) && styles.highlight]}>
        <Text style={styles.moveIndex}>{index+1}.</Text>
        <Text style={red?styles.redSide:styles.status}>{red?'红方':'黑方'}</Text>
        <Text style={selected ? styles.buttonText : styles.moveName}>{item.name}</Text>
        {!!annotations[index+1] && <Text style={styles.recordDate}>有注解</Text>}
      </Pressable>;
    }}/>;
}

function MovePicker({onClose,onPick,...props}:MoveListProps & {onClose:()=>void}) {
  const styles=useStyles();
  const {height}=useWindowDimensions();
  const sheetHeight=Math.min(height*0.78,600);
  return <Sheet visible onClose={onClose} style={{height:sheetHeight}}>
    <View style={styles.header}><Text accessibilityRole="header" style={styles.heading}>着法列表</Text>
      <Button label="关闭" onPress={onClose}/></View>
    <MoveList {...props} onPick={ply=>{onPick(ply);onClose();}}/>
  </Sheet>;
}

export function RecordReviewScreen() {
  const {id,source,batch,gameId,number,folder}=useLocalSearchParams<{id:string;source?:string;batch?:string;gameId?:string;number?:string;folder?:string}>();
  return <RecordReview key={id} {...{id,source,batch,gameId,number,folder}}/>;
}

type ReviewPosition = {lineIndex:number;ply:number};
type LiveStudy = {record:SavedRecord;ply:number};

function RecordReview({id,source,batch,gameId,number,folder,liveStudy,onReturn,replayOptions}:{
  id:string;source?:string;batch?:string;gameId?:string;number?:string;folder?:string;liveStudy?:LiveStudy;onReturn?:()=>void;
  replayOptions?:(close:(afterDismiss?:()=>void)=>void,lineIndex:number,cursor:number)=>ReactNode;
}) {
  const styles=useStyles();
  const palette=useAppearance();
  const {game}=useSession();
  const home=source==='home';
  const fromReplay=source==='replay' || !!liveStudy;
  const destination=home?'/' : fromReplay?'/replay' : source==='selfplay'?{pathname:'/records' as const,params:{tab:'selfplay',batch}}:
    folder?{pathname:'/records' as const,params:{folder}}:'/records';
  const [loadedReview,setReview]=useState<ReturnType<typeof readGameRecord>['restored'] | null>(null);
  const [record,setRecord]=useState<SavedRecord|null>(null);
  const [localCopy,setLocalCopy]=useState(false);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const [cursor,setCursor]=useState(0);
  const {view}=useLocalSearchParams<{view?:string}>();
  const page:ReviewPage=view==='trend' || view==='analysis' ? view : 'record';
  const layout=useWindowLayout();
  const {roomy,split,fontScale}=layout;
  const [analysisMode,setAnalysisMode]=useState<ReviewAnalysisMode>('normal');
  const [trendHeight,setTrendHeight]=useState(0);
  const [showAnalysisArrow,setShowAnalysisArrow]=useState(true);
  const [lineIndex,setLineIndex]=useState(-1);
  const [parsed,setParsed]=useState<GameRecord|null>(null);
  const [dialog,setDialog]=useState<'jump'|'variation'|'trendTime'|'trendReport'|'moves'|'editNote'|'info'|null>(null);
  const [noteExpanded,setNoteExpanded]=useState(false);
  const [studyOrigin,setStudyOrigin]=useState<ReviewPosition|null>(null);
  const [selected,setSelected]=useState<GridPoint|null>(null);
  const [feedback,setFeedback]=useState('');
  const [saving,setSaving]=useState(false);
  const [conflict,setConflict]=useState(false);
  const writing=useRef<symbol|null>(null);
  const mainOnly=page==='trend';
  const [openOnMain]=useState(mainOnly);
  // Never send a variation to the trend engine while changing pages or restoring a saved position.
  const review=mainOnly && lineIndex!==-1 ? null : loadedReview;
  const lines=mainOnly ? undefined : parsed?.variations;
  const analysis=useReviewAnalysis(review,page,cursor,page==='analysis'?analysisMode:'normal',game.settings.analysisEngine);
  const {playing,toggle,stop,select:seek}=useReplayPlayback(cursor,review?.history.length??0,setCursor);
  const {previous,next}=useMemo(()=>dialog==='jump' && lines?.length
    ? variationNeighbors(lines,lineIndex,cursor,parsed?.moves.length) : {previous:null,next:null},
    [dialog,lines,lineIndex,cursor,parsed?.moves.length]);
  const forks=useMemo(()=>lines?.length && parsed && review ? variationForks(parsed,lineIndex,review.history,
    review.history.length ? undefined : encode(review.pieces)) : [],[lines,parsed,lineIndex,review]);
  const studyInput=useMemo(()=>review && !mainOnly ? studyBoardInput(review,cursor,selected) : null,[review,cursor,selected,mainOnly]);
  const upcomingFork=forks.find(fork=>fork.ply===cursor+1);
  const boardArrows=useMemo(()=>upcomingFork?.choices.flatMap(({move,name,lineIndex},i)=>
    move?[{...move,name,lineIndex,number:i+1}]:[]),[upcomingFork]);
  // Keep the decoded record and playback cursor when only the viewing direction changes.
  const [recordSettings]=useState(game.settings);
  useEffect(()=>{
    const request=new AbortController();
    setReview(null); setRecord(null); setLocalCopy(false); setError(''); setCursor(0); stop();
    setParsed(null); setLineIndex(-1); setDialog(null); setNoteExpanded(false);
    setSelected(null); setFeedback(''); setStudyOrigin(null); setConflict(false); setSaving(false);
    async function open() {
      const saved=await loadRecord(id);
      if(request.signal.aborted) return;
      const local=saved??liveStudy?.record;
      if(local) {
        const parsed=parseRecordText(local.body);
        const savedPosition=getReviewPosition(parsed);
        const position=liveStudy || openOnMain ? {lineIndex:-1,ply:Math.min(liveStudy?.ply??savedPosition.ply,parsed.moves.length)} : savedPosition;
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
  },[id,source,batch,gameId,number,recordSettings,retry,stop,liveStudy,openOnMain]);
  useEffect(()=>{
    if(!mainOnly || lineIndex===-1 || !parsed) return;
    stop(); setSelected(null); setDialog(null); setStudyOrigin(null);
    try {
      setReview(restoreGameRecord(parsed,recordSettings,'replay').restored);
      setCursor(ply=>Math.min(ply,parsed.moves.length)); setError('');
    } catch(e) {
      setReview(null); setError(e instanceof Error?e.message:'无法读取主线');
    }
    setLineIndex(-1);
  },[mainOnly,lineIndex,parsed,recordSettings,stop]);
  const position = review?.history[cursor] ?? review;
  const notice=useMemo(()=>review ? reviewCheckNotice(review,cursor) : null,[review,cursor]);
  const lastStep=review?.history[cursor-1];
  const trendMove=page==='trend' && review ? reviewTrendMove(review.history,analysis.points,cursor) : undefined;
  const replaySound=useMemo<{kind:MoveSound} | undefined>(()=>{
    if(!lastStep) return undefined;
    const {row,col}=lastStep.move.to;
    return {kind:notice==='将军' ? 'check' : lastStep.before[row][col] ? 'capture' : 'move'};
  },[lastStep,notice]);
  useGameAudio(false,game.settings.soundEffects,replaySound,notice==='绝杀');
  const notation=useMemo(()=>review?.history.map(({move:{from,to},before,turn})=>({turn,
    name:moveToString({fx:from.col,fy:from.row,tx:to.col,ty:to.row,piece:before[from.row][from.col]})}))??[],[review?.history]);
  function pauseReview() {
    stop(); setNoteExpanded(false); setDialog(null);
  }
  function openInfo() {
    stop(); setNoteExpanded(false); setSelected(null); setDialog('info');
  }
  function select(ply:number) {
    if(writing.current) return;
    setDialog(null); setNoteExpanded(false); setSelected(null); setFeedback(''); seek(ply);
  }
  function selectPage(next:ReviewPage) {
    if(next===page) return;
    pauseReview(); setSelected(null); setFeedback(''); router.setParams({view:next});
  }
  function selectLine(index:number,ply?:number) {
    if(writing.current || !parsed || (index!==-1 && !lines?.[index])) return;
    pauseReview();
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
  function chooseFork() {
    if(!upcomingFork || writing.current) return;
    pauseReview(); setSelected(null);
    const [only]=upcomingFork.choices;
    if(upcomingFork.choices.length===1 && only.move) selectLine(only.lineIndex,only.ply);
    else setDialog('variation');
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
    const remaining=change.remap({lineIndex,ply:cursor});
    const target=remaining ?? change;
    // A surviving line only changes index. Keep its board, move audio and analysis intact.
    const restored=remaining && review ? review : restoreGameRecord(recordLine(change.record,target.lineIndex),recordSettings,'replay').restored;
    return persist(change.record,()=>{
      setReview(restored); setLineIndex(target.lineIndex); setCursor(target.ply);
      setStudyOrigin(dialog==='variation' && studyOrigin ? change.remap(studyOrigin) : null);
      setSelected(null); setError(''); setFeedback('已删除分支');
      // Removing one choice leaves the picker useful only if there are still alternatives.
      if(dialog==='variation' && upcomingFork && upcomingFork.choices.length<=2) setDialog(null);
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
  const reply=analysis.result?.reply;
  const showPrediction=page==='analysis' && showAnalysisArrow && !selected;
  function reanalyze() {
    pauseReview();
    analysis.reanalyze();
  }
  function openTrendTime() {
    stop(); setDialog('trendTime');
  }
  const note=review?.annotations[cursor]??'';
  const preview=note.trim();
  // Reserve the same space on every ply and branch of an annotated record.
  const hasNotes=useMemo(()=>{
    const annotated=(line:{annotations?:Record<number,string>})=>Object.values(line.annotations??{}).some(text=>text.trim());
    return parsed && (annotated(parsed) || parsed.variations?.some(annotated));
  },[parsed]);
  const aboveBoard=page==='record' && hasNotes ? {
    minHeight:notePreviewHeight(layout.height,fontScale),
    render:(height:number)=>!!preview && <ReplayNote key={lineIndex+':'+cursor} text={preview}
      height={height} fontScale={fontScale} expanded={noteExpanded} onToggle={()=>{stop();setDialog(null);setNoteExpanded(!noteExpanded);}}/>,
  } : undefined;
  const moveName=notation[cursor-1]?.name;
  const shortHeader=(split ? layout.railWidth : layout.width) < 300*fontScale;
  const title=page==='trend'?'局势图':page==='analysis'?'自我分析':liveStudy?'打谱':record?.title??'棋谱';
  const header=<View style={[styles.reviewHeader,roomy && styles.tabletHeader,split && styles.railHeader]}>
    <Pressable accessibilityRole="button" accessibilityLabel={home?'返回首页':liveStudy?'返回对局':fromReplay?'返回打谱':'返回棋谱列表'}
      style={styles.iconButton} onPress={()=>{if(onReturn) onReturn(); else router.dismissTo(destination);}}>
      <AppIcon name="back" color={palette.accent} size={20}/>
    </Pressable>
    <Text numberOfLines={1} accessibilityRole="header" style={styles.reviewTitle}>{title}</Text>
    {trendMove?.grade && <Text numberOfLines={1} adjustsFontSizeToFit style={styles.status}>
      {shortHeader ? trendMove.grade : moveName+' · '+trendMove.grade}
    </Text>}
    {review && <Text numberOfLines={1} style={styles.status}>{page==='record' && moveName?moveName+' · ':''}{cursor} / {review.history.length} 手</Text>}
    {record && <Pressable accessibilityRole="button" accessibilityLabel="棋谱信息" accessibilityHint="查看棋谱名称、结果和对局标签"
      style={styles.iconButton} onPress={openInfo}>
      <AppIcon name="info" color={palette.accent} size={20}/>
    </Pressable>}
  </View>;
  const renderTrend=review && page==='trend' ? (height:number)=>
    <TrendPanel height={height} points={analysis.points} cursor={cursor} length={review.history.length}
      onSelect={select} error={analysis.error} onRetry={analysis.retry}
      refreshing={analysis.refreshing} onReanalyze={reanalyze} onReanalyzeAll={()=>{pauseReview();analysis.reanalyzeAll();}}
      onOpenReport={()=>{stop();setDialog('trendReport');}}
      timeMs={analysis.timeMs} onOpenTime={openTrendTime} analyzingPly={analysis.analyzingPly} onStop={analysis.stopAnalysis}
      engine={analysisEngineName(game.settings.analysisEngine)}/> : undefined;
  const details=<>
    {review && page==='analysis' && <SelfAnalysisPanel result={analysis.result} turn={position?.turn??review.turn} busy={analysis.busy}
      error={analysis.error} onRetry={analysis.retry} refreshing={analysis.refreshing} onReanalyze={reanalyze}
      engine={analysisEngineName(game.settings.analysisEngine)}
      onPlayMove={best && !saving && !conflict ? ()=>studyPress(best.to,best.from) : undefined}/>}
    {roomy && review && page==='record' && !notation.length && <Text style={styles.status}>在棋盘上走子，开始推演。着法会按顺序显示在这里。</Text>}
    {!!feedback && <Text accessibilityLiveRegion="polite" style={styles.status}>{feedback}</Text>}
    {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
    {conflict && <Button label="重新载入最新棋谱" onPress={()=>setRetry(v=>v+1)}/>}
    {!review && (error ? <Button label="重新加载棋谱" onPress={()=>setRetry(v=>v+1)}/> : <Text style={styles.status}>正在读取棋谱…</Text>)}
  </>;
  const footer=review && <View style={[styles.reviewFooter,split && styles.railBar]}>
    <ReplayNavigation cursor={cursor} length={review.history.length} onSelect={select} playing={playing} saving={saving}
      onToggle={()=>{setDialog(null);setNoteExpanded(false);setSelected(null);setFeedback('');toggle();}}
      jumpOpen={dialog==='jump'} onToggleJump={()=>{stop();setNoteExpanded(false);setDialog(dialog==='jump'?null:'jump');}}
      onFork={upcomingFork ? chooseFork : undefined}/>
    <ReviewMenu page={page} onSelectPage={selectPage} showPages={!roomy} lines={lines} lineIndex={lineIndex} onSelectLine={selectLine}
      trendTimeMs={analysis.timeMs} onOpenTime={openTrendTime}
      mode={analysisMode} onModeChange={setAnalysisMode} showHints={showAnalysisArrow} onShowHintsChange={setShowAnalysisArrow}
      analysisEngine={game.settings.analysisEngine} onAnalysisEngineChange={game.setAnalysisEngine}
      onOpen={pauseReview}>{close=><>
        {record && <Text style={styles.recordTitle}>{record.title}</Text>}
        {(review.pgnHeaders?.Red || review.pgnHeaders?.Black) && <Text style={styles.status}>
          {[review.pgnHeaders.Red && '红方 '+review.pgnHeaders.Red,review.pgnHeaders.Black && '黑方 '+review.pgnHeaders.Black,
            review.recordResult && review.recordResult!=='*' && resultLabel(review.recordResult)].filter(Boolean).join(' · ')}
        </Text>}
        <Button label="棋谱信息" onPress={()=>close(openInfo)}/>
        <Button label="着法列表" disabled={!notation.length} onPress={()=>close(()=>setDialog('moves'))}/>
        <Button label={preview?'编辑注解':'添加注解'} disabled={saving || conflict} onPress={()=>close(()=>setDialog('editNote'))}/>
        <Button label="翻转棋盘" onPress={()=>{game.flipBoard();close();}}/>
        <Button label="保存棋局" disabled={saving || conflict} onPress={()=>{close();void savePosition();}}/>
        {!mainOnly && studyOrigin && <Button label="返回原谱" disabled={saving} onPress={()=>{
          selectLine(studyOrigin.lineIndex,studyOrigin.ply);setStudyOrigin(null);close();
        }}/>}
        {parsed && lineIndex>=0 && !conflict && <DeleteReviewBranch key={lineIndex} index={lineIndex} record={parsed} onDelete={deleteBranch} onDone={close}/>}
        {record && parsed && <PgnActions key={record.id+':'+lineIndex} record={record} parsed={parsed} lineIndex={lineIndex}/>}
        {replayOptions?.(close,lineIndex,cursor)}
    </>}</ReviewMenu>
  </View>;
  const toolbarHeight=Math.max(44,Math.ceil(24*fontScale))+8;
  // Two touch rows, the plot separator and the card's vertical padding.
  const trendControls=2*Math.max(44,Math.ceil(24*fontScale))+12+StyleSheet.hairlineWidth;
  const minPanelHeight=renderTrend ? 104+trendControls+(roomy?84:0) : roomy ? 232 : page==='analysis'
    ? toolbarHeight+Math.ceil(22*fontScale)+52 : Math.max(60,Math.ceil(24*fontScale)+8);
  function panel() {
    const moves=roomy && review && notation.length>0 && (split || page==='record');
    // In the rail the title, page picker, move list and footer all share the window height.
    const plotHeight=Math.floor(Math.max(88,Math.min(240,trendHeight-trendControls)));
    const summaryStyle=moves && renderTrend ? {flex:1.75,minHeight:104+trendControls,maxHeight:240+trendControls}
      : moves ? styles.reviewNotes : styles.panelScroll;
    return <View style={[styles.panelScroll,roomy && styles.reviewPanel]}>
      {roomy && <ReviewPagePicker page={page} onSelectPage={selectPage}/>}
      <ScrollView key={renderTrend ? 'trend' : 'details'} style={summaryStyle} keyboardShouldPersistTaps="handled"
        onLayout={renderTrend ? e=>setTrendHeight(e.nativeEvent.layout.height) : undefined}>
        <View style={!roomy && styles.reviewSummary}>{renderTrend?.(plotHeight)}{details}</View>
      </ScrollView>
      {moves && <MoveList notation={notation} cursor={cursor} annotations={review.annotations} onPick={select}/>}
      {review && dialog==='jump' && <ReplayJumpMenu cursor={cursor} length={review.history.length} saving={saving}
        mainOnly={mainOnly} onSelect={select} onClose={()=>setDialog(null)}
        onPreviousVariation={previous ? ()=>select(previous.ply) : undefined}
        onNextVariation={next ? ()=>select(next.ply) : undefined}/>}
    </View>;
  }
  return <>
    <BoardWorkspace layout={layout} header={header} aboveBoard={aboveBoard} footer={footer} fullBleed minPanelHeight={minPanelHeight} panel={panel}>{boardWidth=>review && position &&
      <View style={styles.boardShadow}><Board maxWidth={boardWidth} darkAppearance={palette.darkBoard} flipped={game.settings.flipped}
        variationArrows={page==='record' && !selected ? boardArrows : undefined}
        onSelectVariation={page==='record' && upcomingFork?index=>selectLine(index,upcomingFork.ply):undefined}
        trendMove={trendMove}
        numberPredictions={showPrediction}
        prediction={showPrediction ? best : undefined}
        predictedReply={showPrediction && reply && 'move' in reply ? reply.move : undefined}
        onPressPoint={page==='trend' ? undefined : studyPress} showTargets={game.settings.showTargets!==false}
        state={{pieces:position.pieces,turn:position.turn,selected,legalTargets:studyInput?.legalTargets??[],lastMove:lastStep?.move}}/>
        {dialog==='jump' && <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={()=>setDialog(null)}/>}
        {notice && <CheckNotice label={notice} key={lineIndex+':'+cursor+':'+notice}/>}
      </View>}
    </BoardWorkspace>
    {review && page==='trend' && dialog==='trendReport' && <TrendReport review={review} title={record?.title ?? '象棋对局'}
      engine={game.settings.analysisEngine} scan={analysis} onSelect={select} onClose={()=>setDialog(null)}/>}
    {dialog==='trendTime' && <TrendTimePicker timeMs={analysis.timeMs} onClose={()=>setDialog(null)}
      onApply={ms=>{analysis.setTimeMs(ms);setDialog(null);}}/>}
    {dialog==='variation' && upcomingFork && parsed && <VariationPicker fork={upcomingFork} record={parsed} onPick={selectLine}
      onDelete={conflict ? undefined : deleteBranch} onClose={()=>setDialog(null)}/>}
    {review && dialog==='moves' && <MovePicker notation={notation} cursor={cursor} annotations={review.annotations} onPick={select} onClose={()=>setDialog(null)}/>}
    {dialog==='editNote' && <MoveAnnotation ply={cursor} name={moveName} note={note} onSave={saveNote} onClose={()=>setDialog(null)}/>}
    {record && review && dialog==='info' && <RecordInfoSheet record={record} review={review} parsed={parsed}
      source={source} live={!!liveStudy} onClose={()=>setDialog(null)}/>}
  </>;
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
  async function importGame(previous:boolean,close:(afterDismiss?:()=>void)=>void) {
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
        close(()=>setStudyImport({file:{name,data},folders}));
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
  const {columns}=useWindowLayout();
  const styles=useStyles();
  const {reviewFromStart,game,hold,setHold,dialog,setDialog,editing,setEditing}=useSession();
  const {analysisScore,lastAI}=game;
  const bookTiming = Platform.OS==='web' && !game.finished && game.settings.showScore && lastAI?.sample.ply===game.length &&
    lastAI.sample.source==='book' ? lastAI.sample.timing : undefined;
  const path=usePathname();
  const display=useFullscreenBoard();
  const [menu,setMenu]=useState(false);
  const [menuAction,setMenuAction]=useState<'resign'|'restart'|null>(null);
  const [openResultId,setOpenResultId]=useState<string|null>(null);
  const showResult=path==='/game' && game.cursor===null && game.finished && !editing && !menu && !dialog &&
    openResultId===game.id;
  const [showSamples,setShowSamples]=useState(false);
  const [draft, setDraft] = useState<Settings>(game.settings);
  const [timeDraft,setTimeDraft] = useState(()=>editMoveTime(game.settings));
  const time = selectedMoveTime(timeDraft);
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
  function swapAndReplay() {
    dismissResult();
    game.rematch?.();
    setHold(false);
  }
  function open(mode: 'new' | 'settings') {
    setDraft(game.settings);
    setTimeDraft(editMoveTime(game.settings));
    setSide(mode === 'new' ? opening : game.turn);
    setDialog(mode);
  }
  function confirm() {
    if (!time) return;
    if (dialog === 'new') setOpening(side);
    game.apply({...draft,...time}, side, dialog === 'new');
    setDialog(null);
    setHold(false);
  }
  return (
    <>
      {editing ? <SetupEditor initial={game.state.pieces} side={game.turn} onCancel={()=>setEditing(false)}
          onSave={(pieces,turn)=>{game.startSetup(pieces,turn);setEditing(false);setHold(false);}} /> :
      <BoardScreen display={display} bar={<>
        <BoardAction icon="menu" label="菜单" onPress={()=>{setMenuAction(null);setMenu(true);}}/>
        <BoardAction icon="sliders" label="设置" onPress={()=>{setMenuAction(null);open('settings');}}/>
        <BoardAction icon="undo" label="悔棋" disabled={!game.canUndo} onPress={undo}/>
        <BoardAction icon="book" label="打谱" onPress={()=>router.push('/replay')}/>
        <BoardAction icon="hint" label="提示" disabled={game.finished || game.settings[game.turn]==='ai'} onPress={game.requestHint}/>
      </>}>
          {game.finished && <View style={styles.actions}><SaveRecordButton key={game.id}/>
            {game.rematch && <Button label="换色再战" onPress={swapAndReplay}/>}
            <Button label="对局结果" onPress={()=>setOpenResultId(game.id)}/>
            <Button label="复盘本局" onPress={reviewFromStart}/></View>}
          {game.engineError && <View style={styles.settingBlock}>
            <Text accessibilityRole="alert" style={styles.engineAlert}>{game.engineError}</Text>
            <View style={styles.actions}>
              <Button label={`重试 ${engineLabels[game.engine]} 行棋`} onPress={game.retry}/>
              <Button label="切换引擎" onPress={()=>open('settings')}/>
            </View>
          </View>}
          {hold && <Button label="继续对局" onPress={()=>setHold(false)}/>}
          {bookTiming?.path==='local' && <Text style={styles.status}>
            {bookTiming.tablebase?'在线精确残局表':'在线残局库'} · 上一手{lastAI?.turn==='red'?'红':'黑'}方{lastAI?.name}
            {bookTiming.tablebase && `　${tableResultText(bookTiming.tablebase)}`}
          </Text>}
          {analysisScore &&
            <Text>{analysisScore.engine} {analysisScore.previous ? '上次评估' : '评估'}　评分 {formatScore(analysisScore.score, analysisScore.turn)}　深度 {analysisScore.depth} 层</Text>}
          {game.showCandidatePanel && <MoveAnalysis moves={game.candidates} turn={game.turn}
            computer={game.settings[game.turn] === 'ai'} />}
          {game.showHints && <View>
            <Text style={styles.label}>走法提示</Text>
            <Text>{game.hintText}</Text>
          </View>}
      </BoardScreen>}
      <Sheet visible={menu || showResult} onClose={menu ? ()=>setMenu(false) : dismissResult}>
        {showResult && <>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.heading}>对局结束</Text>
            <Button label="查看棋盘" onPress={dismissResult}/>
          </View>
          <ScrollView style={styles.settingsScroll} contentContainerStyle={styles.form}>
            <Text style={styles.recordTitle}>{game.status}</Text>
            {game.settings.red==='ai' && game.settings.black==='ai' && <Text>{engineMatchLabel(game.settings)}</Text>}
            <Text style={styles.status}>共 {game.length} 手{game.started && game.updated ? ' · 用时 '+durationText(game.updated-game.started) : ''}</Text>
            {game.canUndo && <Primary label="悔棋重走" onPress={undo}/>}
            {game.rematch && <Button label="换色再战" onPress={swapAndReplay}/>}
            <Button label="复盘本局" onPress={reviewResult}/>
            <Button label="再来一局" onPress={()=>{game.apply(game.settings,'red',true);setHold(false);}}/>
          </ScrollView>
        </>}
        {menu && <ScrollView contentContainerStyle={styles.form}>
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
          <Button label="全屏棋盘" onPress={()=>{setMenu(false);display.enter();}}/>
          <Button label="保存并返回首页" onPress={()=>{setMenu(false);router.replace('/');}}/>
          {!game.finished && <Button label="认输" onPress={()=>setMenuAction('resign')}/>}
          <SaveRecordButton label="保存对局" secondary/>
          <Button label="我的棋谱" onPress={()=>{setMenu(false);router.push('/records');}}/>
          <Primary label="开始新局" onPress={()=>{setMenu(false);open('new');}}/>
          <Button label="重开本局" onPress={()=>setMenuAction('restart')}/>
          <Button label="摆设棋局" onPress={()=>{setMenu(false);setEditing(true);}}/>
          <Button label="关闭" onPress={()=>setMenu(false)}/></>}
        </ScrollView>}
      </Sheet>
      <Sheet visible={!!dialog} onClose={()=>setDialog(null)} style={columns && {maxWidth:940}}>
        <ScrollView style={styles.settingsScroll} contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={styles.heading}>{dialog === 'new' ? '开始新局' : '对局设置'}</Text>
          <View style={columns ? entryStyles.columns : styles.formStack}>
            <View style={columns ? entryStyles.column : styles.formStack}>
              {(['red', 'black'] as const).map(color =>
                <Choice key={color} label={color === 'red' ? '红方' : '黑方'} options={['玩家', 'AI 电脑']}
                  value={draft[color] === 'human'} change={human => setDraft({ ...draft, [color]: human ? 'human' : 'ai' })} />)}
              <Choice label={dialog === 'new' ? '先手方' : '行棋方'} options={['红方', '黑方']}
                value={side === 'red'} change={red => setSide(red ? 'red' : 'black')} />
              <EngineChoices settings={draft} change={patch=>setDraft(current=>({...current,...patch}))}/>
              <AnalysisEngineChoices value={draft.analysisEngine} change={analysisEngine=>setDraft(current=>({...current,analysisEngine}))}/>
              {usesCpp && ((draft.red==='ai' && draft.redEngine!=='js') || (draft.black==='ai' && draft.blackEngine!=='js')) &&
              <View style={styles.row}><Text style={styles.label}>C++ 线程</Text>
                {(['auto', 1, 2, 4] as const).map(n => <Pressable key={n} accessibilityRole="radio"
                  aria-checked={draft.cppThreads === n} accessibilityState={{checked:draft.cppThreads === n}} onPress={() => setDraft({...draft, cppThreads:n})}
                  style={[styles.option, draft.cppThreads === n && styles.active]}>
                  <Text style={draft.cppThreads === n && styles.activeText}>{n === 'auto' ? '自动' : n + ' 线程'}</Text>
                </Pressable>)}
              </View>}
              <TimeSetting draft={timeDraft} change={setTimeDraft}/>
            </View>
            <View style={columns ? entryStyles.column : styles.formStack}>
              <Choice label="预测箭头" options={['开','关']} value={draft.predictionArrow}
                change={predictionArrow=>setDraft({...draft,predictionArrow})}/>
              <Choice label="候选着法面板" options={['开','关']} value={draft.candidatePanel}
                change={candidatePanel=>setDraft({...draft,candidatePanel})}/>
              <Choice label="显示评分" options={['开','关']} value={draft.showScore}
                change={showScore=>setDraft({...draft,showScore})}/>
              <Choice label="AI 解说" options={['开','关']} value={draft.commentary === true}
                change={commentary=>setDraft({...draft,commentary})}/>
              <Choice label="走法提示" options={['开', '关']} value={draft.hints}
                change={hints => setDraft({ ...draft, hints })} />
              {draft.red!==draft.black && gameEngine(draft, side)!=='js' && <PonderSetting enabled={draft.ponder===true}
                change={ponder=>setDraft(current=>({...current,ponder}))}/>}
              {dialog === 'settings' && <>
                {usesOpeningBooks(draft, side) && <BookSettings settings={draft} change={patch=>setDraft(current=>({...current,...patch}))}/>}
                <Choice label="背景音乐" options={['开', '关']} value={draft.music}
                  change={music => setDraft({ ...draft, music })} />
                <Choice label="行棋音效" options={['开', '关']} value={draft.soundEffects}
                  change={soundEffects => setDraft({ ...draft, soundEffects })} />
              </>}
            </View>
          </View>
          {dialog === 'settings' && <View>
            <Text style={styles.heading}>AI 性能采样（{game.samples.length}/30）</Text>
            <Text>记录最近的 AI 搜索和备用着法。整步耗时从本次思考开始计至提交落子。</Text>
            {game.samples.length > 0 && <Text selectable>{sampleSummary(game.samples)}</Text>}
            {game.samples.length > 0 && <Button label={showSamples ? '收起采样数据' : '查看采样数据'} onPress={() => setShowSamples(!showSamples)} />}
            {showSamples && <Text selectable>{JSON.stringify(game.samples)}</Text>}
            {game.samples.map((s, i) => <Text selectable key={i}>
              {s.ply}. {s.turn==='red'?'红':'黑'} {s.name}　{searchLabel(s.timing)}{s.timing?.path==='worker'?' Worker':s.timing?.path==='sync'?' 同步':''}{s.timing?.workers ? ' ×' + s.timing.workers : ''}　{s.timing?.tablebase ? tableResultText(s.timing.tablebase) : s.timing?.graph ? `残局图 · ${s.timing.graph.positions} 局面 · ${s.timing.graph.cached ? '复用' : '首次求解'}` : `${s.depth} 层`}　预算 {s.timing?.budget ?? '—'} ms　搜索 {s.timing?.searchMs ?? '—'} ms　整步 {s.totalMs} ms{s.timing?.ponderMs !== undefined ? `　采用预搜 · ${s.timing.ponderMs} ms` : ''}{s.source === 'backup' ? '（备用）' : ''}
            </Text>)}
          </View>}
        </ScrollView>
        <View style={styles.dialogFooter}>
          <Pressable accessibilityRole="button" style={styles.cancelButton} onPress={()=>setDialog(null)}>
            <Text style={styles.cancelText}>取消</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={!time} accessibilityState={{disabled:!time}}
            style={[styles.confirmButton,!time && styles.disabled]} onPress={confirm}>
            <Text style={styles.confirmText}>确定</Text>
          </Pressable>
        </View>
      </Sheet>
    </>
  );
}

function createStyles(p:AppAppearance) {
  return StyleSheet.create({
    screen:{flex:1,backgroundColor:p.bg},
    root:{flex:1,backgroundColor:p.bg},
    expandedPage:{maxWidth:1024,gap:20,paddingHorizontal:32,paddingTop:24},
    pageContent:{width:'100%',maxWidth:800,alignSelf:'center',paddingHorizontal:20,paddingTop:14,paddingBottom:36,gap:14},
    homePageContent:{paddingTop:20},
    largeTitleRow:{minHeight:59,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
    largeTitle:{fontSize:33,lineHeight:42,fontWeight:'700',letterSpacing:-1.2,color:p.text},
    libraryTitle:{width:'100%',maxWidth:800,alignSelf:'center',paddingHorizontal:20,paddingTop:14,minHeight:79,flexWrap:'wrap',
      flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
    libraryTabs:{width:'92%',maxWidth:768,alignSelf:'center',flexDirection:'row',padding:4,marginTop:16,marginBottom:10,borderRadius:16,backgroundColor:p.secondarySurface},
    libraryTab:{flex:1,minHeight:44,alignItems:'center',justifyContent:'center',borderRadius:12}, libraryTabActive:{backgroundColor:p.surface},
    librarySections:{gap:12},
    libraryContent:{paddingHorizontal:16,paddingTop:10,paddingBottom:28,gap:12},
    selectionBar:{width:'100%',maxWidth:800,paddingHorizontal:8,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
    selectionButton:{minHeight:40,paddingHorizontal:14,borderRadius:20,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:6},
    selectionCount:{fontSize:14,fontWeight:'600',color:p.secondaryText,fontVariant:['tabular-nums']},
    folderGroup:{borderRadius:18,overflow:'hidden',borderWidth:StyleSheet.hairlineWidth},
    folderRow:{minHeight:64,paddingHorizontal:14,paddingVertical:8,flexDirection:'row',alignItems:'center',gap:12,
      borderBottomWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    folderRowLast:{borderBottomWidth:0},
    folderIcon:{width:38,height:38,borderRadius:11,alignItems:'center',justifyContent:'center'},
    folderName:{flex:1,fontSize:16,fontWeight:'600',color:p.text},
    folderBack:{alignSelf:'flex-start',minHeight:44,paddingHorizontal:13,borderRadius:22,flexDirection:'row',alignItems:'center',gap:4},
    folderBackText:{fontSize:15,fontWeight:'600',color:p.accent},
    folderDeleteButton:{minHeight:44,paddingHorizontal:14,borderRadius:22,alignItems:'center',justifyContent:'center'},
    sectionHeading:{flexDirection:'row',alignItems:'center',gap:8,minHeight:44},
    librarySectionTitle:{fontSize:17,fontWeight:'700',color:p.text},
    libraryFolderTitle:{fontSize:22,fontWeight:'700',lineHeight:28,color:p.text},
    countBadge:{minWidth:24,height:24,paddingHorizontal:7,borderRadius:12,alignItems:'center',justifyContent:'center'},
    countBadgeText:{fontSize:12,fontWeight:'600',fontVariant:['tabular-nums']},
    filterRow:{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:8},
    filterChip:{minHeight:38,paddingHorizontal:13,borderRadius:19,flexDirection:'row',alignItems:'center',gap:6,borderWidth:StyleSheet.hairlineWidth},
    filterChipLabel:{fontSize:14,fontWeight:'600'},
    filterChipCount:{fontSize:12,fontWeight:'600',fontVariant:['tabular-nums']},
    libraryNotice:{minHeight:38,paddingHorizontal:12,paddingVertical:8,borderRadius:12,flexDirection:'row',alignItems:'center',gap:8},
    libraryNoticeText:{flex:1,fontSize:13,fontWeight:'500',lineHeight:19},
    libraryRecordCard:{borderRadius:18,borderWidth:StyleSheet.hairlineWidth,overflow:'hidden'},
    libraryRecordMain:{flexDirection:'row',alignItems:'center'},
    libraryRecordOpen:{flex:1,minWidth:0,minHeight:82,flexDirection:'row',alignItems:'center',gap:12,paddingLeft:14,paddingRight:4,paddingVertical:12,userSelect:'none'},
    libraryRecordOpenSelected:{paddingRight:14},
    libraryRecordIcon:{width:42,height:42,borderRadius:12,alignItems:'center',justifyContent:'center'},
    libraryRecordCopy:{flex:1,minWidth:0,gap:6},
    libraryRecordTitle:{fontSize:17,fontWeight:'600',lineHeight:22,color:p.text},
    libraryRecordMeta:{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:7},
    libraryResultBadge:{minHeight:22,paddingHorizontal:7,borderRadius:7,alignItems:'center',justifyContent:'center'},
    libraryResultText:{fontSize:12,fontWeight:'600'},
    libraryRecordDate:{fontSize:13,lineHeight:18,color:p.secondaryText,fontVariant:['tabular-nums']},
    libraryRecordEnd:{flexDirection:'row',alignItems:'center',gap:2,flexShrink:0,paddingRight:2},
    libraryPliesBadge:{minHeight:26,paddingHorizontal:8,borderRadius:8,alignItems:'center',justifyContent:'center'},
    libraryPliesText:{fontSize:12,fontWeight:'600',color:p.secondaryText,fontVariant:['tabular-nums']},
    libraryRecordDelete:{width:44,height:44,marginLeft:4,marginRight:2,alignItems:'center',justifyContent:'center',borderLeftWidth:StyleSheet.hairlineWidth,borderLeftColor:p.separator},
    libraryRecordConfirm:{borderTopWidth:StyleSheet.hairlineWidth,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8,paddingHorizontal:14,paddingVertical:10},
    libraryConfirmText:{fontSize:14,color:p.secondaryText},
    libraryConfirmButton:{minHeight:36,paddingHorizontal:12,borderRadius:10,borderWidth:StyleSheet.hairlineWidth,alignItems:'center',justifyContent:'center'},
    libraryConfirmButtonText:{fontSize:14,fontWeight:'600'},
    libraryEmpty:{marginTop:8,borderRadius:18,borderWidth:StyleSheet.hairlineWidth,alignItems:'center',paddingHorizontal:24,paddingVertical:32,gap:10},
    libraryEmptyIcon:{width:54,height:54,borderRadius:17,alignItems:'center',justifyContent:'center'},
    libraryEmptyTitle:{fontSize:17,fontWeight:'700',textAlign:'center'},
    libraryEmptyDetail:{fontSize:14,lineHeight:21,textAlign:'center',maxWidth:280},
    header:{minHeight:54,paddingHorizontal:16,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
    heading:{fontSize:21,fontWeight:'700',letterSpacing:-0.5,color:p.text},
    sectionTitle:{fontSize:17,fontWeight:'600',color:p.text,marginTop:6},
    status:{flexShrink:1,fontSize:14,color:p.secondaryText},
    navItem:{flex:1,minHeight:54,gap:3,alignItems:'center',justifyContent:'center'},
    tabLabel:{fontSize:12,color:p.secondaryText},
    body:{flex:1,minHeight:0,alignItems:'center',gap:10},
    detailsContent:{paddingHorizontal:16,paddingTop:8,paddingBottom:20,gap:10},
    panelScroll:{flex:1,minHeight:0},
    tabletContent:{paddingHorizontal:0,paddingTop:16,gap:12},
    railContent:{paddingHorizontal:0,paddingTop:12,paddingBottom:12,gap:12},
    boardTitle:{flex:1,minWidth:0,flexDirection:'row',justifyContent:'space-evenly',gap:8,alignItems:'center'},
    stackedTitle:{flexDirection:'column',gap:4},
    tabletHeader:{paddingHorizontal:24,minHeight:72},railHeader:{paddingHorizontal:0},
    tabletStatus:{fontSize:16,lineHeight:22,textAlign:'center'},
    turnIndicator:{flexDirection:'row',alignItems:'center',gap:8,paddingHorizontal:10,paddingVertical:6},
    turnDot:{width:10,height:10,borderRadius:5},turnText:{fontSize:16,fontWeight:'600',textAlign:'center',flexShrink:1},
    players:{flexDirection:'row',alignItems:'center',gap:8,padding:8,paddingRight:12,borderRadius:18,backgroundColor:p.surface},
    player:{flexDirection:'row',alignItems:'center',gap:4,borderRadius:12,minHeight:62,paddingHorizontal:6,paddingVertical:4},
    playerImage:{width:56,height:56},highlight:{backgroundColor:p.tint},
    recent:{padding:14,gap:10,borderRadius:16,backgroundColor:p.surface},
    recentGrid:{flexDirection:'row',flexWrap:'wrap'},recentMove:{width:'50%',minHeight:38,borderRadius:9,paddingHorizontal:6,
      flexDirection:'row',alignItems:'center',gap:7},
    moveName:{flexShrink:1,fontSize:16,fontWeight:'500'},redSide:{fontSize:14,color:p.danger},
    bar:{minHeight:56,flexDirection:'row',alignItems:'center',justifyContent:'space-around',
      borderTopWidth:StyleSheet.hairlineWidth,borderColor:p.separator,backgroundColor:p.surface},
    railBar:{borderTopWidth:0,minHeight:64,paddingHorizontal:4,borderRadius:16},
    actions:{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:6},
    button:{minHeight:44,paddingHorizontal:12,borderRadius:11,justifyContent:'center',backgroundColor:p.surface},
    buttonText:{fontSize:16,fontWeight:'500',color:p.accent},
    saveAction:{minHeight:48,paddingHorizontal:18,borderRadius:13,alignItems:'center',justifyContent:'center',backgroundColor:p.accent},
    recordGroup:{borderRadius:15,overflow:'hidden',backgroundColor:p.surface},
    gameInfo:{minHeight:54,borderRadius:14,backgroundColor:p.surface,paddingHorizontal:16,gap:8,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
    recordRow:{minHeight:70,flexDirection:'row',alignItems:'center',gap:12,paddingHorizontal:16,paddingVertical:12,backgroundColor:p.surface},
    recordSummary:{flex:1,gap:5}, recordTitle:{fontSize:17,fontWeight:'600',color:p.text},
    recordDate:{fontSize:13,lineHeight:18,color:p.secondaryText},
    reviewPanel:{paddingVertical:12,gap:10},
    reviewNotes:{flexGrow:0,flexShrink:1,maxHeight:'55%'},
    reviewHeader:{minHeight:44,paddingRight:12,flexDirection:'row',alignItems:'center',gap:6},
    reviewTitle:{flex:1,minWidth:0,fontSize:18,fontWeight:'600',color:p.text},
    reviewSummary:{width:'100%',maxWidth:640,alignSelf:'center',paddingHorizontal:8},
    reviewFooter:{flexDirection:'row',alignItems:'center',borderTopWidth:StyleSheet.hairlineWidth,borderColor:p.separator,backgroundColor:p.surface},
    noteHeading:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
    moveList:{flex:1,minHeight:0,backgroundColor:p.surface,borderRadius:14},
    moveIndex:{minWidth:36,color:p.secondaryText,fontSize:14,fontVariant:['tabular-nums']},
    moveChoice:{flexDirection:'row',alignItems:'center',gap:12,paddingHorizontal:16,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    noteInput:{minHeight:100,maxHeight:170,fontSize:16,lineHeight:23,textAlignVertical:'top',padding:12,borderRadius:12,color:p.text,backgroundColor:p.secondarySurface},
    pressed:{opacity:0.72},disabled:{opacity:0.44},formStack:{gap:12},
    settingsScroll:{flexGrow:0,flexShrink:1,minHeight:0},form:{paddingHorizontal:20,paddingVertical:18,gap:12},
    dialogFooter:{flexDirection:'row',flexShrink:0,gap:12,padding:16,borderTopWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    cancelButton:{flex:1,minHeight:48,alignItems:'center',justifyContent:'center',borderRadius:12,backgroundColor:p.secondarySurface},
    confirmButton:{flex:1,minHeight:48,alignItems:'center',justifyContent:'center',borderRadius:12,backgroundColor:p.accent},
    cancelText:{fontSize:16,fontWeight:'600',color:p.text},confirmText:{fontSize:16,fontWeight:'600',color:p.onAccent},
    row:{minHeight:48,flexDirection:'row',alignItems:'center',gap:6},label:{flex:1,fontSize:15,fontWeight:'500',color:p.text},
    option:{minHeight:44,minWidth:50,paddingHorizontal:10,justifyContent:'center',alignItems:'center',borderRadius:10,backgroundColor:p.secondarySurface},
    colorModeRow:{minHeight:57,flexDirection:'row',alignItems:'center',gap:12},
    settingBlock:{gap:8},options:{flexDirection:'row',flexWrap:'wrap',gap:8},
    engineHeader:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
    swapButton:{minHeight:44,justifyContent:'center',paddingHorizontal:4},
    engineGroup:{gap:8,padding:10,borderRadius:16,backgroundColor:p.surface},
    engineRow:{flexDirection:'row',alignItems:'center',gap:6},
    engineSide:{fontWeight:'600',fontSize:15,marginRight:4},
    engineOption:{flex:1,minHeight:44,justifyContent:'center',alignItems:'center',borderRadius:10,backgroundColor:p.secondarySurface},
    engineText:{fontSize:14,textAlign:'center'},engineAlert:{color:p.danger,fontSize:15,lineHeight:22},
    timeField:{minHeight:48,flexDirection:'row',alignItems:'center',gap:8},
    timeInput:{minWidth:74,minHeight:44,paddingHorizontal:12,borderRadius:10,backgroundColor:p.secondarySurface,
      fontSize:16,color:p.text},
    secondaryLabel:{fontSize:14,color:p.secondaryText},
    active:{backgroundColor:p.accent},activeText:{fontWeight:'600',color:p.onAccent},
    group:{backgroundColor:p.surface,borderRadius:17,paddingHorizontal:16,overflow:'hidden'},
    infoRow:{minHeight:48,flexDirection:'row',alignItems:'center',justifyContent:'space-between',borderTopWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    accountNotice:{borderRadius:12,paddingHorizontal:12,paddingVertical:11,flexDirection:'row',alignItems:'center',gap:8},
    accountNoticeText:{flex:1,fontSize:14,lineHeight:20,fontWeight:'600'},
    accountGroup:{borderRadius:17,overflow:'hidden',backgroundColor:p.surface},
    accountAction:{minHeight:66,paddingHorizontal:16,paddingVertical:10,flexDirection:'row',alignItems:'center',gap:12,backgroundColor:p.surface},
    accountActionDivider:{borderTopWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    accountActionPressed:{backgroundColor:p.secondarySurface},
    accountActionIcon:{width:38,height:38,borderRadius:11,alignItems:'center',justifyContent:'center'},
    accountActionCopy:{flex:1,minWidth:0,gap:3},
    accountActionTitle:{fontSize:16,fontWeight:'600',color:p.text},
    accountActionDetail:{fontSize:13,lineHeight:18,color:p.secondaryText},
    logoutButton:{minHeight:52,width:'100%',borderRadius:13,alignItems:'center',justifyContent:'center',backgroundColor:'#C9343E',marginTop:8},
    logoutText:{color:'#FFFFFF',fontSize:17,fontWeight:'700'},
    settingRow:{minHeight:57,flexDirection:'row',alignItems:'center',gap:12,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
    settingLabel:{flex:1,fontSize:16}, identity:{flexDirection:'row',alignItems:'center',gap:14,backgroundColor:p.surface,borderRadius:18,padding:16},
    avatar:{width:52,height:52,borderRadius:26,alignItems:'center',justifyContent:'center',backgroundColor:p.tint,overflow:'hidden'},
    avatarImage:{width:'100%',height:'100%'},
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
