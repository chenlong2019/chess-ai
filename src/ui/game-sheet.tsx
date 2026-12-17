import { BottomSheet, Button, FieldGroup, Host, Picker, RNHostView, Row, Spacer, Switch, Text as FieldText } from '@expo/ui';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usesCpp } from '../xiangqi/analysisClient';
import { analysisEngineLabels, availableAnalysisEngines, type AnalysisEngine } from '../xiangqi/analysisEngine';
import type { PieceColor } from '../xiangqi/types';
import type { Settings, useGame } from '../xiangqi/useGame';
import { effectiveMoveTimeMs, moveTimePresets, sampleSummary } from '../xiangqi/moveTime';
import { ActionRow, chrome, ui } from './game-chrome';

export type SheetMode = 'menu' | 'new' | 'settings';
type Samples = ReturnType<typeof useGame>['samples'];

function Choice<T extends string | number>({ label, value, options, change }: {
  label: string; value: T; options: [T, string][]; change: (value: T) => void;
}) {
  return <Row alignment="center" spacing={8}>
    <FieldText textStyle={{ color: ui.ink, fontSize: 16 }}>{label}</FieldText><Spacer flexible />
    <Picker accessibilityLabel={label} selectedValue={value} onValueChange={change}>
      {options.map(([item, name]) => <Picker.Item key={item} value={item} label={name} />)}
    </Picker>
  </Row>;
}

const players: [Settings['red'], string][] = [['human', '玩家'], ['ai', 'AI 电脑']];
const sides: [PieceColor, string][] = [['red', '红方'], ['black', '黑方']];
const threads: [Settings['cppThreads'], string][] = [['auto', '自动'], [1, '1 线程'], [2, '2 线程']];
const analysisEngines: [AnalysisEngine, string][] = availableAnalysisEngines().map(choice =>
  [choice, choice === 'auto' ? '自动' : analysisEngineLabels[choice]]);

interface Props {
  mode: SheetMode; visible: boolean; draft: Settings; setDraft: (draft: Settings) => void;
  side: PieceColor; setSide: (side: PieceColor) => void; samples: Samples;
  onNew: () => void; onEdit: () => void; onClose: () => void; onConfirm: () => void;
}

