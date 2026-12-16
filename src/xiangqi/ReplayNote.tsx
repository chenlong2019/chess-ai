import { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from './AppIcon';
import { useAppearance } from './appearance';

const lineHeight = 22;
const padding = 6;
const boardGap = 8;

export function notePreviewHeight(screenHeight:number, fontScale:number) {
  const lines = screenHeight < 520 || fontScale > 1.3 ? 1 : 2;
  return Math.max(44, Math.ceil(lines * lineHeight * fontScale) + 2 * padding) + boardGap;
}

interface Props {
  text: string;
  height: number;
  fontScale: number;
  expanded: boolean;
  onToggle: () => void;
}

export function ReplayNote({text, height, fontScale, expanded, onToggle}:Props) {
  const colors = useAppearance();
  const [textHeight, setTextHeight] = useState(0);
  const lines = Math.min(4, Math.max(1, Math.floor((height - boardGap - 2 * padding) / (lineHeight * fontScale))));
  const limit = Math.ceil(lines * lineHeight * fontScale);
  const expandable = expanded || textHeight > limit + 1;
  const previewHeight = Math.max(44, limit + 2 * padding);
  const top = Math.max(0, height - boardGap - previewHeight);
  // Native 'hidden' caps the measured Text at maxHeight. 'scroll' lets Yoga measure
  // the extra line while a plain View still clips it without handling scroll gestures.
  const content = <View style={!expanded && {maxHeight:limit,overflow:Platform.OS === 'web' ? 'hidden' : 'scroll'}}>
    <Text style={[styles.text,{color:colors.text}]} numberOfLines={expanded ? undefined : lines + 1}
      onLayout={event=>setTextHeight(event.nativeEvent.layout.height)}>{text}</Text>
  </View>;
  const body = expandable ? <Pressable accessibilityRole="button"
    accessibilityLabel={expanded ? '收起注解' : '展开注解'} accessibilityValue={{text}}
    accessibilityState={{expanded}} aria-expanded={expanded} onPress={onToggle} style={styles.body}>
    {content}
  </Pressable> : <View style={styles.body}>{content}</View>;
  return <View pointerEvents="box-none" style={[StyleSheet.absoluteFill,styles.layer]}>
    {expanded && <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={onToggle}/>}
    <View pointerEvents="box-none" style={expanded ? [styles.expanded,{marginTop:top}] : [styles.preview,{height:height - boardGap}]}>
      <View style={[styles.note,{backgroundColor:colors.surface}]}>
        {expanded ? <ScrollView style={styles.scroll}>{body}</ScrollView> : body}
        {expandable && <View pointerEvents="none" style={[styles.arrow,{transform:[{rotate:expanded ? '-90deg' : '90deg'}]}]}>
          <AppIcon name="chevron" size={17} color={colors.accent}/>
        </View>}
      </View>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  layer: {zIndex:10,elevation:9},
  preview: {justifyContent:'flex-end'},
  expanded: {maxHeight:'70%'},
  note: {marginHorizontal:8,borderRadius:12,overflow:'hidden',flexShrink:1},
  body: {paddingLeft:12,paddingRight:34,paddingVertical:padding,minHeight:44,justifyContent:'center'},
  text: {fontSize:16,lineHeight,includeFontPadding:false,flexShrink:0},
  arrow: {position:'absolute',right:9,top:14},
  scroll: {flexGrow:0,flexShrink:1,marginBottom:padding},
});
