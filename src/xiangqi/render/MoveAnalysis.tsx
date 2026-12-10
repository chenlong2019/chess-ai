import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { forcedWinDistance } from '../engine/chess-ai';
import type { PieceColor } from '../types';
import { useAppearance } from '../appearance';

interface Props {
  moves: { name: string; score: number; depth: number; solved?: boolean }[];
  turn: PieceColor;
  finished: boolean;
}

export function formatScore(score: number, turn: PieceColor) {
  const redScore = turn === 'red' ? score : -score;
  if (forcedWinDistance(redScore) !== null) return redScore > 0 ? '红方有杀棋' : '黑方有杀棋';
  return redScore > 0 ? '+' + redScore : String(redScore);
}

export function MoveAnalysis({ moves, turn, finished }: Props) {
  const palette = useAppearance();
  const ink = {color:palette.text};
  const muted = {color:palette.secondaryText};
  return <View style={[styles.panel,{backgroundColor:palette.surface}]}>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={[styles.title,ink]}>{turn === 'red' ? '红方' : '黑方'}候选着法</Text>
      {!!moves.length && <Text style={[styles.total,muted]}>{moves.length} 种</Text>}
    </View>
    <Text style={[styles.caption,muted]}>按推荐顺序排列，正分红优，负分黑优</Text>
    <View style={[styles.row,styles.columns,{borderColor:palette.separator}]}>
      <Text style={[styles.move,styles.caption,muted]}>着法</Text>
      <Text style={[styles.score,styles.caption,muted]}>评分</Text>
      <Text style={[styles.depth,styles.caption,muted]}>深度</Text>
    </View>
    <ScrollView key={turn} nestedScrollEnabled style={styles.list}>
      {moves.map((move, i) => {
        const score=formatScore(move.score,turn);
        const depth=move.solved ? '残局图' : move.depth+' 层';
        return <View accessible accessibilityLabel={`${move.name}，评分 ${score}，${move.solved ? depth : '深度 '+depth}`}
          style={[styles.row,styles.entry,{borderColor:palette.separator}]} key={i}>
          <Text style={[styles.move,ink,i===0 && styles.first]}>{move.name}</Text>
          <Text style={[styles.score,ink]}>{score}</Text>
          <Text style={[styles.depth,muted]}>{depth}</Text>
        </View>;
      })}
      {!moves.length && <Text accessibilityLiveRegion="polite" style={[styles.empty,muted]}>{finished ? '对局已结束' : '正在计算候选着法…'}</Text>}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding:16, gap:6, borderRadius:16 },
  header: { flexDirection:'row',justifyContent:'space-between',alignItems:'baseline',gap:8 },
  title: { fontSize:17,fontWeight:'600',flexShrink:1 },
  caption: { fontSize:13 },
  total: { fontSize:13,fontVariant:['tabular-nums'] },
  row: { flexDirection:'row',alignItems:'center',minHeight:34,gap:8 },
  columns: { borderBottomWidth:StyleSheet.hairlineWidth },
  entry: { paddingVertical:4,borderBottomWidth:StyleSheet.hairlineWidth },
  move: { flex:1,fontSize:15 },
  score: { minWidth:82,textAlign:'right',fontSize:15,fontVariant:['tabular-nums'] },
  depth: { width:50,textAlign:'right',fontSize:14,fontVariant:['tabular-nums'] },
  first: { fontWeight:'600' },
  list: { height:168,flexGrow:0 },
  empty: { fontSize:14,paddingVertical:10 },
});
