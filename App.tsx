import { StatusBar } from 'expo-status-bar';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { router, Slot, usePathname } from 'expo-router';
import { Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usesCpp } from './src/xiangqi/analysisClient';
import { useGame, type Settings } from './src/xiangqi/useGame';
import type { PieceColor } from './src/xiangqi/types';
import { SetupEditor } from './src/xiangqi/SetupEditor';
import { CheckNotice } from './src/xiangqi/render/CheckNotice';
import { Board } from './src/xiangqi/render/Board';
import { MoveAnalysis, formatScore } from './src/xiangqi/render/MoveAnalysis';
import { COLORS } from './src/xiangqi/theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { readRecordFile, writeRecordFile } from './src/xiangqi/recordFile';

function Button({ label, onPress, disabled = false }: {
  label: string; onPress: () => void; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }}
    onPress={onPress} style={[styles.button, disabled && styles.disabled]}>
    <Text>{label}</Text>
  </Pressable>;
}

function Choice({ label, options, value, change }: {
  label: string; options: [string, string]; value: boolean; change: (value: boolean) => void;
}) {
  return <View style={styles.row}>
    <Text style={styles.label}>{label}</Text>
    {options.map((option, i) => {
      const active = value === (i === 0);
      return <Pressable key={option} accessibilityRole="radio" accessibilityLabel={label + ' ' + option}
        accessibilityState={{ checked: active }} onPress={() => change(i === 0)}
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

type Session = { game: ReturnType<typeof useGame>; hold:boolean; setHold:(v:boolean)=>void;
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
  const [dialog,setDialog]=useState<Session['dialog']>(null);
  const [hold,setHold]=useState(false);
  const [editing,setEditing]=useState(false);
  const game=useGame(!!dialog || hold || editing || path==='/replay');
  const {cursor,setCursor}=game;
  useEffect(()=>{
    if(path==='/replay' && cursor===null) setCursor(game.length);
    if(path==='/' && cursor!==null) setCursor(null);
  },[path,cursor,game.length,setCursor]);
  return <SessionContext.Provider value={{game,hold,setHold,dialog,setDialog,editing,setEditing}}>
    <SafeAreaView style={styles.root}><StatusBar style="dark"/><Slot/></SafeAreaView>
  </SessionContext.Provider>;
}
function BoardScreen({replay=false,children,bar}:{replay?:boolean;children:ReactNode;bar:ReactNode}) {
  const {game,hold}=useSession();
  const {width,height}=useWindowDimensions();
  const wide=width>=768 && width>height;
  const boardWidth=Math.min(560, wide?width-330:width-32, Math.max(180,(height-(wide?120:210))*0.89));
  return <View style={styles.screen}>
    <View style={styles.header}><Text style={styles.heading}>{replay?'打谱':'中国象棋'}</Text>
      <Text numberOfLines={1} style={styles.status}>{replay ? `第 ${game.cursor??game.length} / ${game.length} 手` : hold?'已暂停':game.engineError?'引擎连接异常':game.status}</Text></View>
    <View style={[styles.body,wide && styles.columns]}>
      <View style={styles.boardShadow}><Board prediction={replay?null:game.prediction} state={game.state} maxWidth={boardWidth} onPressPoint={replay?undefined:game.press}/>
        {game.checkNotice && <CheckNotice label={game.checkNotice} key={game.checkNotice+game.turn+(game.cursor??game.length)}/>}</View>
      <ScrollView style={[styles.details,wide && styles.sidebar]} contentContainerStyle={styles.detailsContent}>{children}</ScrollView>
    </View>
    <View style={styles.bar}>{bar}</View>
  </View>;
}
export function ReplayScreen() {
  const {game,setHold}=useSession();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const cursor=game.cursor??game.length;
  function leave() {if(router.canGoBack()) router.back(); else router.replace('/');}
  async function recordAction(action: 'save' | 'load' | 'export' | 'import') {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'save') {
        await AsyncStorage.setItem('xiangqi.saved-record.v1', game.exportRecord());
        setMessage('已保存当前棋盘和完整棋谱');
      } else if (action === 'export') {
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
    <Text style={styles.heading}>{game.lastName??'起始局面'}</Text>
    {game.finished && <Text>{game.status}</Text>}
    <View style={styles.actions}>
      <Button label="起局" disabled={!cursor} onPress={()=>game.setCursor(0)}/><Button label="末局" disabled={cursor===game.length} onPress={()=>game.setCursor(game.length)}/>
      <Button label={cursor<game.length?'从此续下（舍弃后续）':'继续对局'} onPress={()=>{game.continueHere();setHold(false);leave();}}/>
    </View>
    <View style={styles.actions}>
      <Button label="导入棋谱" disabled={busy} onPress={()=>recordAction('import')}/><Button label="导出棋谱" disabled={busy} onPress={()=>recordAction('export')}/>
      <Button label="保存到本机（覆盖存档）" disabled={busy} onPress={()=>recordAction('save')}/><Button label="读取存档" disabled={busy} onPress={()=>recordAction('load')}/>
    </View>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    <View style={styles.actions}>{game.notation.map(({turn,name},i)=><Button key={i} label={`${i+1}. ${turn==='red'?'红':'黑'}　${name}`} onPress={()=>game.setCursor(i+1)}/>)}</View>
  </BoardScreen>;
}
export default function App() {
  const {game,hold,setHold,dialog,setDialog,editing,setEditing}=useSession();
  const [menu,setMenu]=useState(false);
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
        <Button label="菜单" onPress={()=>setMenu(true)}/>
        <Button label="悔棋" disabled={!game.canUndo} onPress={()=>{setHold(game.undoReturnsToAI);game.undo();}}/>
        <Button label="打谱" onPress={()=>router.push('/replay')}/>
        <Button label="设置" onPress={()=>open('settings')}/>
      </>}>
          {game.engineError && <Button label="重试 C++ 行棋" onPress={game.retry} />}
          {game.liveEvaluation ? <Text>AI 搜索中　评分 {formatScore(game.liveEvaluation.score, game.turn)}　深度 {game.liveEvaluation.depth} 层</Text>
            : game.lastAI && <Text>{game.lastAI.sample.timing?.path === 'cpp' ? 'C++' : 'AI'} 上一步　{game.lastAI.name}　{game.lastAI.evaluation
              ? `评分 ${formatScore(game.lastAI.evaluation.score, game.lastAI.turn)}　${game.lastAI.sample.timing?.graph ? (game.lastAI.sample.timing.graph.distance === null ? '残局图和棋' : '距终局 ' + game.lastAI.sample.timing.graph.distance + ' 手') : '深度 ' + game.lastAI.evaluation.depth + ' 层'}`
              : game.lastAI.sample.source === 'forced' ? '唯一合法着' : '备用着法 · 暂无评分'}</Text>}
          {hold && <Button label="继续对局" onPress={()=>setHold(false)}/>}
          {game.engineError && <Text>{game.engineError}</Text>}
          {game.settings.candidatePanel && <MoveAnalysis moves={game.candidates} turn={game.turn} finished={game.finished} />}
          {game.showHints && <View>
            <Text style={styles.label}>走法提示</Text>
            <Text>{game.candidates[0]?.name ?? '正在分析…'}</Text>
          </View>}
      </BoardScreen>}
      <Modal visible={menu} transparent animationType="fade" onRequestClose={()=>setMenu(false)}>
        <View style={styles.backdrop}><View style={[styles.card,styles.form]}>
          <Text style={styles.heading}>对局菜单</Text>
          <Button label="开始新局" onPress={()=>{setMenu(false);open('new');}}/>
          <Button label="摆设棋局" onPress={()=>{setMenu(false);setEditing(true);}}/>
          <Button label="关闭" onPress={()=>setMenu(false)}/>
        </View></View>
      </Modal>
      <Modal visible={!!dialog} transparent animationType="fade" onRequestClose={() => setDialog(null)}>
        <View style={styles.backdrop}>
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
            {usesCpp && <View style={styles.row}><Text style={styles.label}>搜索线程</Text>
              {(['auto', 1, 2] as const).map(n => <Pressable key={n} accessibilityRole="radio"
                accessibilityState={{checked:draft.cppThreads === n}} onPress={() => setDraft({...draft, cppThreads:n})}
                style={[styles.option, draft.cppThreads === n && styles.active]}>
                <Text style={draft.cppThreads === n && styles.activeText}>{n === 'auto' ? '自动' : n + ' 线程'}</Text>
              </Pressable>)}
            </View>}
            {usesCpp && <Choice label="AI 每步用时" options={['5 秒', '1 分钟']} value={draft.moveTimeMs !== 60000}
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
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  screen:{flex:1,backgroundColor:'#f5f3ec'},
  header:{height:52,paddingHorizontal:18,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12},
  status:{flexShrink:1,color:'#41483e'},
  body:{flex:1,minHeight:0,alignItems:'center',gap:10},
  columns:{flexDirection:'row',justifyContent:'center',alignItems:'flex-start'},
  details:{flex:1,width:'100%',maxWidth:580,minHeight:0},
  detailsContent:{paddingHorizontal:16,paddingVertical:8,gap:10},
  sidebar:{maxWidth:300},
  bar:{minHeight:58,flexDirection:'row',alignItems:'center',justifyContent:'space-around',borderTopWidth:1,borderColor:'#d8d5cc',backgroundColor:'#faf9f4'},
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', backgroundColor: '#F4F3EF', borderRadius: 6 },
  disabled: { opacity: 0.42 },
  backdrop: { flex: 1, backgroundColor: '#15171966', justifyContent: 'center', alignItems: 'center', padding: 16 },
  card: { width: '100%', maxWidth: 400, flexGrow: 0, maxHeight: '90%', backgroundColor: '#FAF9F5', borderRadius: 12 },
  settingsScroll: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  dialogFooter: { flexDirection:'row', flexShrink:0, gap:12, padding:16, borderTopWidth:1, borderColor:'#d8d5cc' },
  cancelButton: { flex:1, minHeight:48, alignItems:'center', justifyContent:'center', borderRadius:8, borderWidth:1, borderColor:'#878b80' },
  confirmButton: { flex:1, minHeight:48, alignItems:'center', justifyContent:'center', borderRadius:8, backgroundColor:'#36523e' },
  cancelText: { fontSize:16, fontWeight:'600', color:'#343c35' },
  confirmText: { fontSize:16, fontWeight:'600', color:'white' },
  form: { padding: 20, gap: 14 },
  heading: { fontSize: 20, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { flex: 1, fontWeight: '600' },
  option: { minHeight: 44, minWidth: 66, justifyContent: 'center', alignItems: 'center', borderRadius: 5, backgroundColor: '#EAE9E4' },
  active: { backgroundColor: '#353B39' },
  activeText: { color: 'white' },
  root: {
    flex: 1,
    backgroundColor: COLORS.page,
  },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    paddingVertical: 32,
    paddingHorizontal: 16,
  },
  centeredContent: { justifyContent: 'center' },
  boardShadow: {
    backgroundColor: COLORS.board,
    shadowColor: '#4A4A44',
    shadowOpacity: 0.22,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
});
