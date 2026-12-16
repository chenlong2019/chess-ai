import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppearance } from './appearance';
import { useWindowLayout } from './windowLayout';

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

interface NavigationProps {
  cursor: number;
  length: number;
  saving: boolean;
  onSelect: (ply: number) => void;
}

export function ReplayButton({label, onPress, expanded, active}: {
  label: string; onPress?: () => void; expanded?: boolean; active?: boolean;
}) {
  const colors = useAppearance();
  const {split, railWidth} = useWindowLayout();
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{disabled: !onPress, expanded}} aria-expanded={expanded} disabled={!onPress} onPress={onPress}
    style={({pressed}) => [styles.button, (pressed || active) && {backgroundColor:colors.tint}]}>
    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.label, split && railWidth < 280 && styles.compact,
      {color:onPress ? colors.accent : colors.secondaryText}, !onPress && styles.disabled]}>{label}</Text>
  </Pressable>;
}

export function ReplayNavigation({cursor, length, playing, saving, onToggle, onSelect, jumpOpen, onToggleJump, onFork}:
  NavigationProps & {playing: boolean; onToggle: () => void; jumpOpen: boolean; onToggleJump: () => void; onFork?: () => void}) {
  return <>
    <ReplayButton label="跳转" expanded={jumpOpen} active={jumpOpen} onPress={onToggleJump}/>
    <ReplayButton label={playing ? '停止播放' : '自动播放'} active={playing}
      onPress={playing || (!saving && length > 0) ? onToggle : undefined}/>
    <ReplayButton label="上一步" onPress={!saving && cursor > 0 ? () => onSelect(cursor - 1) : undefined}/>
    <ReplayButton label="下一步" onPress={saving ? undefined : onFork ?? (cursor < length ? () => onSelect(cursor + 1) : undefined)}/>
  </>;
}

// Render in the panel above the footer so all five controls stay in the native touch area.
export function ReplayJumpMenu({cursor, length, saving, onSelect, mainOnly, onPreviousVariation, onNextVariation, onClose}:
  NavigationProps & {mainOnly: boolean; onPreviousVariation?: () => void; onNextVariation?: () => void; onClose: () => void}) {
  const colors = useAppearance();
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {onClose(); return true;});
    return () => back.remove();
  }, [onClose]));
  return <View style={[StyleSheet.absoluteFill, styles.overlay]} onAccessibilityEscape={onClose}>
    <Pressable accessibilityRole="button" accessibilityLabel="关闭跳转" style={StyleSheet.absoluteFill} onPress={onClose}/>
    <View style={[styles.jumps, {backgroundColor:colors.surface, borderColor:colors.separator}]}>
      <ReplayButton label="开局" onPress={!saving && cursor > 0 ? () => onSelect(0) : undefined}/>
      <ReplayButton label="终局" onPress={!saving && cursor < length ? () => onSelect(length) : undefined}/>
      {!mainOnly && <>
        <ReplayButton label="上变" onPress={saving ? undefined : onPreviousVariation}/>
        <ReplayButton label="下变" onPress={saving ? undefined : onNextVariation}/>
      </>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  button: {flexGrow:1, flexShrink:1, minWidth:44, minHeight:48, alignItems:'center', justifyContent:'center', borderRadius:10},
  label: {fontSize:15, fontWeight:'500', textAlign:'center'},
  compact: {fontSize:13},
  disabled: {opacity:0.58},
  overlay: {justifyContent:'flex-end', paddingBottom:4, paddingHorizontal:4},
  jumps: {flexDirection:'row', paddingHorizontal:4, borderRadius:14, borderWidth:StyleSheet.hairlineWidth},
});
