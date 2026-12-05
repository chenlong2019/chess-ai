import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { createContext, use, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionRow, chrome, Icon, SectionTitle, Tool, Toolbar, ui } from './src/ui/game-chrome';
import { GameSheet, type SheetMode } from './src/ui/game-sheet';
import { ReplayPanel } from './src/ui/replay-panel';
import { readRecordFile, writeRecordFile } from './src/xiangqi/recordFile';
import { Board } from './src/xiangqi/render/Board';
import { CheckNotice } from './src/xiangqi/render/CheckNotice';
import { formatScore, MoveAnalysis } from './src/xiangqi/render/MoveAnalysis';
import { SetupEditor } from './src/xiangqi/SetupEditor';
import { COLORS } from './src/xiangqi/theme';
import type { PieceColor } from './src/xiangqi/types';
import { useGame, type Settings } from './src/xiangqi/useGame';

const nativeHeader = process.env.EXPO_OS === 'ios';
type Game = ReturnType<typeof useGame>;
type Sheet = { mode: SheetMode; visible: boolean };
type Session = {
  game: Game; hold: boolean; setHold: (value: boolean) => void;
  sheet: Sheet; setSheet: (value: Sheet) => void;
  editing: boolean; setEditing: (value: boolean) => void;
};
const SessionContext = createContext<Session | null>(null);
function useSession() {
  const value = use(SessionContext);
  if (!value) throw Error('Missing game session');
  return value;
}

export function GameLayout() {
  const path = usePathname();
  const [sheet, setSheet] = useState<Sheet>({ mode: 'menu', visible: false });
  const [hold, setHold] = useState(false);
  const [editing, setEditing] = useState(false);
  const game = useGame((sheet.visible && sheet.mode !== 'menu') || hold || editing || path === '/replay');
  const { cursor, setCursor, length } = game;
  useEffect(() => {
    if (path === '/replay' && cursor === null) setCursor(length);
    if (path === '/' && cursor !== null) setCursor(null);
  }, [path, cursor, length, setCursor]);
  return <SessionContext.Provider value={{ game, hold, setHold, sheet, setSheet, editing, setEditing }}>
    <StatusBar style="dark" />
    <Stack screenOptions={{ headerShown: nativeHeader, headerLargeTitleEnabled: true, headerLargeTitleShadowVisible: false,
      headerShadowVisible: false, headerStyle: { backgroundColor: ui.page }, headerLargeStyle: { backgroundColor: ui.page },
      contentStyle: { backgroundColor: ui.page }, headerBackButtonDisplayMode: 'minimal' }}>
      <Stack.Screen name="index" options={{ title: editing ? '摆设棋局' : '中国象棋',
        headerLeft: editing ? () => <Pressable accessibilityRole="button" onPress={() => setEditing(false)} style={styles.navButton}>
          <Text style={styles.navLabel}>返回</Text></Pressable> : undefined }} />
      <Stack.Screen name="replay" options={{ title: '打谱', headerLargeTitleEnabled: false, headerTransparent: false }} />
    </Stack>
  </SessionContext.Provider>;
}

type BoardScreenProps = { bar: ReactNode } & (
  { replay?: false; children: ReactNode } | { replay: true; children: (boardHeader?: ReactElement) => ReactNode }
);
function BoardScreen(props: BoardScreenProps) {
  const { game, hold } = useSession();
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = width >= 768 && width > height;
  const boardWidth = Math.min(560, wide ? width - 330 : width - 32, Math.max(180, (height - (wide ? 120 : 210)) * 0.89));
  const frameWidth = wide ? boardWidth + 332 : boardWidth;
  const status = props.replay ? (game.lastName ?? '起始局面') : hold ? '已暂停' : game.engineError ? '引擎连接异常' : game.status;
  const count = props.replay ? `第 ${game.cursor ?? game.length} / ${game.length} 手` : `已走 ${game.length} 手`;
  const indicator = props.replay || hold || game.finished ? ui.secondary : game.turn === 'red' ? ui.red : ui.graphite;
  const heading = <>
    {!nativeHeader && <Text accessibilityRole="header" style={chrome.title}>{props.replay ? '打谱' : '中国象棋'}</Text>}
    <View style={styles.statusRow}><View style={[styles.dot, { backgroundColor: indicator }]} />
      <Text accessibilityLiveRegion="polite" style={styles.status}>{status}</Text><Text style={styles.counter}>{count}</Text>
    </View>
  </>;
  const board = <View style={styles.boardShadow}>
    <Board prediction={props.replay ? null : game.prediction} state={game.state} maxWidth={boardWidth} onPressPoint={props.replay ? undefined : game.press} />
    {game.checkNotice && <CheckNotice label={game.checkNotice} key={game.checkNotice + game.turn + (game.cursor ?? game.length)} />}
  </View>;
  let content: ReactNode;
  if (props.replay) {
    // Keep the move list usable on short screens and at large accessibility text sizes.
    const pin = wide || height - insets.top - insets.bottom - boardWidth * 1.11 > 330 * Math.max(1, fontScale);
    const boardHeader = <View style={styles.frame}>{heading}{board}</View>;
    content = <View style={[styles.replayFrame, { maxWidth: frameWidth + 32 }]}>
      {pin ? <>{heading}<View style={[styles.pinnedBody, wide && styles.columns]}>
        {board}<View style={styles.pinnedPanel}>{props.children()}</View>
      </View></> : props.children(boardHeader)}
    </View>;
  } else {
    content = <ScrollView style={styles.scroll} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.scrollContent}>
      <View style={[styles.frame, { maxWidth: frameWidth }]}>{heading}
        <View style={[styles.body, wide && styles.columns]}>{board}
          <View style={[styles.details, wide && styles.sidebar]}>{props.children}</View>
        </View>
      </View>
    </ScrollView>;
  }
  return <SafeAreaView style={chrome.screen} edges={nativeHeader ? ['left', 'right'] : ['left', 'top', 'right']}>
    {content}<Toolbar>{props.bar}</Toolbar>
  </SafeAreaView>;
}

