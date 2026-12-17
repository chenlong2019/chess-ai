import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { FlatList, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from './AppIcon';
import { analysisEngineLabels, availableAnalysisEngines, type AnalysisEngine } from './analysisEngine';
import { ReplayButton } from './ReplayNavigation';
import { modalOrientations } from './windowLayout';
import { useAppearance } from './appearance';
import { deleteRecordVariation, type GameRecord, type RecordVariation } from './recordFormat';
import type { VariationFork } from './recordNavigation';
import { Sheet } from './render/Sheet';
import type { ReviewAnalysisMode } from './reviewAnalysis';
import type { ReviewPage } from './useReviewAnalysis';

interface Props {
  page: ReviewPage;
  onSelectPage: (page: ReviewPage) => void;
  lines?: readonly RecordVariation[];
  lineIndex: number;
  onSelectLine: (lineIndex: number) => void;
  trendTimeMs: number;
  onOpenTime: () => void;
  mode: ReviewAnalysisMode;
  onModeChange: (mode: ReviewAnalysisMode) => void;
  analysisEngine: AnalysisEngine;
  onAnalysisEngineChange: (engine: AnalysisEngine) => void;
  showHints: boolean;
  onShowHintsChange: (enabled: boolean) => void;
  onOpen: () => void;
  showPages?: boolean;
  children: (close: (afterDismiss?: () => void) => void) => ReactNode;
}

const pages = [['record','棋谱'], ['trend','局势图'], ['analysis','自我分析']] as const;
const modes = [['normal','普通','1 秒'], ['deep','深入','5 秒'], ['precise','精确','1 分钟']] as const;

function Options<T extends string>({label, options, value, onPick}: {
  label: string; options: readonly (readonly [T,string,string?])[]; value: T; onPick: (value: T) => void;
}) {
  const colors = useAppearance();
  return <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segment, {backgroundColor:colors.secondarySurface}]}>
    {options.map(([key, name, detail]) => <Pressable key={key} accessibilityRole="radio"
      accessibilityLabel={detail ? name + ' ' + detail : name} accessibilityState={{checked:key === value}} aria-checked={key === value}
      onPress={() => onPick(key)} style={({pressed}) => [
        styles.choice, key === value && {backgroundColor:colors.surface}, pressed && styles.pressed]}>
      <Text style={[styles.choiceText, {color:key === value ? colors.accent : colors.text}]}>{name}</Text>
      {!!detail && <Text style={[styles.detail, {color:colors.secondaryText}]}>{detail}</Text>}
    </Pressable>)}
  </View>;
}

export function ReviewPagePicker({page,onSelectPage}: Pick<Props,'page'|'onSelectPage'>) {
  return <Options label="复盘页面" options={pages} value={page} onPick={onSelectPage}/>;
}

function MenuRow({label, detail, value, selected, onPress}: {
  label: string; detail?: string; value?: string; selected?: boolean; onPress: () => void;
}) {
  const colors = useAppearance();
  return <Pressable accessibilityRole="button" accessibilityState={{selected}} aria-pressed={selected} onPress={onPress}
    style={({pressed}) => [styles.row, {borderColor:colors.separator}, pressed && {backgroundColor:colors.tint}]}>
    <View style={styles.rowLabel}>
      <Text style={[styles.label, {color:selected ? colors.accent : colors.text}]}>{label}</Text>
      {!!detail && <Text style={[styles.detail, {color:colors.secondaryText}]}>{detail}</Text>}
    </View>
    {!!value && <Text style={[styles.detail, {color:colors.secondaryText}]}>{value}</Text>}
    {selected === undefined ? <AppIcon name="chevron" size={16} color={colors.secondaryText}/> :
      selected && <Text accessible={false} aria-hidden style={[styles.label, {color:colors.accent}]}>✓</Text>}
  </Pressable>;
}

function branchName(branch: RecordVariation | undefined, index: number) {
  return (branch?.study ? '推演 ' : '变着 ') + (index + 1);
}

type DeleteBranch = (change: ReturnType<typeof deleteRecordVariation>) => Promise<boolean>;

