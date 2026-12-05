import { StyleSheet, Text, View } from 'react-native';
import { chrome, SectionTitle, ui } from '../../ui/game-chrome';
import { forcedWinDistance } from '../engine/chess-ai';
import type { PieceColor } from '../types';

interface Props {
  moves: { name: string; score: number; depth: number }[];
  turn: PieceColor;
  finished: boolean;
}

export function formatScore(score: number, turn: PieceColor) {
  const redScore = turn === 'red' ? score : -score;
  if (forcedWinDistance(redScore) !== null) return redScore > 0 ? '红方有杀棋' : '黑方有杀棋';
  return redScore > 0 ? '+' + redScore : String(redScore);
}

export function MoveAnalysis({ moves, turn, finished }: Props) {
  return <View style={styles.panel}>
    <SectionTitle detail={moves.length ? `${moves.length} 着` : undefined}>{`${turn === 'red' ? '红方' : '黑方'}候选着法`}</SectionTitle>
    <View style={[chrome.card, styles.table]}>
      <View style={styles.row}><Text style={[chrome.note, styles.move]}>着法</Text>
        <Text style={[chrome.note, styles.score]}>评分</Text><Text style={[chrome.note, styles.depth]}>深度</Text></View>
      {moves.map((move, i) => <View style={[styles.row, styles.dataRow]} key={i}>
        <Text style={[chrome.body, styles.move]}>{move.name}</Text>
        <Text style={[chrome.body, styles.score]}>{formatScore(move.score, turn)}</Text>
        <Text style={[chrome.note, styles.depth]}>{move.depth} 层</Text>
      </View>)}
      {!moves.length && <Text style={[chrome.note, styles.empty]}>{finished ? '无合法着法' : '正在计算候选着法…'}</Text>}
    </View>
    <Text style={chrome.note}>按行棋方优先级排序 · 正分红优，负分黑优</Text>
  </View>;
}

const styles = StyleSheet.create({
  panel: { gap: 8 }, table: { paddingHorizontal: 16, paddingVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36 },
  dataRow: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: ui.line },
  move: { flex: 1 }, score: { flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  depth: { width: 50, textAlign: 'right', fontVariant: ['tabular-nums'] }, empty: { paddingVertical: 9 },
});
