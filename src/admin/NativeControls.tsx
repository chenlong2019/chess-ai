import { useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';

type Glyph = ComponentProps<typeof AppIcon>['name'];
export function Action({
  label,
  press,
  icon,
  tone = 'plain',
  disabled = false,
  busy = false,
  id,
}: {
  label: string;
  press: () => void;
  icon?: Glyph;
  tone?: 'plain' | 'tint' | 'primary' | 'danger' | 'stop';
  disabled?: boolean;
  busy?: boolean;
  id?: string;
}) {
  const c = useAppearance();
  const ink =
    tone === 'primary' ? c.onAccent : tone === 'stop' ? '#fff' : tone === 'danger' ? c.danger : c.accent;
  const bg =
    tone === 'primary'
      ? c.accent
      : tone === 'stop'
        ? '#BA2734'
        : tone === 'danger'
          ? c.dark
            ? '#3A1D22'
            : '#FFF1F0'
          : tone === 'tint'
            ? c.tint
            : 'transparent';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={id}
      disabled={busy || disabled}
      accessibilityState={{ disabled: busy || disabled, busy }}
      onPress={press}
      style={({ pressed }) => [
        s.action,
        { backgroundColor: bg },
        (tone === 'primary' || tone === 'stop') && s.big,
        pressed && s.pressed,
        disabled && s.disabled,
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={ink} />
      ) : icon ? (
        <AppIcon name={icon} color={ink} size={17} />
      ) : null}
      <Text style={[s.actionLabel, { color: ink }, (tone === 'primary' || tone === 'stop') && s.bigText]}>
        {label}
      </Text>
    </Pressable>
  );
}
export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  const c = useAppearance();
  const ink = error ? c.danger : c.accent;
  return children ? (
    <View
      accessibilityRole={error ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      style={[s.notice, { backgroundColor: error ? (c.dark ? '#3A1D22' : '#FFF1F0') : c.tint }]}
    >
      <AppIcon name={error ? 'alert' : 'info'} size={17} color={ink} />
      <Text style={[s.flex, s.copy, { color: ink }]}>{children}</Text>
    </View>
  ) : null;
}
export function Field({
  label,
  secret = true,
  ...props
}: ComponentProps<typeof TextInput> & { label: string; secret?: boolean }) {
  const c = useAppearance();
  return (
    <View style={{ gap: 7 }}>
      <Text style={[s.label, { color: c.text }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        secureTextEntry={secret}
        maxLength={256}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        placeholderTextColor={c.secondaryText}
        selectionColor={c.accent}
        style={[s.input, { backgroundColor: c.bg, borderColor: c.separator, color: c.text }]}
        {...props}
      />
    </View>
  );
}
export function FormLayout({ children }: { children: ReactNode }) {
  const c = useAppearance();
  return (
    <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={s.center}
      >
        <View style={[s.form, { backgroundColor: c.surface, borderColor: c.separator }]}>{children}</View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
function observeAppState(update: () => void) {
  const listener = AppState.addEventListener('change', update);
  return () => listener.remove();
}
const isObscured = () => AppState.currentState === 'inactive' || AppState.currentState === 'background';

// Keep drafts mounted during transient iOS interruptions. A Modal has its own native view tree.
export function PrivateContent({ children }: { children: ReactNode }) {
  const hidden = useSyncExternalStore(observeAppState, isObscured);
  return (
    <View
      style={[s.flex, hidden && { opacity: 0 }]}
      pointerEvents={hidden ? 'none' : 'auto'}
      aria-hidden={hidden}
    >
      {children}
    </View>
  );
}
export function Dialog({ children, dismiss }: { children: ReactNode; dismiss: () => void }) {
  const c = useAppearance();
  return (
    <Modal
      transparent
      animationType="fade"
      onRequestClose={dismiss}
      supportedOrientations={['portrait', 'landscape']}
    >
      <View style={[s.flex, { backgroundColor: c.backdrop, paddingVertical: 36 }]} accessibilityViewIsModal>
        <PrivateContent>
          <FormLayout>{children}</FormLayout>
        </PrivateContent>
      </View>
    </Modal>
  );
}
export function Heading({
  children,
  icon,
  danger = false,
}: {
  children: ReactNode;
  icon: Glyph;
  danger?: boolean;
}) {
  const c = useAppearance();
  return (
    <View style={s.inline}>
      <View style={[s.avatar, { backgroundColor: danger ? (c.dark ? '#3A1D22' : '#FFF1F0') : c.tint }]}>
        <AppIcon name={icon} size={23} color={danger ? c.danger : c.accent} />
      </View>
      <Text accessibilityRole="header" style={[s.heading, s.flex, { color: c.text }]}>
        {children}
      </Text>
    </View>
  );
}
export const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  wrap: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  action: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    flexShrink: 1,
  },
  actionLabel: { fontSize: 14, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  big: { minHeight: 49 },
  bigText: { fontSize: 16 },
  pressed: { opacity: 0.63 },
  disabled: { opacity: 0.42 },
  notice: { padding: 12, borderRadius: 12, gap: 8, flexDirection: 'row', alignItems: 'center' },
  heading: { fontSize: 22, fontWeight: '700', lineHeight: 29 },
  title: { fontSize: 17, fontWeight: '600', lineHeight: 23 },
  copy: { fontSize: 14, lineHeight: 21 },
  meta: { fontSize: 13, lineHeight: 19 },
  label: { fontSize: 14, fontWeight: '600' },
  input: {
    minHeight: 48,
    fontSize: 16,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  center: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 16 },
  form: {
    padding: 20,
    gap: 16,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    width: '100%',
    maxWidth: 440,
  },
  avatar: { height: 42, width: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  group: { padding: 13, gap: 5, borderRadius: 12 },
});
