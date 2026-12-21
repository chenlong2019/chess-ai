import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { guide } from '../../modules/jieqi-engine/guide';
import { opposite, type Move, type Position, type Side } from '../../modules/jieqi-engine/rules';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { Sheet } from '../xiangqi/render/Sheet';
import { CaptureSummary } from './CapturedPieces';
import { moveLabel, resultReason, resultTitle, sideName } from './labels';

export type Decision = 'restart' | 'resign' | 'agreement';
export type Dialog = Decision | 'rules' | 'history' | 'result';

export function MoveRow({ move, ply }: { move: Move; ply: number }) {
  const palette = useAppearance();
  return <View style={styles.move}>
    <Text style={[styles.index, { color: palette.secondaryText }]}>{ply}</Text>
    <Text style={[styles.side, { color: move.side === 'red' ? palette.danger : palette.text }]}>{sideName[move.side][0]}</Text>
    <Text style={[styles.notation, { color: palette.text }]}>{moveLabel(move)}</Text>
  </View>;
}

type Props = {
  dialog: Dialog; moves: readonly Move[]; turn: Side; result: Position['result'];
  close: () => void; confirm: (decision: Decision) => void; onUndo?: () => void;
};

export function GameDialog({ dialog, moves, turn, result, close, confirm, onUndo }: Props) {
  const palette = useAppearance();
  const { width, height } = useWindowDimensions();
  if (dialog === 'rules' || dialog === 'history') {
    return <Sheet visible onClose={close}>
      <View style={[styles.heading, { borderColor: palette.separator }]}>
        <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{dialog === 'rules' ? '揭棋规则' : '本局着法'}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={close} style={styles.close}>
          <AppIcon name="close" color={palette.secondaryText} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.list}>
        {dialog === 'rules' ? guide.map(([title, body]) => <View key={title} style={styles.rule}>
          <Text style={[styles.label, { color: palette.accent }]}>{title}</Text>
          <Text style={[styles.notation, { color: palette.text }]}>{body}</Text>
        </View>) : moves.map((move, index) => <MoveRow key={index} move={move} ply={index + 1} />)}
      </ScrollView>
    </Sheet>;
  }
  const finished = dialog === 'result' && result;
  const wideResult = !!finished && height < 460 && width >= 560;
  const [title, detail, action] = finished
    ? [resultTitle(finished), `${resultReason[finished.reason]} · 共 ${moves.length} 手`, '再来一局']
    : dialog === 'resign' ? [`${sideName[turn]}认输？`, `确认后本局结束，${sideName[opposite(turn)]}获胜。`, '确认认输']
    : dialog === 'agreement' ? [`${sideName[turn]}提议和棋`, `请${sideName[opposite(turn)]}确认是否同意和棋。`, '同意和棋']
    : ['重新开局？', '本局进度将清除，双方的暗子会重新打乱。', '重新开局'];
  const icon = finished ? finished.winner ? 'trophy' : 'users' : dialog === 'resign' ? 'flag' : dialog === 'agreement' ? 'users' : 'history';
  return <Sheet visible alert onClose={close} style={wideResult && styles.wideResult}>
    <ScrollView contentContainerStyle={[styles.content, wideResult && styles.compactContent]}>
      <View style={[styles.medal, { backgroundColor: palette.tint }]}><AppIcon name={icon} color={palette.accent} size={30} /></View>
      <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{title}</Text>
      <Text style={[styles.detail, { color: palette.secondaryText }]}>{detail}</Text>
      {finished && <CaptureSummary moves={moves} />}
      <View style={styles.buttons}>
        <Pressable accessibilityRole="button" onPress={close} style={[styles.button, styles.flex, { backgroundColor: palette.secondarySurface }]}>
          <Text style={[styles.label, { color: palette.text }]}>{finished ? '查看棋盘' : dialog === 'agreement' ? '继续对弈' : '取消'}</Text>
        </Pressable>
        {finished && onUndo && <Pressable accessibilityRole="button" onPress={onUndo}
          style={[styles.button, styles.undo, { backgroundColor: palette.tint }]}>
          <Text style={[styles.label, { color: palette.accent }]}>悔棋</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" onPress={() => confirm(dialog === 'result' ? 'restart' : dialog)}
          style={[styles.button, styles.flex, { backgroundColor: dialog === 'resign' ? palette.danger : palette.accent }]}>
          <Text style={[styles.label, { color: palette.onAccent }]}>{action}</Text>
        </Pressable>
      </View>
    </ScrollView>
  </Sheet>;
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 12, alignItems: 'center' },
  wideResult: { maxWidth: 520 },
  compactContent: { paddingVertical: 12, gap: 8 },
  title: { fontSize: 21, fontWeight: '700', lineHeight: 28 },
  detail: { fontSize: 15, lineHeight: 22, textAlign: 'center', marginBottom: 4 },
  medal: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  button: { minHeight: 46, alignSelf: 'stretch', borderRadius: 13, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  undo: { minWidth: 52 },
  label: { fontSize: 16, fontWeight: '600', userSelect: 'none' },
  buttons: { flexDirection: 'row', gap: 10, alignSelf: 'stretch' },
  flex: { flex: 1 },
  heading: { paddingLeft: 20, paddingRight: 10, minHeight: 60, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  list: { paddingVertical: 12, paddingHorizontal: 20, paddingBottom: 24 },
  rule: { gap: 4, paddingVertical: 7 },
  move: { flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 34 },
  index: { minWidth: 24, fontSize: 13, fontVariant: ['tabular-nums'] },
  side: { fontSize: 14, fontWeight: '700' },
  notation: { flexShrink: 1, fontSize: 15, lineHeight: 23 },
});
