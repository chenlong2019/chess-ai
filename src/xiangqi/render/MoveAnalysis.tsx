import { ScrollView, StyleSheet, Text, View } from 'react-native';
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
    <Text style={styles.title}>{turn === 'red' ? '红方' : '黑方'}候选着法{moves.length ? `（${moves.length}）` : ''}</Text>
    <Text style={styles.caption}>按行棋方优先级排序 · 正分红优，负分黑优</Text>
    <View style={styles.row}><Text style={styles.move}>着法</Text><Text style={styles.score}>评分</Text><Text style={styles.depth}>深度</Text></View>
    <ScrollView key={turn} nestedScrollEnabled style={styles.list}>
      {moves.map((move, i) => <View style={styles.row} key={i}>
        <Text style={styles.move}>{move.name}</Text>
        <Text style={styles.score}>{formatScore(move.score, turn)}</Text>
        <Text style={styles.depth}>{move.depth} 层</Text>
      </View>)}
      {!moves.length && <Text>{finished ? '无合法着法' : '正在计算候选着法…'}</Text>}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding: 14, gap: 8, backgroundColor: '#F5F4EF', borderRadius: 8 },
  title: { fontSize: 16, fontWeight: '600' },
  caption: { color: '#565B57', fontSize: 12 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 28 },
  move: { flex: 1 },
  score: { width: 85, textAlign: 'right', fontVariant: ['tabular-nums'] },
  depth: { width: 52, textAlign: 'right' },
  list: { height: 168, flexGrow: 0 },
});
