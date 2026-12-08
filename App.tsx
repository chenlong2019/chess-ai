import { StatusBar } from 'expo-status-bar';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Redirect, router, Slot, usePathname, useLocalSearchParams } from 'expo-router';
import { FlatList, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text as NativeText, TextInput, type TextProps, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usesCpp } from './src/xiangqi/analysisClient';
import { readGameRecord, serializeRecord, useGame, type Settings } from './src/xiangqi/useGame';
import { listRecords, loadRecord, saveRecord, deleteRecord } from './src/xiangqi/recordLibrary';
import type { RecordSummary, SavedRecord } from './src/xiangqi/recordLibrary.types';
import { moveToString } from './src/xiangqi/engine/chess-ai';
import type { PieceColor } from './src/xiangqi/types';
import { SetupEditor } from './src/xiangqi/SetupEditor';
import { CheckNotice } from './src/xiangqi/render/CheckNotice';
import { Board } from './src/xiangqi/render/BoardSurface';
import { getPieceImage } from './src/xiangqi/render/PieceLayer';
import { MoveAnalysis, formatScore } from './src/xiangqi/render/MoveAnalysis';
import { COLORS } from './src/xiangqi/theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { readRecordFile, writeRecordFile } from './src/xiangqi/recordFile';
import { parseRecordText, updatedAnnotations, withRecordAnnotation } from './src/xiangqi/recordFormat';
import { loadSelfplayRecord } from './src/xiangqi/selfplayLibrary';
import { resultLabel, SelfplayArchive } from './src/xiangqi/SelfplayArchive';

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
    if(path==='/replay' && cursor===null) {
      setCursor(replayStart.current ? 0 : game.length);
      replayStart.current = false;
    }
    if(path==='/game' && cursor!==null) setCursor(null);
  },[path,cursor,game.length,setCursor]);
  const archived = useRef('');
  const [archiveError,setArchiveError] = useState('');
  useEffect(()=>{
    if(!game.ready || !game.finished || cursor!==null || game.archived || archived.current===game.id || (path!=='/game' && path!=='/')) return;
    let active=true;
    saveRecord(makeRecord(game)).then(()=>{
      if(active){archived.current=game.id;game.markArchived(game.id);setArchiveError('');if(path==='/game')router.replace('/result');}
    }).catch(()=>{if(active)setArchiveError('历史棋谱保存失败，可手动保存');});
    return ()=>{active=false;};
  },[game.ready,game.finished,game.archived,game.id,game.body,cursor,path]); // eslint-disable-line react-hooks/exhaustive-deps
  return <SessionContext.Provider value={{reviewFromStart,game,hold,setHold,dialog,setDialog,editing,setEditing}}>
    <TextColorContext.Provider value={palette.text}><SafeAreaView style={styles.root}><StatusBar style={palette.dark ? "light" : "dark"}/>{!!(game.storageError || archiveError) && <Text>{game.storageError || archiveError}</Text>}{game.ready ? <Slot/> : <Text>正在恢复对局…</Text>}</SafeAreaView></TextColorContext.Provider>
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
function BoardScreen({replay=false,children,bar}:{replay?:boolean;children:ReactNode;bar:ReactNode}) {
  const styles=useStyles();
  const palette=useAppearance();
  const {game,hold}=useSession();
  const {width,height}=useWindowDimensions();
  const wide=width>=768 && width>height;
  const boardWidth=Math.min(560, wide?width-330:width-32, Math.max(180,(height-(wide?120:210))*0.89));
  return <View style={styles.screen}>
    <View style={styles.header}>{!replay && <Pressable accessibilityRole="button" accessibilityLabel="首页" style={styles.iconButton} onPress={()=>router.replace('/')}><AppIcon name="back" color={palette.accent}/></Pressable>}
      <Text style={styles.heading}>{replay?'打谱':game.settings.red===game.settings.black ? (game.settings.red==='human'?'双人对弈':'AI 自弈') : '人机对弈'}</Text>
      <Text numberOfLines={1} style={styles.status}>{replay ? `第 ${game.cursor??game.length} / ${game.length} 手` : hold?'已暂停':game.engineError?'引擎连接异常':game.status}</Text>
      <FlipBoardButton/></View>
    <View style={[styles.body,wide && styles.columns]}>
      <View style={styles.boardShadow}><Board darkAppearance={palette.darkBoard} flipped={game.settings.flipped} showTargets={game.settings.showTargets!==false} prediction={replay?null:game.prediction} state={game.state} maxWidth={boardWidth} onPressPoint={replay?undefined:game.press}/>
        {game.checkNotice && <CheckNotice label={game.checkNotice} key={game.checkNotice+game.turn+(game.cursor??game.length)}/>}</View>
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
function makeRecord(game: ReturnType<typeof useGame>): SavedRecord {
  const player = game.settings.red==='human' && game.settings.black==='ai' ? '红' :
    game.settings.black==='human' && game.settings.red==='ai' ? '黑' : '';
  const complete = game.finished && (game.cursor ?? game.length)===game.length;
  const result = !complete ? '进行中' : game.status.startsWith('和棋') ? '和棋' : !player ? '已结束' :
    game.status.startsWith(player+'方胜') ? '胜利' : '失败';
  const title = [result,complete ? game.status : '对局棋谱',player && '执'+player,
    game.settings.level===undefined?'':levels[game.settings.level],game.started?durationText(((complete && game.updated) || Date.now())-game.started):''].filter(Boolean).join(' · ');
  return {id:game.id,saved:Date.now(),result,player,level:game.settings.level,started:game.started,title,plies:game.length,body:game.exportRecord()};
}
function Navigation() {
  const styles=useStyles();
  const path=usePathname();
  const palette=useAppearance();
  const tabs=[['/','首页','home'],['/records','棋谱','book'],['/profile','我的','person']] as const;
  return <View style={styles.bar}>{tabs.map(([url,label,icon])=>{
    const selected=path===url;
    return <Pressable key={url} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{selected}}
      style={({pressed})=>[styles.navItem,pressed && styles.pressed]} onPress={()=>{if(!selected)router.replace(url);}}>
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
  useEffect(()=>{let active=true;listRecords().then(r=>{if(active)setRows(r);}).catch(()=>{if(active)setError('棋谱读取失败');});return()=>{active=false;};},[]);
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

function ReplaceMatchDialog({ show, cancel, confirm }: {
  show: boolean; cancel: () => void; confirm: () => void;
}) {
  const colors = useAppearance();
  return <DismissibleModal visible={show} onClose={cancel} backdropStyle={[entryStyles.overlay, {backgroundColor: colors.backdrop}]}>
      <View accessibilityViewIsModal style={[entryStyles.alert, {backgroundColor: colors.surface}]}>
        <Text accessibilityRole="header" style={[entryStyles.alertTitle, {color: colors.text}]}>开始新对局？</Text>
        <Text style={[entryStyles.alertBody, {color: colors.secondaryText}]}>当前棋局将被替换。想稍后复盘，可以先保存棋谱。</Text>
        <View style={[entryStyles.alertActions,{borderColor:colors.separator}]}>
          <Pressable accessibilityRole="button" onPress={cancel} style={entryStyles.alertAction}>
            <Text style={[entryStyles.actionLabel,{color:colors.accent}]}>取消</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={confirm} style={[entryStyles.alertAction,{borderLeftWidth:StyleSheet.hairlineWidth,borderColor:colors.separator}]}>
            <Text style={[entryStyles.actionLabel,{color:colors.danger}]}>开始新局</Text>
          </Pressable>
        </View>
      </View>
  </DismissibleModal>;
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
  alertTitle: {textAlign:'center',fontSize:18,fontWeight:'700',marginTop:22},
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
  const matches=rows.filter(r=>r.player!=='');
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
    <Text style={styles.sectionTitle}>默认 AI 难度</Text><View style={styles.actions}>{levels.map((label,i)=><Chip key={label} label={label} selected={(game.settings.defaultLevel??game.settings.level??1)===i} press={()=>change({defaultLevel:i})}/>)}</View></Page>;
}
export function ResultScreen(){
  const styles=useStyles();
  const {game,reviewFromStart,setHold}=useSession();
  return <Page title="对局结果"><Text style={styles.heading}>{({胜利:'恭喜获胜',失败:'本局惜败',和棋:'本局和棋'} as Record<string,string>)[makeRecord(game).result??'']??game.status}</Text>
    <Text style={styles.recordTitle}>{game.status}</Text><Text>共 {game.length} 手　{game.started && durationText((game.updated??Date.now())-game.started)}</Text>
    <Text>{game.settings.level!==undefined && levels[game.settings.level]+' AI　'}{game.settings.red!==game.settings.black && (game.settings.red==='human'?'执红':'执黑')}</Text>
    <Primary label="再来一局" onPress={()=>{game.apply(game.settings,'red',true);setHold(false);router.replace('/game');}}/><Button label="复盘本局" onPress={reviewFromStart}/>
    <Button label="我的棋谱" onPress={()=>router.replace('/records')}/><Button label="返回首页" onPress={()=>router.replace('/')}/></Page>;
}
function SaveRecordButton({ label = '保存棋谱' }: { label?: string }) {
  const styles=useStyles();
  const { game } = useSession();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const record=makeRecord(game);
      const existing = game.cursor!==null && game.cursor<game.length ? await loadRecord(game.id) : null;
      await saveRecord(existing ? {...existing,body:record.body} : record);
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
  const {id,source,tab,batch}=useLocalSearchParams<{id?:string;source?:string;tab?:string;batch?:string}>();
  const {game}=useSession();
  const selfplay=tab==='selfplay';
  const [entries, setEntries] = useState<RecordSummary[] | null>(null);
  const [error, setError] = useState('');
  const [importing,setImporting]=useState(false);
  useEffect(() => {
    let active = true;
    listRecords().then(rows => { if (active) setEntries(rows); })
      .catch(() => { if (active) setError('无法读取棋谱列表'); });
    return () => { active = false; };
  }, []);
  const [filter,setFilter]=useState('全部');
  const [removing,setRemoving]=useState('');
  async function importFile() {
    if(importing) return;
    setImporting(true); setError('');
    try {
      const text=await readRecordFile();
      if(text===null) return;
      const {restored,cursor}=readGameRecord(text,game.settings);
      const body=serializeRecord(restored,cursor);
      const resultCode=restored.recordResult ?? '*';
      const title=restored.pgnHeaders?.Event?.trim() || ('导入棋谱'+(resultCode==='*'?'':' · '+resultLabel(resultCode)));
      const summary:SavedRecord={id:restored.id,saved:Date.now(),title,
        plies:restored.history.length,result:resultCode==='*'?'进行中':resultCode==='1/2-1/2'?'和棋':'已结束',body};
      await saveRecord(summary);
      setEntries(old=>[summary,...(old??[])]);
      router.push({pathname:'/records/[id]',params:{id:summary.id,source:'records'}});
    } catch(e) { setError(e instanceof Error ? e.message : '导入失败，请重试'); }
    finally { setImporting(false); }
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
      {!selfplay && <Button label={importing?'正在导入…':'导入棋谱'} disabled={importing} onPress={importFile}/>}</View>
    <View style={styles.libraryTabs}>{([['我的棋谱',false],['自对弈',true]] as const).map(([label,remote])=><Pressable
      key={label} accessibilityRole="tab" accessibilityState={{selected:selfplay===remote}}
      style={[styles.libraryTab,selfplay===remote && styles.libraryTabActive]} onPress={()=>router.setParams({tab:remote?'selfplay':'local'})}>
      <Text style={selfplay===remote ? styles.buttonText : styles.status}>{label}</Text></Pressable>)}</View>
    {selfplay ? <SelfplayArchive initialBatch={batch} onSelectBatch={id=>router.setParams({batch:id})}
      onOpen={(selected,item)=>router.push({pathname:'/records/[id]',params:{id:'selfplay:'+selected.id+':'+item.id,
        source:'selfplay',batch:selected.id,gameId:item.id,number:String(item.number)}})}/> : <View style={styles.body}><ScrollView style={styles.details} contentContainerStyle={styles.detailsContent}>
      {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
        {!error && !entries?.length && <Text>{entries ? '还没有棋谱。下棋时可在菜单里点「保存对局」。' : '正在读取…'}</Text>}
        <View style={styles.actions}>{['全部','胜利','失败','和棋'].map(v=><Chip label={v} key={v} selected={v===filter} press={()=>setFilter(v)}/>)}</View>
        {!!entries?.length && !visible?.length && <Text>没有符合条件的棋谱</Text>}
        {visible?.map(entry=><View key={entry.id} style={styles.recordGroup}><Pressable accessibilityRole="button"
          onPress={()=>router.push({pathname:'/records/[id]',params:{id:entry.id,source:'records'}})} style={({pressed})=>[styles.recordRow,pressed && styles.pressed]}>
          <View style={styles.recordSummary}><Text style={styles.recordTitle}>{entry.title}</Text>
            <Text style={styles.recordDate}>{new Date(entry.saved).toLocaleString()}</Text></View>
          <Text style={styles.status}>{entry.plies} 手</Text>
          <Text accessible={false} style={styles.recordDate}>›</Text>
        </Pressable><View style={styles.actions}>{removing===entry.id ?
          <><Button label="取消" onPress={()=>setRemoving('')}/><Button label="确认删除棋谱" onPress={()=>remove(entry.id)}/></> :
          <Button label="删除" onPress={()=>setRemoving(entry.id)}/>}</View></View>)}

    </ScrollView></View>}
    <Navigation/>
  </View>;
}

function MoveAnnotation({ply,name,note,onEdit,onSave}:{
  ply:number; name?:string; note:string; onEdit?:()=>void; onSave:(value:string)=>void|Promise<void>;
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
    <View style={styles.noteHeading}><Text style={styles.recordTitle}>{title}</Text>
      <Button label={note?'编辑注解':'添加注解'} onPress={()=>{onEdit?.();setDraft(note);setError('');setOpen(true);}}/></View>
    {!!note && <Text selectable style={styles.noteText}>{note}</Text>}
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
    <Button label="着法列表" disabled={!notation.length} onPress={()=>{onOpen?.();setOpen(true);}}/>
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

export function RecordReviewScreen() {
  const styles=useStyles();
  const palette=useAppearance();
  const {game}=useSession();
  const {id,source,batch,gameId,number}=useLocalSearchParams<{id:string;source?:string;batch?:string;gameId?:string;number?:string}>();
  const home=source==='home';
  const destination=home?'/' : source==='selfplay'?{pathname:'/records' as const,params:{tab:'selfplay',batch}}:'/records';
  const [review,setReview]=useState<ReturnType<typeof readGameRecord>['restored'] | null>(null);
  const [record,setRecord]=useState<SavedRecord|null>(null);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const [exporting,setExporting]=useState(false);
  const [cursor,setCursor]=useState(0);
  const [playing,setPlaying]=useState(false);
  const {width,height}=useWindowDimensions();
  // Keep the decoded record and playback cursor when only the viewing direction changes.
  const [recordSettings]=useState(game.settings);
  useEffect(()=>{
    const request=new AbortController();
    setReview(null); setRecord(null); setError(''); setCursor(0); setPlaying(false);
    async function open() {
      let saved=await loadRecord(id);
      if(request.signal.aborted) return;
      if(!saved && source==='selfplay' && batch && gameId) {
        const body=await loadSelfplayRecord(batch,gameId,request.signal);
        if(request.signal.aborted) return;
        const data=JSON.parse(body);
        const result=data.result ?? '*';
        saved={id,saved:Date.now(),body,title:`自对弈 · 第 ${number??gameId} 局 · ${resultLabel(result)}`,
          result:result==='1/2-1/2'?'和棋':'已结束',plies:data.moves.length};
      }
      if(!saved) throw Error('未找到棋谱');
      setReview(readGameRecord(saved.body,recordSettings).restored);
      setRecord(saved);
    }
    open().catch(e=>{if(!request.signal.aborted)setError(e instanceof Error ? e.message : '读取棋谱失败');});
    return ()=>request.abort();
  },[id,source,batch,gameId,number,recordSettings,retry]);
  useEffect(()=>{
    if(!playing || !review)return;
    if(cursor>=review.history.length){setPlaying(false);return;}
    const timer=setTimeout(()=>setCursor(cursor+1),1000);
    return ()=>clearTimeout(timer);
  },[playing,review,cursor]);
  const position = review?.history[cursor] ?? review;
  const notation=useMemo(()=>review?.history.map(({move:{from,to},before,turn})=>({turn,
    name:moveToString({fx:from.col,fy:from.row,tx:to.col,ty:to.row,piece:before[from.row][from.col]})}))??[],[review?.history]);
  function select(ply:number){setPlaying(false);setCursor(ply);}
  async function saveNote(value:string) {
    if(!record || !review) return;
    const body=withRecordAnnotation(record.body,cursor,value);
    const saved={...record,body};
    // A saved snapshot may still be the live game. Its continuation can
    // change after an undo, so copy notes only along the shared line.
    let alsoLive=false;
    if(game.id===record.id && cursor<=game.length) {
      const live=parseRecordText(game.body), archived=parseRecordText(record.body);
      alsoLive=live.setup===archived.setup && live.initialTurn===archived.initialTurn &&
        JSON.stringify(live.moves.slice(0,cursor))===JSON.stringify(archived.moves.slice(0,cursor));
    }
    await saveRecord(saved);
    if(alsoLive) game.setAnnotation(cursor,value);
    setReview({...review,annotations:updatedAnnotations(review.annotations,cursor,value)}); setRecord(saved);
  }
  async function exportPgn() {
    if(!record || exporting) return;
    setPlaying(false);setExporting(true);setError('');
    try {await writeRecordFile(record.body,record.title);}
    catch(e){setError(e instanceof Error?e.message:'导出失败');}
    finally {setExporting(false);}
  }
  const wide = width >= 768 && width > height;
  return <View style={styles.screen}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel={home?'返回首页':'返回棋谱列表'} style={styles.backLink}
        onPress={()=>router.dismissTo(destination)}>
        <AppIcon name="back" color={palette.accent} size={18}/><Text style={styles.buttonText}>{home?'首页':'棋谱'}</Text>
      </Pressable>
      <Text style={styles.heading}>棋谱复盘</Text>
      <Text style={styles.status}>{review ? `第 ${cursor} / ${review.history.length} 手` : ''}</Text>
      {review && <FlipBoardButton/>}
    </View>
    <View style={[styles.body,review && wide ? styles.columns : null]}>
    {review && position && <View style={styles.boardShadow}><Board darkAppearance={palette.darkBoard} flipped={game.settings.flipped} maxWidth={Math.min(560,wide?width-330:width-32,Math.max(180,(height-(wide?120:210))*0.89))}
      state={{pieces:position.pieces,turn:position.turn,selected:null,legalTargets:[],lastMove:review.history[cursor-1]?.move}}/></View>}
    <ScrollView style={[styles.details,review && wide ? styles.sidebar : null]} contentContainerStyle={styles.detailsContent}>
      {record && <Text style={styles.status}>{record.title}</Text>}{!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
      {!record && !!error && <Button label="重新加载棋谱" onPress={()=>setRetry(v=>v+1)}/>}
      {review && <MoveAnnotation key={id+':'+cursor} ply={cursor} name={notation[cursor-1]?.name} note={review.annotations[cursor]??''} onEdit={()=>setPlaying(false)} onSave={saveNote}/>}
      {review && <View style={styles.actions}><Button label={playing?"暂停":"自动播放"} disabled={!review.history.length} onPress={()=>{if(cursor===review.history.length)setCursor(0);setPlaying(!playing);}}/><Button label="末局" onPress={()=>select(review.history.length)}/>
        <MovePicker notation={notation} cursor={cursor} annotations={review.annotations} onOpen={()=>setPlaying(false)} onPick={select}/>
        <Button label={exporting?'正在导出…':'导出 PGN'} disabled={exporting} onPress={exportPgn}/></View>}
      {!review && !error && <Text style={styles.status}>正在读取棋谱…</Text>}
    </ScrollView></View>
    {review && <View style={styles.bar}>
      <Button label="起局" disabled={!cursor} onPress={()=>select(0)}/>
      <Button label="上一步" disabled={!cursor} onPress={()=>select(cursor-1)}/>
      <Button label="下一步" disabled={cursor===review.history.length} onPress={()=>select(cursor+1)}/>
    </View>}
  </View>;
}
export function ReplayScreen() {
  const styles=useStyles();
  const {game,setHold}=useSession();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const cursor=game.cursor??game.length;
  function leave() {if(router.canGoBack()) router.back(); else router.replace('/game');}
  async function recordAction(action: 'load' | 'export' | 'import') {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'export') {
        await writeRecordFile(game.exportRecord());
      } else {
        const text = action === 'load' ? await AsyncStorage.getItem('xiangqi.saved-record.v1') : await readRecordFile();
        if (text === null) {
          if (action === 'load') setMessage('本机还没有存档');
          return;
        }
        game.importRecord(text);
        setHold(false);

      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '棋谱操作失败');
    } finally { setBusy(false); }
  }
  return <BoardScreen replay bar={<>
    <Button label="返回对局" onPress={leave}/><Button label="上一步" disabled={!cursor} onPress={()=>game.setCursor(cursor-1)}/>
    <Button label="下一步" disabled={cursor===game.length} onPress={()=>game.setCursor(cursor+1)}/>
  </>}>
    <MoveAnnotation key={game.id+':'+cursor} ply={cursor} name={game.lastName??undefined}
      note={game.annotations[cursor]??''} onSave={value=>game.setAnnotation(cursor,value)}/>
    {game.finished && <Text>{game.status}</Text>}
    <View style={styles.actions}>
      <Button label="起局" disabled={!cursor} onPress={()=>game.setCursor(0)}/><Button label="末局" disabled={cursor===game.length} onPress={()=>game.setCursor(game.length)}/>
      <MovePicker notation={game.notation} cursor={cursor} annotations={game.annotations} onPick={game.setCursor}/>
      <Button label={cursor<game.length?'从此续下（舍弃后续）':'继续对局'} onPress={()=>{game.continueHere();setHold(false);leave();}}/>
    </View>
    <View style={styles.actions}>
      <Button label="导入棋谱" disabled={busy} onPress={()=>recordAction('import')}/><Button label="导出 PGN" disabled={busy} onPress={()=>recordAction('export')}/>
      <SaveRecordButton/><Button label="我的棋谱" onPress={()=>router.push('/records')}/>
      <Button label="读取旧存档" disabled={busy} onPress={()=>recordAction('load')}/>
    </View>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
  </BoardScreen>;
}
export default function App() {
  const styles=useStyles();
  const {reviewFromStart,game,hold,setHold,dialog,setDialog,editing,setEditing}=useSession();
  const [menu,setMenu]=useState(false);
  const [menuAction,setMenuAction]=useState<'resign'|'restart'|null>(null);
  const [showSamples,setShowSamples]=useState(false);
  const [draft, setDraft] = useState<Settings>(game.settings);
  const [opening, setOpening] = useState<PieceColor>('red');
  const [side, setSide] = useState<PieceColor>('red');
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
        <BoardAction icon="undo" label="悔棋" disabled={!game.canUndo} onPress={()=>{setHold(game.undoReturnsToAI);game.undo();}}/>
        <BoardAction icon="book" label="打谱" onPress={()=>router.push('/replay')}/>
        <BoardAction icon="hint" label="提示" disabled={game.finished || game.settings[game.turn]==='ai'} onPress={game.requestHint}/>
      </>}>
          <View style={styles.gameInfo}><Text style={styles.recordTitle}>{game.settings.red===game.settings.black?(game.settings.red==='human'?'红黑双方轮流落子':'电脑自动行棋'):(game.settings.level===undefined?'AI':levels[game.settings.level]+' AI')+' · '+(game.settings.red==='human'?'你执红':'你执黑')}</Text>
            <Text style={styles.status}>第 {game.length} 手</Text></View>
          {game.finished && <View style={styles.actions}><SaveRecordButton key={game.id}/>
            <Button label="复盘本局" onPress={reviewFromStart}/></View>}
          {game.engineError && <Button label="重试 C++ 行棋" onPress={game.retry} />}
          {hold && <Button label="继续对局" onPress={()=>setHold(false)}/>}
          {game.engineError && <Text>{game.engineError}</Text>}
          {game.settings.candidatePanel && <>
            {game.liveEvaluation ? <Text>AI 搜索中　评分 {formatScore(game.liveEvaluation.score, game.turn)}　深度 {game.liveEvaluation.depth} 层</Text>
              : game.lastAI && <Text>{game.lastAI.sample.timing?.path === 'cpp' ? 'C++' : 'AI'} 上一步　{game.lastAI.name}　{game.lastAI.evaluation
                ? `评分 ${formatScore(game.lastAI.evaluation.score, game.lastAI.turn)}　${game.lastAI.sample.timing?.graph ? (game.lastAI.sample.timing.graph.distance === null ? '残局图和棋' : '距终局 ' + game.lastAI.sample.timing.graph.distance + ' 手') : '深度 ' + game.lastAI.evaluation.depth + ' 层'}`
                : game.lastAI.sample.source === 'book' ? '开局谱' : game.lastAI.sample.source === 'forced' ? '唯一合法着' : '备用着法 · 暂无评分'}</Text>}
            <MoveAnalysis moves={game.candidates} turn={game.turn} finished={game.finished} />
          </>}
          {game.showHints && <View>
            <Text style={styles.label}>走法提示</Text>
            <Text>{game.candidates[0]?.name ?? '正在分析…'}</Text>
          </View>}
      </BoardScreen>}
      <DismissibleModal visible={menu} onClose={()=>setMenu(false)} backdropStyle={styles.backdrop}>
        <View style={styles.card}><ScrollView contentContainerStyle={styles.form}>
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
          {menu && <SaveRecordButton label="保存对局"/>}
          <Button label="我的棋谱" onPress={()=>{setMenu(false);router.push('/records');}}/>
          <Button label="开始新局" onPress={()=>{setMenu(false);open('new');}}/>
          <Button label="对局设置" onPress={()=>{setMenu(false);open('settings');}}/>
          <Button label="重开本局" onPress={()=>setMenuAction('restart')}/>
          <Button label="摆设棋局" onPress={()=>{setMenu(false);setEditing(true);}}/>
          <Button label="关闭" onPress={()=>setMenu(false)}/></>}
        </ScrollView></View>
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
            {dialog === 'settings' && <>
              <Choice label="背景音乐" options={['开', '关']} value={draft.music}
                change={music => setDraft({ ...draft, music })} />
              <Choice label="行棋音效" options={['开', '关']} value={draft.soundEffects}
                change={soundEffects => setDraft({ ...draft, soundEffects })} />
            </>}
            {usesCpp && <View style={styles.row}><Text style={styles.label}>搜索线程</Text>
              {(['auto', 1, 2] as const).map(n => <Pressable key={n} accessibilityRole="radio"
                accessibilityState={{checked:draft.cppThreads === n}} onPress={() => setDraft({...draft, cppThreads:n})}
                style={[styles.option, draft.cppThreads === n && styles.active]}>
                <Text style={draft.cppThreads === n && styles.activeText}>{n === 'auto' ? '自动' : n + ' 线程'}</Text>
              </Pressable>)}
            </View>}
            {usesCpp && <Choice label="AI 每步用时" options={[draft.moveTimeMs===60000?'5 秒':draft.moveTimeMs/1000+' 秒', '1 分钟']} value={draft.moveTimeMs !== 60000}
              change={short => setDraft({ ...draft, moveTimeMs: short ? 5000 : 60000 })} />}
            {dialog === 'settings' && <View>
              <Text style={styles.heading}>AI 性能采样（{game.samples.length}/30）</Text>
              <Text>本次运行最近的非开局库 AI 着法。整步耗时从本次思考开始计至提交落子。</Text>
              {game.samples.length > 0 && <Text selectable>{sampleSummary(game.samples)}</Text>}
              {game.samples.length > 0 && <Button label={showSamples ? '收起采样数据' : '查看采样数据'} onPress={() => setShowSamples(!showSamples)} />}
              {showSamples && <Text selectable>{JSON.stringify(game.samples)}</Text>}
              {game.samples.map((s, i) => <Text selectable key={i}>
                {s.ply}. {s.name}　{s.timing?.path ?? '未知路径'}{s.timing?.workers ? ' ×' + s.timing.workers : ''}　{s.timing?.graph ? `残局图 · ${s.timing.graph.positions} 局面 · ${s.timing.graph.cached ? '复用' : '首次求解'}` : `${s.depth} 层`}　预算 {s.timing?.budget ?? '—'} ms　搜索 {s.timing?.searchMs ?? '—'} ms　整步 {s.totalMs} ms{s.source === 'backup' ? '（备用）' : ''}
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
    noteCard:{borderRadius:14,paddingHorizontal:14,paddingVertical:6,backgroundColor:p.surface},
    noteHeading:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
    moveChoice:{flexDirection:'row',alignItems:'center',gap:16,paddingHorizontal:20,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:p.separator},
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
