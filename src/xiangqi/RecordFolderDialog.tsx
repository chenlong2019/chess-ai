import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppearance } from './appearance';
import { isCblFile, maxCblBytes, readSingleRecordFile, type RecordFileInput } from './recordFileInput';
import { parseRecordText, type GameRecord } from './recordFormat';
import { createFolder, saveRecord } from './recordLibrary';
import type { RecordFolder } from './recordLibrary.types';
import { resultLabel } from './selfplayLibrary';
import { restoreGameRecord, type Settings } from './useGame';

export interface LibraryImportResult {
  folderId: string | null;
  message: string;
  recordId?: string;
}

interface Props {
  file: RecordFileInput | {name:string; data:GameRecord} | null;
  folders: RecordFolder[];
  currentFolderId: string | null;
  settings: Settings;
  onClose: () => void;
  onDone: (result: LibraryImportResult) => void;
}

export function RecordFolderDialog({file, folders, currentFolderId, settings, onClose, onDone}: Props) {
  const colors = useAppearance();
  const insets = useSafeAreaInsets();
  const [target, setTarget] = useState(currentFolderId);
  const [creating, setCreating] = useState(!file);
  const [name, setName] = useState(file?.name.replace(/\.[^.]+$/, '') ?? '');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const close = () => { if (!submitting.current) onClose(); };
  const disabled = busy || (creating && !name.trim());

  async function confirm() {
    if (submitting.current || disabled) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const folderId = creating ? (await createFolder(name)).id : target;
      if (!file) {
        onDone({folderId, message: ''});
        return;
      }
      if (!('data' in file) && isCblFile(file)) {
        if (file.size > maxCblBytes) throw new Error('CBL 文件超过 32 MiB，无法导入。');
        const {importCblRecords} = await import('./importCbl');
        const {added, total, sections} = await importCblRecords(await file.bytes(), folderId,
          (done, count) => setProgress(`正在导入 ${done} / ${count} 局`));
        const skipped = total - added;
        onDone({folderId, message: `已导入 ${added} 局` + (skipped ? `，已有 ${skipped} 局` : '') +
          (sections ? `，保留 ${sections} 段章节说明` : '')});
        return;
      }
      const data = 'data' in file ? file.data : parseRecordText(await readSingleRecordFile(file));
      const {restored} = restoreGameRecord(data, settings, data.variations?.length ? 'replay' : 'play');
      const result = restored.recordResult ?? '*';
      const title = restored.pgnHeaders?.Event?.trim() || ('导入棋谱' + (result === '*' ? '' : ' · ' + resultLabel(result)));
      await saveRecord({id: restored.id, saved: Date.now(), title, plies: restored.history.length, folderId,
        result: result === '*' ? '进行中' : result === '1/2-1/2' ? '和棋' : '已结束', body: JSON.stringify(data)});
      onDone({folderId, message: '已导入 1 局', recordId: restored.id});
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试。');
    } finally {
      submitting.current = false;
      setBusy(false);
      setProgress('');
    }
  }

  function destination(key: string, label: string, selected: boolean, press: () => void) {
    return <Pressable key={key} accessibilityRole="radio" aria-checked={selected}
      accessibilityState={{checked: selected, disabled: busy}} disabled={busy} onPress={press}
      style={({pressed}) => [styles.destination, {backgroundColor: selected ? colors.tint : colors.secondarySurface}, pressed && styles.pressed]}>
      <Text style={[styles.destinationName, {color: selected ? colors.accent : colors.text}]}>{label}</Text>
      {selected && <Text accessible={false} style={{color: colors.accent}}>✓</Text>}
    </Pressable>;
  }
  return <Modal visible transparent animationType="fade" onRequestClose={close}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.overlay, {backgroundColor: colors.backdrop}]}>
      <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={close}/>
      <View accessibilityViewIsModal style={[styles.sheet, {backgroundColor: colors.surface}]}>
        <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.content}>
          <Text accessibilityRole="header" style={[styles.title, {color: colors.text}]}>{file ? '导入棋谱' : '新建目录'}</Text>
          {file && <>
            <Text style={[styles.fileName, {color: colors.secondaryText}]}>{file.name}</Text>
            <Text style={[styles.label, {color: colors.text}]}>保存到</Text>
            <View accessibilityRole="radiogroup" style={styles.options}>
              {destination('root', '我的棋谱（根目录）', !creating && !target, () => {setCreating(false); setTarget(null);})}
              {folders.map(f => destination(f.id, f.name, !creating && target === f.id, () => {setCreating(false); setTarget(f.id);}))}
              {destination('new', '新建目录…', creating, () => setCreating(true))}
            </View>
          </>}
          {creating && <View style={styles.options}>
            <Text style={[styles.label, {color: colors.text}]}>目录名称</Text>
            <TextInput accessibilityLabel="目录名称" autoFocus={!file} editable={!busy} value={name}
              onChangeText={setName} placeholder="输入目录名称" placeholderTextColor={colors.secondaryText}
              style={[styles.input, {color: colors.text, backgroundColor: colors.secondarySurface}]}/>
          </View>}
          {!!error && <Text accessibilityLiveRegion="polite" style={{color: colors.danger}}>{error}</Text>}
        </ScrollView>
        <View style={[styles.footer, {borderColor: colors.separator, paddingBottom: Math.max(16, insets.bottom)}]}>
          <Pressable accessibilityRole="button" disabled={busy} accessibilityState={{disabled: busy}} onPress={close}
            style={({pressed}) => [styles.button, {backgroundColor: colors.secondarySurface}, pressed && styles.pressed, busy && styles.disabled]}>
            <Text style={[styles.buttonText, {color: colors.text}]}>取消</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{disabled}} onPress={confirm}
            style={({pressed}) => [styles.button, {backgroundColor: colors.accent}, pressed && styles.pressed, disabled && styles.disabled]}>
            <Text accessibilityLiveRegion="polite" style={[styles.buttonText, {color: colors.onAccent}]}>
              {busy ? progress || (file ? '正在导入…' : '正在创建…') : file ? '导入' : '创建'}
            </Text>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: {flex: 1, justifyContent: 'flex-end', alignItems: 'center'},
  sheet: {width: '100%', maxWidth: 520, maxHeight: '90%', borderTopLeftRadius: 22, borderTopRightRadius: 22, overflow: 'hidden'},
  scroll: {flexGrow: 0, flexShrink: 1}, content: {padding: 20, gap: 12},
  title: {fontSize: 22, fontWeight: '700'}, fileName: {fontSize: 15}, label: {fontSize: 16, fontWeight: '600'},
  options: {gap: 6}, destination: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, borderRadius: 12, paddingHorizontal: 14},
  destinationName: {flex: 1, fontSize: 16}, input: {minHeight: 48, paddingHorizontal: 12, borderRadius: 12, fontSize: 16},
  footer: {flexDirection: 'row', padding: 16, gap: 12, borderTopWidth: StyleSheet.hairlineWidth},
  button: {flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 12},
  buttonText: {fontSize: 16, fontWeight: '600', textAlign: 'center'}, pressed: {opacity: 0.72}, disabled: {opacity: 0.45},
});