function Matchup({ game }: { game: Game }) {
  const mode = game.settings.red !== game.settings.black ? '人机对弈' : game.settings.red === 'ai' ? 'AI 对弈' : '双人对弈';
  return <View style={styles.group}>
    <SectionTitle detail={mode}>对阵</SectionTitle>
    <View style={[chrome.card, styles.players]}>
      {(['red', 'black'] as const).map(side => {
        const red = side === 'red';
        const human = game.settings[side] === 'human';
        return <View key={side} style={[styles.player, !red && styles.secondPlayer]}>
          <View style={[styles.avatar, { backgroundColor: red ? ui.redWash : ui.grayWash }]}>
            <Icon name={human ? 'person' : 'computer'} color={red ? ui.red : ui.graphite} size={20} />
          </View>
          <View style={styles.playerInfo}><Text style={styles.playerSide}>{red ? '红方' : '黑方'}</Text>
            <Text style={styles.playerName}>{human ? '玩家' : 'AI 电脑'}</Text></View>
        </View>;
      })}
    </View>
  </View>;
}

function lastAnalysis(game: Game) {
  if (game.liveEvaluation) return `AI 搜索中　评分 ${formatScore(game.liveEvaluation.score, game.turn)}　深度 ${game.liveEvaluation.depth} 层`;
  const report = game.lastAI;
  if (!report) return null;
  const timing = report.sample.timing;
  let detail = report.sample.source === 'forced' ? '唯一合法着' : '备用着法 · 暂无评分';
  if (report.evaluation) {
    const depth = timing?.graph ? (timing.graph.distance === null ? '残局图和棋' : `距终局 ${timing.graph.distance} 手`) : `深度 ${report.evaluation.depth} 层`;
    detail = `评分 ${formatScore(report.evaluation.score, report.turn)}　${depth}`;
  }
  return `${timing?.path === 'cpp' ? 'C++' : 'AI'} 上一步　${report.name}　${detail}`;
}

export default function App() {
  const { game, hold, setHold, sheet, setSheet, editing, setEditing } = useSession();
  const [draft, setDraft] = useState<Settings>(game.settings);
  const [opening, setOpening] = useState<PieceColor>('red');
  const [side, setSide] = useState<PieceColor>('red');
  function open(next: SheetMode) {
    setDraft(next === 'new' ? { ...game.settings, moveTimeMs: 5000 } : game.settings);
    setSide(next === 'new' ? opening : game.turn);
    setSheet({ mode: next, visible: true });
  }
  function close() { setSheet({ ...sheet, visible: false }); }
  function confirm() {
    if (sheet.mode === 'new') setOpening(side);
    game.apply(draft, side, sheet.mode === 'new');
    close();
    setHold(false);
  }
  const analysis = lastAnalysis(game);
  return <>
    {editing ? <SetupEditor initial={game.state.pieces} side={game.turn} onCancel={() => setEditing(false)}
      onSave={(pieces, turn) => { game.startSetup(pieces, turn); setEditing(false); setHold(false); }} /> :
      <BoardScreen bar={<>
        <Tool icon="menu" label="菜单" onPress={() => open('menu')} />
        <Tool icon="undo" label="悔棋" disabled={!game.canUndo} onPress={() => { setHold(game.undoReturnsToAI); game.undo(); }} />
        <Tool icon="replay" label="打谱" onPress={() => router.push('/replay')} />
        <Tool icon="settings" label="设置" onPress={() => open('settings')} />
      </>}>
        <Matchup game={game} />
        {(game.engineError || hold) && <View style={chrome.card}>
          {game.engineError && <><Text selectable style={[chrome.error, styles.message]}>{game.engineError}</Text>
            <ActionRow icon="play" label="重试 C++ 行棋" onPress={game.retry} /></>}
          {hold && <ActionRow icon="play" label="继续对局" onPress={() => setHold(false)} />}
        </View>}
        {analysis && <View style={styles.group}><SectionTitle>行棋分析</SectionTitle>
          <Text selectable style={[chrome.card, chrome.body, styles.message]}>{analysis}</Text></View>}
        {game.showHints && <View style={styles.group}><SectionTitle>走法提示</SectionTitle>
          <Text style={[chrome.card, chrome.body, styles.message]}>{game.candidates[0]?.name ?? '正在分析…'}</Text></View>}
        {game.settings.candidatePanel && <MoveAnalysis moves={game.candidates} turn={game.turn} finished={game.finished} />}
      </BoardScreen>}
    <GameSheet mode={sheet.mode} visible={sheet.visible} draft={draft} setDraft={setDraft} side={side} setSide={setSide} samples={game.samples}
      onNew={() => open('new')} onEdit={() => { close(); setEditing(true); }} onClose={close} onConfirm={confirm} />
  </>;
}