// Both entry points preview the same subtree and commit it only after confirmation.
function useBranchDeletion(record: GameRecord, onDelete?: DeleteBranch, onDone?: () => void) {
  const colors = useAppearance();
  const [pending, setPending] = useState<{name: string; branch: string; change: ReturnType<typeof deleteRecordVariation>} | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function request(index: number, name: string) {
    setError('');
    const branch = branchName(record.variations?.[index], index);
    setPending({name, branch, change:deleteRecordVariation(record, index)});
  }
  function cancel() {
    if (!busy) setPending(null);
  }
  async function confirm() {
    if (!pending || busy || !onDelete) return;
    setBusy(true); setError('');
    try {
      if (await onDelete(pending.change)) {
        setPending(null);
        onDone?.();
      }
    } catch (e) { setError(e instanceof Error ? e.message : '删除失败，请重试'); }
    finally { setBusy(false); }
  }
  const descendants = pending ? pending.change.removedCount - 1 : 0;
  const confirmation = pending && <View style={styles.confirmation}>
    <Text accessibilityRole="header" style={[styles.confirmTitle, {color:colors.text}]}>
      {`删除第 ${pending.change.ply + 1} 手的「${pending.name}」？`}
    </Text>
    <Text style={[styles.confirmNote, {color:colors.secondaryText}]}>
      {`将删除${pending.branch}${descendants ? ` 及其 ${descendants} 条子分支` : ''}，无法撤销。`}
    </Text>
    {!!error && <Text accessibilityLiveRegion="polite" style={{color:colors.danger}}>{error}</Text>}
    <View style={[styles.confirmActions, {borderColor:colors.separator}]}>
      {/* Keep confirmation away from the right-hand delete targets, even for a double tap. */}
      <Pressable accessibilityRole="button" disabled={busy || !onDelete} onPress={confirm}
        style={({pressed}) => [styles.confirmButton, (pressed || busy || !onDelete) && styles.pressed]}>
        <Text style={[styles.label, {color:colors.danger}]}>{busy ? '删除中…' : '确认删除'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={busy} onPress={cancel}
        style={({pressed}) => [styles.confirmButton, styles.confirmCancel, {borderColor:colors.separator}, pressed && styles.pressed]}>
        <Text style={[styles.label, {color:colors.accent}]}>取消</Text>
      </Pressable>
    </View>
  </View>;
  return {request, cancel, confirmation};
}

export function DeleteReviewBranch({index, record, onDelete, onDone}: {
  index: number; record: GameRecord; onDelete: DeleteBranch; onDone: () => void;
}) {
  const colors = useAppearance();
  const {request, confirmation} = useBranchDeletion(record, onDelete, onDone);
  const line = record.variations?.[index];
  return confirmation ?? <Pressable accessibilityRole="button" style={styles.headerAction}
    onPress={() => request(index, line?.firstMoveName || branchName(line,index))}>
    <Text style={[styles.label, {color:colors.danger}]}>删除当前分支</Text>
  </Pressable>;
}

export function VariationPicker({fork, record, onPick, onDelete, onClose}: {
  fork: VariationFork; record: GameRecord; onPick: (index: number, ply: number) => void;
  onDelete?: DeleteBranch; onClose: () => void;
}) {
  const colors = useAppearance();
  const {request, cancel, confirmation} = useBranchDeletion(record, onDelete);
  return <Sheet visible onClose={confirmation ? cancel : onClose} style={styles.picker}>
    {confirmation ? <ScrollView style={styles.scroll}>{confirmation}</ScrollView> : <>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.title, {color:colors.text}]}>选择变着</Text>
        <Pressable accessibilityRole="button" onPress={onClose} style={styles.headerAction}>
          <Text style={[styles.label, {color:colors.accent}]}>取消</Text>
        </Pressable>
      </View>
      <FlatList data={fork.choices} keyExtractor={item => String(item.lineIndex)} style={styles.scroll} contentContainerStyle={{paddingBottom:8}}
        renderItem={({item, index}) => {
          const line = record.variations?.[item.lineIndex];
          const branch = item.lineIndex === -1 ? '主线' : branchName(line, item.lineIndex);
          // A parent reply in a nested fork can itself be a variation that began earlier.
          const deletable = onDelete && line?.start === fork.ply - 1;
          return <View style={[styles.forkRow, {borderColor:colors.separator}, item.selected && {backgroundColor:colors.tint}]}>
            <Pressable accessibilityRole="button" accessibilityLabel={`${index+1}，${item.name}，${branch}`}
              accessibilityState={{selected:item.selected, disabled:!item.move}} aria-selected={item.selected} disabled={!item.move}
              onPress={() => onPick(item.lineIndex, item.ply)} style={({pressed}) => [styles.forkChoice,
                !deletable && styles.originalChoice, pressed && {backgroundColor:colors.tint}, !item.move && styles.pressed]}>
              <Text style={[styles.number, {color:colors.accent}]}>{index+1}</Text>
              <Text style={[styles.rowLabel, styles.label, {color:colors.text}]}>{item.name}</Text>
              <Text style={[styles.detail, {color:colors.secondaryText}]}>{branch}</Text>
              <Text accessible={false} aria-hidden style={[styles.check, {color:colors.accent}]}>{item.selected ? '✓' : ''}</Text>
            </Pressable>
            {deletable && <Pressable accessibilityRole="button" accessibilityLabel={`删除分支，${item.name}，${branch}`}
              onPress={() => request(item.lineIndex, item.name)} style={({pressed}) => [styles.deleteAction, pressed && styles.pressed]}>
              <Text style={[styles.deleteLabel, {color:colors.danger}]}>删除</Text>
            </Pressable>}
          </View>;
        }}/>
    </>}
  </Sheet>;
}

