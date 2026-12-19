import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import { changeAccountPassword, saveAccountProfile } from '../account';
import type { AccountProfile } from '../account.types';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import { pickAvatar } from '../avatarImage';
import { Sheet } from './Sheet';

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function Notice({ message }: { message: string }) {
  const colors = useAppearance();
  return <View accessibilityRole="alert" accessibilityLiveRegion="assertive"
    style={[styles.notice, { backgroundColor: colors.dark ? '#3A1D22' : '#FFF1F0', borderColor: colors.dark ? '#7A2E38' : '#FFC9C4' }]}>
    <AppIcon name="alert" size={19} color={colors.danger}/>
    <Text style={[styles.noticeText, { color: colors.danger }]}>{message}</Text>
  </View>;
}

function SheetHeader({ title, busy, onClose }: { title: string; busy: boolean; onClose: () => void }) {
  const colors = useAppearance();
  return <View style={[styles.header, { borderBottomColor: colors.separator }]}>
    <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>{title}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="关闭" disabled={busy} onPress={onClose}
      style={({ pressed }) => [styles.headerButton, (pressed || busy) && styles.disabled]}>
      <Text style={[styles.headerCloseText, { color: colors.secondaryText }]}>×</Text>
    </Pressable>
  </View>;
}

function SheetFooter({ busy, label, busyLabel, onCancel, onSave }: {
  busy: boolean; label: string; busyLabel: string; onCancel: () => void; onSave: () => void;
}) {
  const colors = useAppearance();
  return <View style={[styles.footer, { borderTopColor: colors.separator }]}>
    <Pressable accessibilityRole="button" disabled={busy} onPress={onCancel}
      style={({ pressed }) => [styles.cancelButton, { backgroundColor: colors.secondarySurface }, (pressed || busy) && styles.disabled]}>
      <Text style={[styles.cancelText, { color: colors.text }]}>取消</Text>
    </Pressable>
    <Pressable accessibilityRole="button" testID="account-editor-save" disabled={busy} accessibilityState={{ disabled: busy, busy }}
      onPress={onSave}
      style={({ pressed }) => [styles.saveButton, { backgroundColor: colors.accent }, (pressed || busy) && styles.disabled]}>
      {busy && <ActivityIndicator size="small" color={colors.onAccent}/>}
      <Text style={[styles.saveText, { color: colors.onAccent }]}>{busy ? busyLabel : label}</Text>
    </Pressable>
  </View>;
}

