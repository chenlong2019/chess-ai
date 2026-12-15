import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { FlatList, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from './AppIcon';
import { modalOrientations } from './windowLayout';
import { useAppearance } from './appearance';
import type { RecordVariation } from './recordFormat';
import type { ReviewAnalysisMode } from './reviewAnalysis';
import type { ReviewPage } from './useReviewAnalysis';

interface Props {
  page: ReviewPage;
  onSelectPage: (page: ReviewPage) => void;
  lines?: readonly RecordVariation[];
  lineIndex: number;
  onSelectLine: (lineIndex: number) => void;
  mode: ReviewAnalysisMode;
  onModeChange: (mode: ReviewAnalysisMode) => void;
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

function RecordActions({children, onClose}: Pick<Props,'children'> & {onClose: (afterDismiss?: () => void) => void}) {
  return <>{children(onClose)}</>;
}

export function ReviewMenu({page, onSelectPage, lines, lineIndex, onSelectLine, mode, onModeChange,
  showHints, onShowHintsChange, onOpen, showPages=true, children}: Props) {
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
  const title = section === 'lines' ? '选择线路' : section === 'actions' ? '棋谱操作' : '打谱菜单';
  const activeLine = lines?.[lineIndex];

  function selectLine(index: number) {
    close();
    onSelectLine(index);
  }

  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="打谱菜单" accessibilityState={{expanded:!!section}}
      aria-expanded={!!section} onPress={() => {onOpen(); setSection('main');}}
      style={({pressed}) => [styles.trigger, pressed && {backgroundColor:colors.tint}]}>
      <AppIcon name="menu" size={23} color={colors.accent}/>
    </Pressable>
    <Modal supportedOrientations={modalOrientations} visible={section !== null} transparent animationType="none" onRequestClose={back} onDismiss={finishDismiss}
      {...(Platform.OS === 'android' ? {statusBarTranslucent:true, navigationBarTranslucent:true} : {})}>
      <View style={[styles.overlay, {backgroundColor:colors.backdrop, paddingTop:insets.top + 8,
        paddingRight:insets.right + 8, paddingBottom:insets.bottom + 8, paddingLeft:insets.left + 8}]}>
        <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={() => close()}/>
        <View accessibilityViewIsModal accessibilityLabel={title} onAccessibilityEscape={back}
          style={[styles.sheet, {backgroundColor:colors.surface, borderColor:colors.separator}]}>
          <View style={styles.header}>
            {section !== 'main' && <Pressable accessibilityRole="button" accessibilityLabel="返回打谱菜单" onPress={back}
              style={({pressed}) => [styles.headerAction, pressed && styles.pressed]}>
              <AppIcon name="back" size={19} color={colors.accent}/>
            </Pressable>}
            <Text accessibilityRole="header" style={[styles.title, {color:colors.text}]}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭菜单" onPress={() => close()}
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
  trigger:{width:48, minHeight:48, justifyContent:'center', alignItems:'center', borderRadius:10},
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
