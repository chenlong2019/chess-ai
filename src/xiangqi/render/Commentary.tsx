import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import type { useGameScore } from '../useGameScore';

export function CommentaryToggle({enabled, compact, onPress}: {enabled:boolean; compact:boolean; onPress:() => void}) {
  const colors = useAppearance();
  const ink = enabled ? colors.onAccent : colors.accent;
  return <Pressable accessibilityRole="switch" accessibilityLabel="AI 解说" aria-checked={enabled} accessibilityState={{checked:enabled}}
    accessibilityHint="跟随棋局讲解当前局面和刚走的着法" onPress={onPress}
    style={({pressed}) => [styles.toggle, {backgroundColor:enabled ? colors.accent : colors.surface}, pressed && styles.pressed]}>
    {!compact && <AppIcon name="commentary" color={ink} size={17}/>}
    <Text style={[styles.toggleText, {color:ink}]}>AI 解说</Text>
  </Pressable>;
}

type Explanation = NonNullable<ReturnType<typeof useGameScore>['commentary']>;

export function CommentaryPanel({content}: {content:Explanation}) {
  const colors = useAppearance();
  const {finished, available, error, depth, evaluation, variation, open, loading, loadingReply} = content;
  const label = content.invalid ? '棋面解说' : finished ? '终局解说' : !available ? '棋面解说 · 无皮卡鱼引擎' : error ? '皮卡鱼暂不可用'
    : loading ? '皮卡鱼分析中' : depth ? `皮卡鱼 · ${depth} 层` : '棋面解说';
  return <View style={[styles.panel, {backgroundColor:colors.surface}]}>
    <View style={styles.row}>
      <View style={styles.source}>
        {loading ? <ActivityIndicator size="small" color={colors.accent}/> : <AppIcon name="commentary" size={17} color={colors.accent}/>}
        <Text style={[styles.label, {color:colors.secondaryText}]}>{label}</Text>
        {evaluation && <Text style={[styles.evaluation, {backgroundColor:colors.tint, color:colors.accent}]}>{evaluation}</Text>}
      </View>
      {!finished && error && <Pressable accessibilityRole="button" accessibilityLabel="重试皮卡鱼解说"
        onPress={content.retry} style={styles.action}><Text style={[styles.actionText, {color:colors.accent}]}>重试</Text></Pressable>}
      {!!variation && <Pressable accessibilityRole="button" accessibilityState={{expanded:open}}
        accessibilityLabel={open ? '收起变化' : '看变化'} onPress={content.onToggle}
        style={({pressed}) => [styles.action, pressed && styles.pressed]}>
        <Text style={[styles.actionText, {color:colors.accent}]}>{open ? '收起' : '看变化'}</Text>
        <View style={{transform:[{rotate:open ? '-90deg' : '90deg'}]}}><AppIcon name="chevron" size={15} color={colors.accent}/></View>
      </Pressable>}
    </View>
    {!!content.previous && <Text selectable style={[styles.previous,{color:colors.secondaryText}]}>{content.previous}</Text>}
    <Text selectable accessibilityLiveRegion="polite" style={[styles.text,{color:colors.text}]}>{content.summary}</Text>
    {open && !!variation && <View style={[styles.line, {borderTopColor:colors.separator}]}>
      <Text selectable style={[styles.text, {color:colors.text}]}>{variation}</Text>
      {loadingReply && <Text style={[styles.label,{color:colors.secondaryText}]}>正在推演应着…</Text>}
      {content.retryReply && <View style={styles.row}>
        <Text style={[styles.label,{color:colors.secondaryText}]}>暂时无法推演应着</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="重试推演应着" onPress={content.retryReply} style={styles.action}>
          <Text style={[styles.actionText,{color:colors.accent}]}>重试</Text>
        </Pressable>
      </View>}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  toggle:{minHeight:44, paddingHorizontal:11, borderRadius:22, flexDirection:'row', alignItems:'center', gap:6},
  toggleText:{fontSize:14, fontWeight:'600'},
  panel:{paddingHorizontal:15, paddingBottom:13, borderRadius:16},
  row:{minHeight:44, flexDirection:'row', gap:6, alignItems:'center', justifyContent:'space-between'},
  source:{flex:1, flexDirection:'row', alignItems:'center', flexWrap:'wrap', gap:6, paddingVertical:6},
  label:{fontSize:13, lineHeight:19, flexShrink:1, fontVariant:['tabular-nums']},
  evaluation:{fontSize:12, lineHeight:18, fontWeight:'600', paddingVertical:2, paddingHorizontal:7, borderRadius:7, overflow:'hidden'},
  text:{fontSize:15, lineHeight:23},
  previous:{fontSize:14, lineHeight:21, marginBottom:5},
  line:{paddingTop:10, marginTop:10, borderTopWidth:StyleSheet.hairlineWidth, gap:5},
  action:{minWidth:44, minHeight:44, flexDirection:'row', alignItems:'center', justifyContent:'flex-end', gap:3},
  actionText:{fontSize:14, fontWeight:'600'},
  pressed:{opacity:0.6},
});
