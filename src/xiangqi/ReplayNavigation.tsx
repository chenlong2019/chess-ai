import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppearance } from './appearance';

export function useReplayPlayback(cursor: number, length: number, setCursor: (ply: number) => void) {
  const [playing, setPlaying] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (playing && cursor >= length) setPlaying(false);

  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setPlaying(false);
  }, []);

  useFocusEffect(useCallback(() => stop, [stop]));

  useEffect(() => {
    if (!playing || cursor >= length) return;
    const next = cursor + 1;
    const pending = setTimeout(() => {
      timer.current = null;
      setCursor(next);
      if (next === length) setPlaying(false);
    }, 1000);
    timer.current = pending;
    return () => clearTimeout(pending);
  }, [cursor, length, playing, setCursor]);

  function toggle() {
    if (playing) {
      stop();
    } else if (length > 0) {
      if (cursor >= length) setCursor(0);
      setPlaying(true);
    }
  }

  function select(ply: number) {
    stop();
    setCursor(ply);
  }

  return { playing, toggle, stop, select };
}

interface Props {
  cursor: number;
  length: number;
  onSelect: (ply: number) => void;
  onPreviousVariation?: () => void;
  onNextVariation?: () => void;
}

export function ReplayNavigation({ cursor, length, onSelect, onPreviousVariation, onNextVariation }: Props) {
  const colors = useAppearance();
  const back = cursor > 0, forward = cursor < length;
  function button(label: string, action?: () => void) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: !action }} disabled={!action} onPress={action}
      style={({ pressed }) => [styles.button, pressed && { backgroundColor: colors.tint }]}>
      <Text style={[styles.label, { color: action ? colors.accent : colors.secondaryText }, !action && styles.disabled]}>
        {label}
      </Text>
    </Pressable>;
  }

  // Keep each direction together when a narrow side panel needs two rows.
  return <View style={styles.actions}>
    <View style={styles.group}>
      {button('开局', back ? () => onSelect(0) : undefined)}
      {button('上变', onPreviousVariation)}
      {button('上一步', back ? () => onSelect(cursor - 1) : undefined)}
    </View>
    <View style={styles.group}>
      {button('下一步', forward ? () => onSelect(cursor + 1) : undefined)}
      {button('下变', onNextVariation)}
      {button('终局', forward ? () => onSelect(length) : undefined)}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  actions: { flex: 1, flexDirection: 'row', flexWrap: 'wrap' },
  group: { flexGrow: 1, flexShrink: 1, minWidth: 3 * 44, flexDirection: 'row' },
  button: { flexGrow: 1, flexShrink: 1, minWidth: 44, minHeight: 48,
    alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  label: { fontSize: 15, fontWeight: '500', textAlign: 'center' },
  disabled: { opacity: 0.58 },
});
