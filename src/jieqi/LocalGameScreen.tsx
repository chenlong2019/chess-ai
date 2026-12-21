import { router } from 'expo-router';
import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  canUndo, capturedPieces, createGame, legalTargets, playMove, undoMove, type Game, type Move, type Side,
} from '../../modules/jieqi-engine/rules';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { boardHeightPerWidth as boardRatio } from '../xiangqi/layout';
import { CheckNotice } from '../xiangqi/render/CheckNotice';
import { SoundEffectsContext, useGameAudio } from '../xiangqi/useGameAudio';
import { CaptureRow } from './CapturedPieces';
import { GameDialog, type Dialog } from './GameDialog';
import { JieqiBoard } from './JieqiBoard';
import { moveFeedback, resultTitle, sideName } from './labels';
import { loadLocalGame, storeLocalGame } from './localSession';

function goBack() {
  router.dismissTo('/jieqi');
}

export default function LocalGameScreen() {
  const palette = useAppearance();
  const [initial, setInitial] = useState<Game | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    loadLocalGame().then(saved => { if (active) setInitial(saved ?? createGame()); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  if (initial) return <Match initial={initial} />;
  return <View style={[styles.loading, { backgroundColor: palette.bg }]}>
    {failed ? <>
      <Text style={[styles.text, { color: palette.text }]}>无法读取上次的揭棋对局</Text>
      <Pressable accessibilityRole="button" onPress={() => setInitial(createGame())} style={styles.link}>
        <Text style={[styles.linkText, { color: palette.accent }]}>开始新对局</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={goBack} style={styles.link}>
        <Text style={[styles.linkText, { color: palette.accent }]}>返回揭棋</Text>
      </Pressable>
    </> : <ActivityIndicator color={palette.accent} />}
  </View>;
}

const tools = [
  ['flip', '翻转', 'flip'], ['undo', '悔棋', 'undo'], ['history', '着法', 'menu'], ['restart', '重开', 'history'],
] as const;

function Match({ initial }: { initial: Game }) {
  const palette = useAppearance();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const width = window.width - insets.left - insets.right;
  const height = window.height - insets.top - insets.bottom;
  const split = width >= 860 || (width >= 568 && width > height * 1.15);
  const compact = height < 720;
  const gap = split ? (height < 640 ? 8 : 22) : compact ? 6 : 14;
  const rail = Math.min(364, Math.max(248, width * 0.35));
  const captureHeight = compact ? 32 : split ? 48 : 42;
  // 竖屏为标题、状态和底部工具栏留出高度。横屏将它们放在侧栏。
  const controlsHeight = split ? 2 * gap : (compact ? 140 : 168) + gap;
  const boardWidth = (height - controlsHeight - 2 * captureHeight) / boardRatio;
  const size = Math.floor(split ? Math.min(696, width - rail - 3 * gap, Math.max(160, boardWidth))
    : Math.min(604, width - 16, Math.max(250, boardWidth)));
  const [game, setGame] = useState(initial);
  const [flipped, setFlipped] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [feedback, setFeedback] = useState<ReturnType<typeof moveFeedback>>();
  const [motion, setMotion] = useState<Move | null>(null);
  const finishMotion = useCallback((move: Move) => {
    setMotion(current => current === move ? null : current);
  }, []);
  const finishEffect = useCallback(() => {
    setFeedback(current => current === feedback ? undefined : current);
  }, [feedback]);
  // 仅实走触发。普通落子音即时播放，将军和绝杀音跟随棋盘特效。
  const active = motion && feedback?.label ? undefined : feedback;
  const visibleDialog = dialog === 'result' && (motion || feedback?.label) ? null : dialog;
  const { board, turn, moves, check, result } = game;
  const undoable = canUndo(game);
  const captures = useMemo(() => capturedPieces(moves), [moves]);
  // 两排按较多的一排统一缩放，给棋子两侧和阴影留出余量。
  const captureSize = Math.min(captureHeight - 12, (size - 8) / Math.max(1, captures.red.length, captures.black.length));
  const targets = useMemo(() => selected == null ? [] : legalTargets(game, selected), [game, selected]);
  const current = sideName[turn];
  const effects = useContext(SoundEffectsContext);
  useGameAudio(false, effects, active, active?.label === '绝杀');

  function update(next: Game | null, move?: Move) {
    setSelected(null);
    setNotice('');
    setFeedback(move && next ? moveFeedback(move, next.result) : undefined);
    setMotion(move ?? null);
    setGame(next ?? createGame());
    setDialog(next?.result ? 'result' : null);
    storeLocalGame(next).then(() => setSaveFailed(false)).catch(() => setSaveFailed(true));
  }

  function undo() {
    if (undoable) update(undoMove(game));
  }

  function onPoint(at: number) {
    if (result || dialog) return;
    setNotice('');
    if (board[at]?.side === turn) {
      setSelected(selected === at ? null : at);
      return;
    }
    if (selected == null) {
      if (board[at]) setNotice('请选择己方棋子');
      return;
    }
    const next = playMove(game, selected, at);
    if (!next) {
      setNotice(check ? '请先应将' : '这里不能走，请换个落点');
      return;
    }
    update(next.game, next.move);
  }

  function restart() {
    setFlipped(false);
    update(null);
  }

  const warning = saveFailed ? '本机保存失败，进度可能丢失' : notice || (selected != null && !targets.length ? '无合法落点，请换子' : '');
  const hidden = (side: Side) => board.filter(p => p?.side === side && p.hidden).length;
  const title = result ? resultTitle(result) : `${current}${check ? '应将' : '走棋'}`;
  const header = <View style={[styles.header, compact && styles.compactRow]}>
    <Pressable accessibilityRole="button" accessibilityLabel="返回揭棋" style={styles.link} onPress={goBack}>
      <AppIcon name="back" color={palette.accent} size={20} />
      <Text style={[styles.linkText, { color: palette.accent }]}>揭棋</Text>
    </Pressable>
    <Text accessibilityRole="header" style={[styles.heading, { color: palette.text }]}>双人对弈</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="揭棋规则" style={styles.link} onPress={() => setDialog('rules')}>
      <AppIcon name="book" color={palette.accent} size={18} />
      <Text style={[styles.linkText, { color: palette.accent }]}>规则</Text>
    </Pressable>
  </View>;
  const status = <View style={[styles.status, compact && styles.compactRow, { backgroundColor: palette.surface }]}>
    <View style={styles.turn}>
      <View style={[styles.dot, { backgroundColor: result ? palette.accent : turn === 'red' ? palette.danger : palette.text }]} />
      <Text testID="jieqi-turn" accessibilityLiveRegion="polite" style={[styles.heading, { color: check && !result ? palette.danger : palette.text }]}>{title}</Text>
    </View>
    {warning ? <Text accessibilityRole="alert" style={[styles.caption, { color: palette.danger }]}>{warning}</Text> : <View style={styles.counts}>
      <Text style={[styles.caption, { color: palette.secondaryText }]}>暗子</Text>
      <Text style={[styles.total, { color: palette.danger }]}>红 {hidden('red')}</Text>
      <Text style={[styles.total, { color: palette.text }]}>黑 {hidden('black')}</Text>
    </View>}
  </View>;
  const boardView = <View style={[styles.boardArea, { width: size }]}>
    <CaptureRow top pieces={flipped ? captures.black : captures.red} size={captureSize} height={captureHeight} />
    <JieqiBoard size={size} flipped={flipped} dark={palette.darkBoard} board={board} turn={turn}
      moves={moves} selected={selected} targets={targets} locked={!!result || !!dialog} onPoint={onPoint}
      motion={motion} onMotionEnd={finishMotion} />
    <CaptureRow pieces={flipped ? captures.red : captures.black} size={captureSize} height={captureHeight} />
    {active?.label && <CheckNotice key={moves.length} label={active.label} onComplete={finishEffect} />}
  </View>;
  const bar = <View style={[styles.tools, { backgroundColor: palette.surface }]}>
    {tools.map(([key, name, icon]) => {
      const disabled = key === 'undo' && !undoable;
      const label = result && key === 'restart' ? '再来一局' : name;
      const color = disabled ? palette.secondaryText : palette.accent;
      const description = key === 'flip' ? '翻转棋盘' : key === 'history' ? '着法列表' : label;
      return <Pressable key={key} accessibilityRole="button" accessibilityLabel={description}
        disabled={disabled} accessibilityState={{ disabled }}
        onPress={() => {
          if (key === 'flip') setFlipped(value => !value);
          else if (key === 'undo') undo();
          else if (key === 'restart' && result) restart();
          else setDialog(key);
        }} style={({ pressed }) => [styles.tool, compact && styles.compactRow, disabled && styles.disabled,
          pressed && { backgroundColor: palette.tint }]}>
        <AppIcon name={icon} size={21} color={color} />
        <Text style={[styles.toolLabel, { color }]}>{label}</Text>
      </Pressable>;
    })}
  </View>;
  return <View testID="jieqi-local" style={[styles.root, { backgroundColor: palette.bg }]}>
    <View style={styles.root} aria-hidden={!!visibleDialog} importantForAccessibility={visibleDialog ? 'no-hide-descendants' : 'auto'}
      pointerEvents={visibleDialog ? 'none' : 'auto'}>
      {split ? <View style={[styles.split, { gap }]}>
        {boardView}
        <View style={{ width: rail, maxHeight: height - 2 * gap }}>
          <ScrollView contentContainerStyle={{ gap: Math.min(14, gap) }} showsVerticalScrollIndicator={false}>
            {header}{status}{bar}
          </ScrollView>
        </View>
      </View> : <ScrollView contentContainerStyle={[styles.stack, { paddingBottom: gap }]} showsVerticalScrollIndicator={false}>
        <View style={{ width: Math.min(width - 16, 604), flexGrow: 1 }}>
          {header}{status}
          <View style={styles.stage}>{boardView}</View>
          {bar}
        </View>
      </ScrollView>}
    </View>
    {visibleDialog && <GameDialog dialog={visibleDialog} result={result} moves={moves} onRestart={restart}
      onUndo={undoable ? undo : undefined} close={() => setDialog(null)} />}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  split: { flex: 1, justifyContent: 'center', alignItems: 'center', flexDirection: 'row' },
  boardArea: { alignSelf: 'center', flexShrink: 0 },
  stack: { flexGrow: 1, alignItems: 'center' },
  stage: { flexGrow: 1, justifyContent: 'center' },
  compactRow: { minHeight: 44, paddingVertical: 0 },
  header: { minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  link: { minWidth: 60, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  linkText: { fontSize: 16, fontWeight: '500' },
  heading: { fontSize: 18, fontWeight: '700', lineHeight: 25 },
  status: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 9, gap: 6, minHeight: 52, borderRadius: 16 },
  turn: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 11, height: 11, borderRadius: 6 },
  counts: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  caption: { fontSize: 14, lineHeight: 21 },
  total: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  text: { fontSize: 16, fontWeight: '600' },
  tools: { flexDirection: 'row', borderRadius: 17, padding: 4 },
  tool: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 54, gap: 4, borderRadius: 13 },
  disabled: { opacity: 0.5 },
  toolLabel: { fontSize: 13, fontWeight: '500' },
});