export function ReplayScreen() {
  const { game, setHold } = useSession();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const cursor = game.cursor ?? game.length;
  function leave() { if (router.canGoBack()) router.back(); else router.replace('/'); }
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
    } catch (e) { setMessage(e instanceof Error ? e.message : '棋谱操作失败'); }
    finally { setBusy(false); }
  }
  const files = <>
    <View style={styles.group}><SectionTitle>棋谱文件</SectionTitle><View style={chrome.card}>
      <ActionRow icon="import" label="导入棋谱" disabled={busy} onPress={() => recordAction('import')} /><View style={chrome.divider} />
      <ActionRow icon="export" label="导出棋谱" disabled={busy} onPress={() => recordAction('export')} />
    </View></View>
    <View style={styles.group}><SectionTitle>本机存档</SectionTitle><View style={chrome.card}>
      <ActionRow icon="save" label="保存到本机（覆盖存档）" disabled={busy} onPress={() => recordAction('save')} /><View style={chrome.divider} />
      <ActionRow icon="load" label="读取存档" disabled={busy} onPress={() => recordAction('load')} />
    </View></View>
    {!!message && <Text accessibilityLiveRegion="polite" selectable style={chrome.note}>{message}</Text>}
  </>;
  return <BoardScreen replay bar={<>
    <Tool icon="back" label="返回对局" onPress={leave} />
    <Tool icon="first" label="起局" disabled={!cursor} onPress={() => game.setCursor(0)} />
    <Tool icon="previous" label="上一步" disabled={!cursor} onPress={() => game.setCursor(cursor - 1)} />
    <Tool icon="forward" label="下一步" disabled={cursor === game.length} onPress={() => game.setCursor(cursor + 1)} />
    <Tool icon="last" label="末局" disabled={cursor === game.length} onPress={() => game.setCursor(game.length)} />
  </>}>
    {boardHeader => <ReplayPanel boardHeader={boardHeader} notation={game.notation} cursor={cursor} onSelect={game.setCursor}
      result={game.finished ? game.status : undefined} files={files} onContinue={() => { game.continueHere(); setHold(false); leave(); }} />}
  </BoardScreen>;
}

const styles = StyleSheet.create({
  navButton: { minHeight: 44, minWidth: 44, justifyContent: 'center' }, navLabel: { color: ui.tint, fontSize: 16 },
  scroll: { flex: 1 }, scrollContent: { alignItems: 'center', paddingHorizontal: 16, paddingTop: 10, paddingBottom: 20 },
  frame: { width: '100%', gap: 7 }, statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 33, paddingBottom: 5 },
  dot: { width: 8, height: 8, borderRadius: 4 }, status: { flex: 1, color: ui.ink, fontWeight: '500', fontSize: 15 },
  counter: { fontSize: 13, fontVariant: ['tabular-nums'], color: ui.secondary },
  body: { alignItems: 'center', gap: 21 }, columns: { flexDirection: 'row', alignItems: 'flex-start', gap: 28 },
  details: { width: '100%', gap: 18 }, sidebar: { flex: 1, minWidth: 0 }, group: { gap: 8 },
  boardShadow: { backgroundColor: COLORS.board, shadowColor: '#4A4A44', shadowOpacity: 0.22, shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 }, elevation: 8 },
  players: { flexDirection: 'row', alignItems: 'center', paddingVertical: 16 },
  player: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12 },
  secondPlayer: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: ui.line },
  avatar: { width: 36, height: 36, borderRadius: 12, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  playerInfo: { flex: 1, gap: 2 }, playerSide: { color: ui.secondary, fontSize: 13 }, playerName: { fontSize: 17, color: ui.ink, fontWeight: '600' },
  message: { paddingHorizontal: 16, paddingVertical: 13 },
  replayFrame: { flex: 1, minHeight: 0, width: '100%', alignSelf: 'center', paddingHorizontal: 16, paddingTop: 8, gap: 5 },
  pinnedBody: { flex: 1, minHeight: 0, gap: 6 }, pinnedPanel: { flex: 1, minWidth: 0, minHeight: 0, alignSelf: 'stretch' },
});
