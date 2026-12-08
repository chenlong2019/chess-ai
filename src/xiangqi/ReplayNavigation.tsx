import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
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
  onStepForward?: () => void;
  onPreviousVariation?: () => void;
  onNextVariation?: () => void;
}

export function ReplayNavigation({ cursor, length, onSelect, onStepForward, onPreviousVariation, onNextVariation }: Props) {
  const colors = useAppearance();
  const actions: [string, (() => void) | undefined][] = [
    ['开局', cursor > 0 ? () => onSelect(0) : undefined],
    ['上变', onPreviousVariation],
    ['上一步', cursor > 0 ? () => onSelect(cursor - 1) : undefined],
    ['下一步', onStepForward ?? (cursor < length ? () => onSelect(cursor + 1) : undefined)],
    ['下变', onNextVariation],
    ['终局', cursor < length ? () => onSelect(length) : undefined],
  ];

  return <>{actions.map(([label, action]) =>
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: !action }} disabled={!action} onPress={action}
      style={({ pressed }) => [styles.button, pressed && { backgroundColor: colors.tint }]}>
      <Text style={[styles.label, { color: action ? colors.accent : colors.secondaryText }, !action && styles.disabled]}>
        {label}
      </Text>
    </Pressable>,
  )}</>;
}

const styles = StyleSheet.create({
  button: { flex: 1, minWidth: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  label: { fontSize: 15, fontWeight: '500', textAlign: 'center' },
  disabled: { opacity: 0.58 },
});
