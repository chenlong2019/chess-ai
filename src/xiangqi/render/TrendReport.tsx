import { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import { copyText } from '../clipboard';
import { engineLabels } from '../gameEngine';
import { writeTextFile } from '../recordFile';
import { moveGrades } from '../trendMove';
import { buildTrendReport, gradeRules, redScoreLabel, trendMainLine, trendReportText,
  type ReportGrade, type ReportMove, type TrendReportData, type TrendScan } from '../trendReport';
import { useWindowLayout } from '../windowLayout';
import { Sheet } from './Sheet';
import { gradeColors } from './TrendMoveOverlay';

interface Props {
  review: Parameters<typeof trendMainLine>[0];
  title: string;
  engine: TrendReportData['engine'];
  scan: TrendScan;
  onSelect: (ply:number) => void;
  onClose: () => void;
}

const sides = {all:'全部',red:'红方',black:'黑方'} as const;

function MoveRow({move:m,report,onSelect}:{move:ReportMove; report:TrendReportData; onSelect:Props['onSelect']}) {
  const colors = useAppearance();
  const before = report.positions[m.ply-1], after = report.positions[m.ply];
  const color = m.grade === '未评级' ? colors.secondaryText : gradeColors[m.grade];
  const original = m.best?.xyxy !== m.engineFirst?.xyxy && m.engineFirst;
  const comparison = m.comparisonPly && m.comparisonPly !== m.ply ? `（第 ${m.comparisonPly} 手后）` : '';
  const score = `红分 ${redScoreLabel(m.redScoreBefore)} → ${redScoreLabel(m.comparisonRedScore ?? m.redScoreAfter)}${comparison}`;
  const reason = m.moverChange !== null && m.reason === '按失分评级' ? `${sides[m.side][0]}失 ${-m.moverChange} 分` : m.reason;
  const details = `${score} · ${reason}`;
  const note = [original && `原首选 ${original.name}`, before.terminal || after.terminal,
    ...before.banned.map(b => `${b.name} 因${b.reason}禁走`)].filter(Boolean).join(' · ');
  const label = `第 ${m.ply} 手，${sides[m.side]}，实战 ${m.played.name}，${m.grade}，最佳 ${m.best?.name ?? '暂无'}，${details}`;
  return <Pressable accessibilityRole="button" accessibilityLabel={note ? label+'，'+note : label}
    accessibilityHint="在棋盘查看此手" onPress={()=>onSelect(m.ply)}
    style={({pressed})=>[styles.move,{borderColor:colors.separator},pressed && {backgroundColor:colors.tint}]}>
    <View style={styles.index}>
      <Text style={[styles.label,{color:m.side==='red' ? colors.danger : colors.text}]}>{m.ply} {sides[m.side][0]}</Text>
      <View style={styles.tag}><View style={[styles.dot,{backgroundColor:color}]}/>
        <Text style={[styles.small,{color:colors.text}]}>{m.grade}</Text></View>
    </View>
    <View style={styles.content}>
      <View style={styles.names}>
        <Text style={[styles.small,{color:colors.secondaryText}]}>实战 <Text style={[styles.name,{color:colors.text}]}>{m.played.name}</Text></Text>
        <Text style={[styles.small,{color:colors.secondaryText}]}>最佳 <Text style={[styles.name,{color:colors.accent}]}>{m.best?.name ?? '—'}</Text></Text>
      </View>
      <Text style={[styles.small,{color:colors.secondaryText}]}>{details}</Text>
      {!!note && <Text style={[styles.small,{color:colors.text}]}>{note}</Text>}
    </View>
    <AppIcon name="chevron" size={14} color={colors.secondaryText}/>
  </Pressable>;
}

function ExportActions({report,compact}:{report:TrendReportData; compact:boolean}) {
  const colors = useAppearance();
  const [busy,setBusy] = useState<'copy'|'export'|null>(null);
  const [feedback,setFeedback] = useState('');
  async function transfer(action:'copy'|'export') {
    if (busy) return;
    setBusy(action);
    setFeedback('');
    try {
      if (action === 'copy') {
        const copied = await copyText(trendReportText(report));
        setFeedback(copied ? `已复制主线报告（${report.progress.completed}/${report.progress.total} 个局面）` : '复制失败，请尝试导出 JSON');
      } else {
        await writeTextFile(JSON.stringify(report,null,2), 'xiangqi-trend-report.json', 'application/json', '导出局势分析报告');
      }
    } catch {
      setFeedback(action === 'copy' ? '复制失败，请尝试导出 JSON' : '导出失败，请尝试复制报告');
    } finally { setBusy(null); }
  }
  return <View style={[styles.footer,{borderColor:colors.separator}]}>
    {(!compact || !!feedback) && <Text accessibilityLiveRegion="polite" style={[styles.small,{color:colors.secondaryText,textAlign:'center'}]}>
      {feedback || '复制或导出整条主线，含 FEN、评分和搜索数据'}
    </Text>}
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" accessibilityHint="包含整条主线" disabled={!!busy} onPress={()=>transfer('copy')}
        style={({pressed})=>[styles.action,{backgroundColor:colors.tint},(pressed || !!busy) && styles.pressed]}>
        <Text style={[styles.name,{color:colors.accent}]}>{busy==='copy' ? '复制中…' : '复制报告'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityHint="包含整条主线" disabled={!!busy} onPress={()=>transfer('export')}
        style={({pressed})=>[styles.action,{backgroundColor:colors.accent},(pressed || !!busy) && styles.pressed]}>
        <Text style={[styles.name,{color:colors.onAccent}]}>{busy==='export' ? '导出中…' : '导出 JSON'}</Text>
      </Pressable>
    </View>
  </View>;
}

export function TrendReport({review,title,engine,scan,onClose,onSelect}:Props) {
  const colors = useAppearance();
  const {height,fontScale} = useWindowLayout();
  const [side,setSide] = useState<keyof typeof sides>('all');
  const [grade,setGrade] = useState<ReportGrade|null>(null);
  const [rules,setRules] = useState(false);
  const line = useMemo(()=>trendMainLine(review),[review]);
  const {points,errors,timeMs,analyzingPly} = scan;
  const report = useMemo(()=>buildTrendReport(line,title,engine,{points,errors,timeMs,analyzingPly}),
    [line,title,engine,points,errors,timeMs,analyzingPly]);
  const {counts,progress,positions,moves} = report;
  const filtered = moves.filter(m => (side==='all' || side===m.side) && (!grade || grade===m.grade));
  const failed = positions.find(p=>p.error);
  const compact = height < 460*fontScale;
  const scrollFilters = height < 640*fontScale || rules || !!failed;
  const status = `${engineLabels[engine]} · ${timeMs/1000} 秒/步 · 已分析 ${progress.completed}/${progress.total} 个局面`;
  const summary = <View style={styles.summary}>
    {!compact && <Text style={[styles.small,{color:colors.secondaryText}]}>{status}</Text>}
    {failed && <Text style={[styles.small,{color:colors.danger}]}>
      {failed.ply ? `第 ${failed.ply} 手后` : '开局'}{failed.status} · {failed.error}{progress.failures>1 ? `（共 ${progress.failures} 处）` : ''}
    </Text>}
    <View style={[styles.sides,{backgroundColor:colors.secondarySurface},compact && {marginVertical:5}]}>
      {(['all','red','black'] as const).map(key => <Pressable key={key} accessibilityRole="button" accessibilityState={{selected:side===key}}
        onPress={()=>setSide(key)} style={[styles.action,side===key && {backgroundColor:colors.surface}]}>
        <Text style={[styles.label,{color:side===key ? colors.accent : colors.secondaryText}]}>{sides[key]} {counts[key].total}</Text>
      </Pressable>)}
    </View>
    <View style={styles.grades}>
      {moveGrades.map(g=><Pressable key={g} accessibilityRole="button" accessibilityState={{selected:grade===g}}
        accessibilityLabel={`${g} ${counts[side][g]} 手`} onPress={()=>setGrade(grade===g ? null : g)}
        style={({pressed})=>[styles.grade,{borderColor:grade===g ? gradeColors[g] : colors.separator,
          backgroundColor:grade===g ? gradeColors[g]+'22' : colors.surface},pressed && styles.pressed]}>
        <View style={[styles.line,{backgroundColor:gradeColors[g]}]}/>
        <Text style={[styles.label,{color:colors.text}]}>{g}</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.count,{color:colors.text},counts[side][g]>=1000 && {fontSize:15}]}>{counts[side][g]}</Text>
      </Pressable>)}
    </View>
    <View style={styles.row}>
      <Pressable accessibilityRole="button" accessibilityState={{selected:!grade}} onPress={()=>setGrade(null)} style={styles.button}>
        <Text style={[styles.label,{color:grade ? colors.secondaryText : colors.accent}]}>全部等级</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{selected:grade==='未评级'}} style={styles.button}
        onPress={()=>setGrade(grade==='未评级' ? null : '未评级')}>
        <Text style={[styles.label,{color:grade==='未评级' ? colors.accent : colors.secondaryText}]}>未评级 {counts[side].未评级}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{expanded:rules}} onPress={()=>setRules(!rules)} style={styles.button}>
        <Text style={[styles.label,{color:colors.accent}]}>{rules ? '收起说明' : '评级说明'}</Text>
      </Pressable>
    </View>
    {rules && <View style={[styles.rules,{backgroundColor:colors.secondarySurface}]}>
      {gradeRules.map(rule=><Text key={rule} style={[styles.small,{color:colors.text}]}>{rule}</Text>)}
    </View>}
  </View>;
  return <Sheet visible onClose={onClose} style={styles.sheet}>
    <View style={[styles.row,styles.header,compact && {paddingTop:2,paddingBottom:2}]}>
      <View style={[styles.content,compact && styles.shortHeader]}>
        <Text accessibilityRole="header" style={[styles.title,{color:colors.text}]}>分析报告</Text>
        <Text numberOfLines={1} style={[styles.small,{color:colors.secondaryText,flexShrink:1}]}>{compact ? status : title}</Text>
      </View>
      <Pressable accessibilityRole="button" onPress={onClose} style={styles.button}>
        <Text style={[styles.name,{color:colors.accent}]}>关闭</Text>
      </Pressable>
    </View>
    {!scrollFilters && summary}
    <FlatList key={`${side}-${grade}`} data={filtered} keyExtractor={item=>String(item.ply)} style={styles.list}
      ListHeaderComponent={<>{scrollFilters && summary}
        <View style={[styles.row,styles.listHeader,{backgroundColor:colors.secondarySurface}]}>
          <Text style={[styles.small,{color:colors.text}]}>{grade ?? '主线'} · {filtered.length} 手</Text>
          <Text style={[styles.small,{color:colors.secondaryText}]}>点着法回看棋盘</Text>
        </View>
      </>}
      ListEmptyComponent={<Text style={[styles.empty,{color:colors.secondaryText}]}>{moves.length ? '没有符合条件的着法' : '主线暂无着法'}</Text>}
      renderItem={({item})=><MoveRow move={item} report={report} onSelect={onSelect}/>}/>
    <ExportActions report={report} compact={compact}/>
  </Sheet>;
}