function RecordActions({children, onClose}: Pick<Props,'children'> & {onClose: (afterDismiss?: () => void) => void}) {
  return <>{children(onClose)}</>;
}

export function ReviewMenu({page, onSelectPage, lines, lineIndex, onSelectLine, mode, onModeChange,
  analysisEngine, onAnalysisEngineChange, trendTimeMs, onOpenTime, showHints, onShowHintsChange, onOpen, showPages=true, children}: Props) {
  const colors = useAppearance();
  const insets = useSafeAreaInsets();
  const [section, setSection] = useState<'main' | 'lines' | 'actions' | null>(null);
  const afterDismiss = useRef<(() => void) | undefined>(undefined);
  const finishDismiss = useCallback(() => {
    const next = afterDismiss.current;
    afterDismiss.current = undefined;
    next?.();
  }, []);
  // iOS and React Native Web report dismissal after the presentation/focus
  // trap is gone. Android removes the native dialog when visible turns false.
  useEffect(() => {
    if (!section && Platform.OS === 'android') finishDismiss();
  }, [section, finishDismiss]);
  function close(after?: () => void) {
    afterDismiss.current = typeof after === 'function' ? after : undefined;
    setSection(null);
  }
  const back = () => setSection(current => current === 'actions' || current === 'lines' ? 'main' : null);
  const title = section === 'lines' ? '选择线路' : section === 'actions' ? '棋谱操作' : '打谱设置';
  const activeLine = lines?.[lineIndex];

  function selectLine(index: number) {
    close();
    onSelectLine(index);
  }

  return <>
    <ReplayButton label="设置" expanded={!!section} onPress={() => {onOpen(); setSection('main');}}/>
    <Modal supportedOrientations={modalOrientations} visible={section !== null} transparent animationType="none" onRequestClose={back} onDismiss={finishDismiss}
      {...(Platform.OS === 'android' ? {statusBarTranslucent:true, navigationBarTranslucent:true} : {})}>
      <View style={[styles.overlay, {backgroundColor:colors.backdrop, paddingTop:insets.top + 8,
        paddingRight:insets.right + 8, paddingBottom:insets.bottom + 8, paddingLeft:insets.left + 8}]}>
        <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={() => close()}/>
        <View accessibilityViewIsModal accessibilityLabel={title} onAccessibilityEscape={back}
          style={[styles.sheet, {backgroundColor:colors.surface, borderColor:colors.separator}]}>
          <View style={styles.header}>
            {section !== 'main' && <Pressable accessibilityRole="button" accessibilityLabel="返回打谱设置" onPress={back}
              style={({pressed}) => [styles.headerAction, pressed && styles.pressed]}>
              <AppIcon name="back" size={19} color={colors.accent}/>
            </Pressable>}
            <Text accessibilityRole="header" style={[styles.title, {color:colors.text}]}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭设置" onPress={() => close()}
              style={({pressed}) => [styles.headerAction, pressed && styles.pressed]}>
              <Text style={[styles.label, {color:colors.accent}]}>关闭</Text>
            </Pressable>
          </View>
          {section === 'lines' ?
            <FlatList data={lines} keyExtractor={(_, index) => String(index)} style={styles.scroll}
              keyboardShouldPersistTaps="handled" ListHeaderComponent={<MenuRow label="主线" selected={lineIndex === -1}
                onPress={() => selectLine(-1)}/>}
              renderItem={({item, index}) => <MenuRow
                label={[branchName(item, index), item.firstMoveName].filter(Boolean).join(' · ')}
                detail={(item.parent < 0 ? '主线' : branchName(lines?.[item.parent], item.parent)) + '第 ' + (item.start + 1) + ' 手起'}
                selected={index === lineIndex} onPress={() => selectLine(index)}/>}/> :
            <ScrollView key={section} style={styles.scroll} keyboardShouldPersistTaps="handled"
              contentContainerStyle={section === 'actions' ? styles.actions : styles.main}>
              {section === 'actions' ? <RecordActions onClose={close}>{children}</RecordActions> : <>
                {showPages && <ReviewPagePicker page={page} onSelectPage={key => {close(); onSelectPage(key);}}/>}
                {!!lines?.length && <MenuRow label="选择线路" value={activeLine ? branchName(activeLine, lineIndex) : '主线'}
                  onPress={() => setSection('lines')}/>}
                <Text style={[styles.caption, {color:colors.secondaryText}]}>分析引擎 · 局势图 / 自我分析 / 候选着法 / 评分，独立于对弈 AI</Text>
                <Options label="分析引擎" value={analysisEngine} onPick={onAnalysisEngineChange}
                  options={availableAnalysisEngines().map(choice =>
                    [choice, choice === 'auto' ? '自动' : analysisEngineLabels[choice]] as const)}/>
                {page === 'trend' && <MenuRow label="每步用时" value={trendTimeMs/1000+' 秒'} onPress={() => close(onOpenTime)}/>}
                {page === 'analysis' && <>
                  <Text style={[styles.caption, {color:colors.secondaryText}]}>分析用时</Text>
                  <Options label="自我分析用时" options={modes} value={mode} onPick={key => {close(); onModeChange(key);}}/>
                  <View style={[styles.row, {borderColor:colors.separator}]}>
                    <Text style={[styles.rowLabel, styles.label, {color:colors.text}]}>提示箭头</Text>
                    <Switch accessibilityLabel="提示箭头" value={showHints} onValueChange={onShowHintsChange}
                      trackColor={{false:colors.separator, true:colors.switchOn}}/>
                  </View>
                </>}
                <MenuRow label="棋谱操作" onPress={() => setSection('actions')}/>
              </>}
            </ScrollView>}
        </View>
      </View>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  picker:{paddingHorizontal:12},
  forkRow:{flexDirection:'row', borderBottomWidth:StyleSheet.hairlineWidth},
  forkChoice:{flex:1, minHeight:48, flexDirection:'row', alignItems:'center', gap:8, paddingHorizontal:8, paddingVertical:6},
  originalChoice:{paddingRight:60},
  check:{width:16, textAlign:'center'},
  deleteAction:{minWidth:52, minHeight:48, alignItems:'center', justifyContent:'center'},
  deleteLabel:{fontSize:15},
  confirmation:{paddingTop:20, gap:8},
  confirmTitle:{fontSize:17, fontWeight:'600', textAlign:'center'},
  confirmNote:{fontSize:14, textAlign:'center'},
  confirmActions:{flexDirection:'row', borderTopWidth:StyleSheet.hairlineWidth, marginTop:8},
  confirmButton:{flex:1, minHeight:48, alignItems:'center', justifyContent:'center'},
  confirmCancel:{borderLeftWidth:StyleSheet.hairlineWidth},
  number:{minWidth:24, fontWeight:'600', fontVariant:['tabular-nums']},
  overlay:{flex:1, alignItems:'flex-end', justifyContent:'flex-end'},
  sheet:{width:'100%', maxWidth:360, maxHeight:'100%', paddingHorizontal:12, paddingBottom:8,
    borderWidth:StyleSheet.hairlineWidth, borderRadius:16, overflow:'hidden'},
  header:{flexDirection:'row', alignItems:'center', minHeight:48},
  headerAction:{minWidth:44, minHeight:44, alignItems:'center', justifyContent:'center'},
  title:{flex:1, paddingHorizontal:6, fontSize:18, fontWeight:'600'},
  scroll:{flexGrow:0, flexShrink:1},
  main:{gap:4}, actions:{gap:8, paddingBottom:4},
  segment:{flexDirection:'row', padding:3, borderRadius:11},
  choice:{flex:1, alignItems:'center', justifyContent:'center', paddingVertical:4, minHeight:44, borderRadius:8},
  choiceText:{fontSize:15, fontWeight:'600', textAlign:'center'},
  caption:{fontSize:13, paddingTop:6, paddingHorizontal:6},
  row:{minHeight:48, flexDirection:'row', alignItems:'center', gap:8, paddingHorizontal:8,
    paddingVertical:6, borderBottomWidth:StyleSheet.hairlineWidth},
  rowLabel:{flex:1}, label:{fontSize:16}, detail:{fontSize:13}, pressed:{opacity:0.65},
});