export function GameSheet({ mode, visible, draft, setDraft, side, setSide, samples, onNew, onEdit, onClose, onConfirm }: Props) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [showData, setShowData] = useState(false);
  const menu = mode === 'menu';
  const moveTime = effectiveMoveTimeMs(draft);
  const budgets: number[] = [...moveTimePresets];
  if (!budgets.includes(moveTime)) budgets.push(moveTime);
  const timeOptions: [number, string][] = budgets.sort((a, b) => a - b)
    .map(ms => [ms, ms / 1000 + ' 秒']);
  const formHeight = Math.min(700, (height - insets.top - insets.bottom) * 0.86);
  const title = menu ? '对局菜单' : mode === 'new' ? '开始新局' : '对局设置';

  return <BottomSheet isPresented={visible} onDismiss={onClose} containerColor={ui.page} contentPadding={0}>
    <RNHostView matchContents={{ vertical: true }}>
      <View style={[styles.sheet, !menu && { height: formHeight }]}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.headerButton}>
            <Text style={styles.cancel}>{menu ? '关闭' : '取消'}</Text>
          </Pressable>
          {!menu && <Pressable accessibilityRole="button" onPress={onConfirm}
            style={({ pressed }) => [styles.headerButton, styles.confirm, pressed && { opacity: 0.75 }]}>
            <Text style={styles.confirmLabel}>确定</Text>
          </Pressable>}
        </View>
        {menu ? <View style={styles.menuContent}><View style={chrome.card}>
          <ActionRow icon="play" label="开始新局" onPress={onNew} /><View style={chrome.divider} />
          <ActionRow icon="settings" label="摆设棋局" onPress={onEdit} />
        </View></View> : <Host style={styles.fields}>
          <FieldGroup>
            <FieldGroup.Section title="对阵">
              <Choice label="红方" value={draft.red} options={players} change={red => setDraft({ ...draft, red })} />
              <Choice label="黑方" value={draft.black} options={players} change={black => setDraft({ ...draft, black })} />
              <Choice label={mode === 'new' ? '先手方' : '行棋方'} value={side} options={sides} change={setSide} />
            </FieldGroup.Section>
            <FieldGroup.Section title="棋盘辅助">
              <Switch label="预测箭头" value={draft.predictionArrow} onValueChange={predictionArrow => setDraft({ ...draft, predictionArrow })} />
              <Switch label="候选着法面板" value={draft.candidatePanel} onValueChange={candidatePanel => setDraft({ ...draft, candidatePanel })} />
              <Switch label="显示评分" value={draft.showScore} onValueChange={showScore => setDraft({ ...draft, showScore })} />
              <Switch label="走法提示" value={draft.hints} onValueChange={hints => setDraft({ ...draft, hints })} />
            </FieldGroup.Section>
            <FieldGroup.Section title="引擎">
              {usesCpp && <Choice label="搜索线程" value={draft.cppThreads} options={threads} change={cppThreads => setDraft({ ...draft, cppThreads })} />}
              <Choice label="分析引擎" value={draft.analysisEngine} options={analysisEngines}
                change={analysisEngine => setDraft({ ...draft, analysisEngine })} />
              <Choice label="AI 每步搜索时间" value={moveTime} options={timeOptions} change={moveTimeMs =>
                setDraft({ ...draft, moveTimeMs, customMoveTime: !moveTimePresets.some(ms => ms === moveTimeMs) })} />
            </FieldGroup.Section>
            {mode === 'settings' && <FieldGroup.Section title={`AI 性能采样（${samples.length}/30）`}>
              <FieldText>记录最近的非开局库 AI 着法。整步耗时从开始思考计至落子。</FieldText>
              {samples.length > 0 && <FieldText>{sampleSummary(samples)}</FieldText>}
              {samples.length > 0 && <Button variant="text" label={showData ? '收起采样数据' : '查看采样数据'} onPress={() => setShowData(!showData)} />}
              {showData && samples.length > 0 && <RNHostView matchContents={{ vertical: true }}><Text selectable style={chrome.note}>{JSON.stringify(samples)}</Text></RNHostView>}
              {samples.map((s, i) => <FieldText key={i}>{`${s.ply}. ${s.name}　${s.timing?.path ?? '未知路径'}${s.timing?.workers ? ' ×' + s.timing.workers : ''}　${s.timing?.graph ? `残局图 · ${s.timing.graph.positions} 局面 · ${s.timing.graph.cached ? '复用' : '首次求解'}` : `${s.depth} 层`}　预算 ${s.timing?.budget ?? '—'} ms　搜索 ${s.timing?.searchMs ?? '—'} ms　整步 ${s.totalMs} ms${s.source === 'backup' ? '（备用）' : ''}`}</FieldText>)}
            </FieldGroup.Section>}
          </FieldGroup>
        </Host>}
      </View>
    </RNHostView>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  sheet: { width: '100%', maxWidth: 620, alignSelf: 'center', backgroundColor: ui.page },
  header: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6, flexDirection: 'row', alignItems: 'center', gap: 4 },
  title: { flex: 1, fontSize: 23, fontWeight: '700', color: ui.ink },
  headerButton: { minHeight: 44, minWidth: 48, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  cancel: { color: ui.tint, fontSize: 16 }, confirm: { backgroundColor: ui.tint, paddingHorizontal: 17 },
  confirmLabel: { color: 'white', fontWeight: '600', fontSize: 16 },
  menuContent: { paddingHorizontal: 16, paddingBottom: 24, paddingTop: 6 }, fields: { flex: 1 },
});