const styles = StyleSheet.create({
  sheet:{height:'90%',maxHeight:880},
  row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
  header:{paddingHorizontal:16,paddingTop:12,paddingBottom:6},
  shortHeader:{flexDirection:'row',alignItems:'center',gap:12},
  title:{fontSize:21,fontWeight:'700'},
  button:{minHeight:44,minWidth:44,alignItems:'center',justifyContent:'center'},
  small:{fontSize:13,lineHeight:19,fontVariant:['tabular-nums']},
  name:{fontSize:16,fontWeight:'600'},
  label:{fontSize:14,fontWeight:'600',fontVariant:['tabular-nums']},
  summary:{paddingHorizontal:14},
  sides:{flexDirection:'row',borderRadius:12,padding:3,marginVertical:10},
  action:{flex:1,minHeight:44,borderRadius:9,alignItems:'center',justifyContent:'center'},
  grades:{flexDirection:'row',gap:5},
  grade:{flex:1,borderWidth:1,borderRadius:10,paddingBottom:6,alignItems:'center',gap:3},
  line:{width:20,height:3,borderRadius:2,marginBottom:2},
  count:{fontSize:19,fontWeight:'700',fontVariant:['tabular-nums']},
  rules:{padding:12,gap:6,borderRadius:10,marginBottom:10},
  list:{flex:1},
  listHeader:{paddingHorizontal:16,paddingVertical:6},
  move:{flexDirection:'row',alignItems:'center',gap:9,paddingHorizontal:14,paddingVertical:12,borderBottomWidth:StyleSheet.hairlineWidth},
  index:{minWidth:56,gap:4,alignItems:'center'},
  tag:{flexDirection:'row',gap:4,alignItems:'center'},
  dot:{width:8,height:8,borderRadius:4},
  content:{flex:1,gap:3},
  names:{flexDirection:'row',flexWrap:'wrap',columnGap:14},
  empty:{padding:22,textAlign:'center'},
  footer:{paddingHorizontal:16,paddingTop:8,paddingBottom:12,borderTopWidth:StyleSheet.hairlineWidth,gap:6},
  actions:{flexDirection:'row',gap:10},
  pressed:{opacity:0.65},
});