export function ProfileEditorSheet({ account, onClose, onSaved }: {
  account: AccountProfile;
  onClose: () => void;
  onSaved: (account: AccountProfile) => void;
}) {
  const colors = useAppearance();
  const [nickname, setNickname] = useState(account.nickname);
  const [avatar, setAvatar] = useState<string | null>(account.avatar);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function dismiss() {
    if (!busy && !avatarBusy) onClose();
  }

  async function chooseAvatar() {
    if (busy || avatarBusy) return;
    setAvatarBusy(true);
    setError('');
    try {
      const chosen = await pickAvatar();
      if (chosen) setAvatar(chosen);
    } catch (reason) {
      setError(errorMessage(reason, '头像选择失败，请换一张图片'));
    } finally {
      setAvatarBusy(false);
    }
  }

  async function save() {
    if (busy || avatarBusy) return;
    const value = nickname.trim();
    if (!value) return setError('请输入昵称');
    if (value.length > 24) return setError('昵称长度不能超过 24 个字符');
    if (/[\u0000-\u001f\u007f]/.test(value)) return setError('昵称格式无效');
    setBusy(true);
    setError('');
    try {
      const updated = await saveAccountProfile({ nickname: value, avatar });
      onSaved(updated);
    } catch (reason) {
      setError(errorMessage(reason, '保存失败，请稍后重试'));
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || avatarBusy;
  return <Sheet visible onClose={dismiss}>
    <View testID="profile-editor">
      <SheetHeader title="修改个人信息" busy={disabled} onClose={onClose}/>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={styles.avatarSection}>
          <View accessibilityLabel={avatar ? '当前头像' : '默认头像'} accessibilityRole="image"
            style={[styles.avatarPreview, { backgroundColor: colors.tint }]}>
            {avatar ? <Image source={{ uri: avatar }} style={styles.avatarImage}/>
              : <AppIcon name="person" size={38} color={colors.accent}/>}
          </View>
          <View style={styles.avatarActions}>
            <Pressable accessibilityRole="button" testID="profile-avatar" disabled={disabled} onPress={() => void chooseAvatar()}
              accessibilityState={{ disabled, busy: avatarBusy }}
              style={({ pressed }) => [styles.avatarButton, { borderColor: colors.separator, backgroundColor: colors.secondarySurface },
                (pressed || disabled) && styles.disabled]}>
              {avatarBusy ? <ActivityIndicator size="small" color={colors.accent}/> : <AppIcon name="edit" size={16} color={colors.accent}/>}
              <Text style={[styles.avatarButtonText, { color: colors.accent }]}>{avatarBusy ? '处理中…' : avatar ? '更换头像' : '选择头像'}</Text>
            </Pressable>
            {!!avatar && <Pressable accessibilityRole="button" testID="profile-avatar-default" disabled={disabled}
              onPress={() => { setAvatar(null); setError(''); }}
              style={({ pressed }) => [styles.defaultAvatarButton, (pressed || disabled) && styles.disabled]}>
              <Text style={[styles.avatarButtonText, { color: colors.secondaryText }]}>使用默认头像</Text>
            </Pressable>}
          </View>
        </View>
        <View style={styles.field}>
          <View style={styles.fieldHeading}>
            <Text style={[styles.label, { color: colors.secondaryText }]}>昵称</Text>
            <Text style={[styles.hint, { color: colors.secondaryText }]}>{nickname.trim().length}/24</Text>
          </View>
          <TextInput testID="profile-nickname" accessibilityLabel="昵称" editable={!disabled}
            value={nickname} onChangeText={value => { setNickname(value); if (error) setError(''); }}
            autoCorrect={false} autoComplete="nickname" maxLength={24} returnKeyType="done"
            onSubmitEditing={() => void save()}
            style={[styles.input, { color: colors.text, backgroundColor: colors.secondarySurface, borderColor: colors.separator }]}/>
          <Text style={[styles.hint, { color: colors.secondaryText }]}>昵称会显示在个人页和账号信息中</Text>
        </View>
        <View style={styles.field}>
          <Text style={[styles.label, { color: colors.secondaryText }]}>用户名</Text>
          <View accessibilityLabel={`用户名 ${account.username}`}
            style={[styles.readonlyValue, { backgroundColor: colors.secondarySurface, borderColor: colors.separator }]}>
            <AppIcon name="lock" size={16} color={colors.secondaryText}/>
            <Text style={[styles.readonlyText, { color: colors.secondaryText }]} selectable>{account.username}</Text>
          </View>
          <Text style={[styles.hint, { color: colors.secondaryText }]}>用户名用于登录，暂不支持修改</Text>
        </View>
        {!!error && <Notice message={error}/>}
      </ScrollView>
      <SheetFooter busy={disabled} label="保存修改" busyLabel={avatarBusy ? '处理头像中…' : '保存中…'}
        onCancel={onClose} onSave={() => void save()}/>
    </View>
  </Sheet>;
}

export function PasswordEditorSheet({ onClose, onSaved }: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const colors = useAppearance();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const newRef = useRef<TextInputInstance>(null);
  const confirmRef = useRef<TextInputInstance>(null);

  function dismiss() {
    if (!busy) onClose();
  }

  async function save() {
    if (busy) return;
    if (!currentPassword) return setError('请输入当前密码');
    if (newPassword.length < 12 || newPassword.length > 256)
      return setError('新密码长度需为 12–256 个字符');
    if (newPassword !== confirmPassword) return setError('两次输入的新密码不一致');
    setBusy(true);
    setError('');
    try {
      await changeAccountPassword(currentPassword, newPassword);
      onSaved();
    } catch (reason) {
      setError(errorMessage(reason, '密码修改失败，请稍后重试'));
    } finally {
      setBusy(false);
    }
  }

  return <Sheet visible onClose={dismiss}>
    <View testID="password-editor">
      <SheetHeader title="修改密码" busy={busy} onClose={onClose}/>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={styles.tip}>
          <View style={[styles.tipIcon, { backgroundColor: colors.tint }]}>
            <AppIcon name="lock" size={20} color={colors.accent}/>
          </View>
          <Text style={[styles.tipText, { color: colors.secondaryText }]}>修改成功后当前设备保持登录，其他设备上的会话将自动退出。</Text>
        </View>
        <View style={styles.field}>
          <Text style={[styles.label, { color: colors.secondaryText }]}>当前密码</Text>
          <TextInput testID="password-current" accessibilityLabel="当前密码" editable={!busy} secureTextEntry
            value={currentPassword} onChangeText={value => { setCurrentPassword(value); if (error) setError(''); }}
            autoCapitalize="none" autoCorrect={false} autoComplete="current-password" textContentType="password"
            maxLength={256} returnKeyType="next" onSubmitEditing={() => newRef.current?.focus()}
            style={[styles.input, { color: colors.text, backgroundColor: colors.secondarySurface, borderColor: colors.separator }]}/>
        </View>
        <View style={styles.field}>
          <View style={styles.fieldHeading}>
            <Text style={[styles.label, { color: colors.secondaryText }]}>新密码</Text>
            <Text style={[styles.hint, { color: colors.secondaryText }]}>12–256 个字符</Text>
          </View>
          <TextInput ref={newRef} testID="password-new" accessibilityLabel="新密码" editable={!busy} secureTextEntry
            value={newPassword} onChangeText={value => { setNewPassword(value); if (error) setError(''); }}
            autoCapitalize="none" autoCorrect={false} autoComplete="new-password" textContentType="newPassword"
            maxLength={256} returnKeyType="next" onSubmitEditing={() => confirmRef.current?.focus()}
            style={[styles.input, { color: colors.text, backgroundColor: colors.secondarySurface, borderColor: colors.separator }]}/>
        </View>
        <View style={styles.field}>
          <Text style={[styles.label, { color: colors.secondaryText }]}>确认新密码</Text>
          <TextInput ref={confirmRef} testID="password-confirm" accessibilityLabel="确认新密码" editable={!busy} secureTextEntry
            value={confirmPassword} onChangeText={value => { setConfirmPassword(value); if (error) setError(''); }}
            autoCapitalize="none" autoCorrect={false} autoComplete="new-password" textContentType="newPassword"
            maxLength={256} returnKeyType="done" onSubmitEditing={() => void save()}
            style={[styles.input, { color: colors.text, backgroundColor: colors.secondarySurface, borderColor: colors.separator }]}/>
        </View>
        {!!error && <Notice message={error}/>}
      </ScrollView>
      <SheetFooter busy={busy} label="确认修改" busyLabel="修改中…" onCancel={onClose} onSave={() => void save()}/>
    </View>
  </Sheet>;
}

const styles = StyleSheet.create({
  header: { minHeight: 56, paddingLeft: 18, paddingRight: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth },
  heading: { fontSize: 18, fontWeight: '700' },
  headerButton: { minWidth: 56, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  headerCloseText: { fontSize: 28, lineHeight: 30, fontWeight: '300' },
  scroll: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  content: { paddingHorizontal: 20, paddingVertical: 18, gap: 16 },
  avatarSection: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  avatarPreview: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImage: { width: '100%', height: '100%' },
  avatarActions: { flex: 1, minWidth: 0, alignItems: 'flex-start', gap: 6 },
  avatarButton: { minHeight: 44, paddingHorizontal: 14, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  avatarButtonText: { fontSize: 14, fontWeight: '600' },
  defaultAvatarButton: { minHeight: 40, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  field: { gap: 6 },
  fieldHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  label: { fontSize: 13, fontWeight: '600' },
  hint: { fontSize: 12, lineHeight: 17 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 0, fontSize: 16 },
  readonlyValue: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 8 },
  readonlyText: { flex: 1, fontSize: 16 },
  tip: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  tipIcon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  tipText: { flex: 1, fontSize: 13, lineHeight: 19, paddingTop: 1 },
  notice: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  footer: { flexDirection: 'row', gap: 12, padding: 16, borderTopWidth: StyleSheet.hairlineWidth },
  cancelButton: { flex: 1, minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  cancelText: { fontSize: 16, fontWeight: '600' },
  saveButton: { flex: 1.4, minHeight: 48, borderRadius: 12, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  saveText: { fontSize: 16, fontWeight: '700' },
  disabled: { opacity: 0.44 },
});
