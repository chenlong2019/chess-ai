import { router } from 'expo-router';
import { useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type TextProps } from 'react-native';
import { AppIcon } from '../AppIcon';
import { useAppearance } from '../appearance';
import { moveToString } from '../engine/chess-ai';
import { Board } from '../render/BoardSurface';
import { decodeSetup, encode } from '../setup';
import { legalTargetsFor, resolveBoardPress } from '../studyInput';
import type { GridPoint, PieceColor } from '../types';
import { moveCode, type Problem } from './library';
import { loadNotebook } from './storage';
import type { Answer } from './training';

export function back() {
  if (router.canGoBack()) router.back();
  else router.replace('/endgames');
}

export function originText({study, proof, aliases}: Problem) {
  const source = proof?.source;
  const numbers = [study.number,...aliases ?? []].join('、');
  return `第 ${numbers} 局` + (source ? ` · ${source.line < 0 ? '主线' : '变着'}第 ${source.ply} 手后` : '');
}

export function goalText(p: Problem) {
  const side = p.study.turn === 'red' ? '红先' : '黑先';
  return side + (p.objective === 'win' ? '求胜' : p.objective === 'draw' ? '守和' : '研习');
}

export function notation(setup: string, code: string) {
  const [fx,fy,tx,ty] = Array.from(code, Number);
  return moveToString({fx,fy,tx,ty,piece:parseInt(setup[10*fy+fx], 16)}) as string;
}

export function resultText(answer: Answer) {
  if (answer.verdict === 'skipped') return '已跳过';
  if (answer.verdict === 'kept') return answer.expected === 1 ? '保住胜势' : '守住和棋';
  if (answer.verdict === 'dropped') return answer.actual === 0 ? '胜转和' : answer.expected === 0 ? '和转负' : '胜转负';
  if (answer.actual !== undefined) return answer.actual === 0 ? '走后可和' : answer.actual === 1 ? '走后可胜' : '走后必败';
  return '胜和未验证';
}

export function matchText(answer: Answer) {
  return {main:'与原谱主线一致', variation:'原谱变着', other:'原谱未收录此着', skipped:'未作答'}[answer.reference];
}

type IconName = ComponentProps<typeof AppIcon>['name'];
export function Label({tone='text', style, ...props}: TextProps & {tone?:'text'|'secondaryText'|'accent'|'danger'|'onAccent'}) {
  const colors = useAppearance();
  return <Text {...props} style={[styles.label, {color:colors[tone]}, style]}/>;
}

export function Action({label, onPress, primary, disabled, flex, icon, selected, plain}: {
  label:string; onPress:()=>void; primary?:boolean; disabled?:boolean; flex?:boolean;
  icon?:IconName; selected?:boolean; plain?:boolean;
}) {
  const colors = useAppearance();
  const active = primary || selected;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected,disabled}}
    onPress={onPress} disabled={disabled} style={({pressed})=>[styles.action, flex && styles.flex,
      {backgroundColor:active ? colors.accent : plain ? 'transparent' : colors.tint, opacity:disabled ? 0.38 : pressed ? 0.68 : 1}]}>
    {icon && <AppIcon name={icon} size={18} color={active?colors.onAccent:colors.accent}/>}
    <Label style={styles.buttonText} tone={active?'onAccent':'accent'}>{label}</Label>
  </Pressable>;
}

export function Header({title, detail, onBack=back, right}: {title:string; detail?:string; onBack?:()=>void; right?:ReactNode}) {
  const colors = useAppearance();
  return <View style={styles.header}>
    <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={onBack}
      style={({pressed})=>[styles.back, pressed && {opacity:0.6}]}><AppIcon name="back" color={colors.accent}/></Pressable>
    <View style={styles.flex}>
      <Label accessibilityRole="header" style={styles.heading} numberOfLines={2}>{title}</Label>
      {!!detail && <Label tone="secondaryText" style={styles.detail} numberOfLines={2}>{detail}</Label>}
    </View>
    {right}
  </View>;
}

export function Loading({error}: {error?:string}) {
  return <View style={styles.center}>{error ? <><Label tone="danger" accessibilityRole="alert">{error}</Label>
    <Action label="重新读取" onPress={()=>void loadNotebook()}/><Action label="返回" onPress={back}/></> :
    <ActivityIndicator accessibilityLabel="正在读取残局库"/>}</View>;
}

/** The input board receives only the position and rule restrictions, never an answer. */
export function ExerciseBoard({setup, turn, width, onMove, onError, lastMove, bans}: {
  setup:string; turn:PieceColor; width:number; onMove:(code:string,elapsedMs:number)=>void; onError:(message:string)=>void;
  bans?:ReadonlyMap<number,string>;
  lastMove?:{from:GridPoint;to:GridPoint};
}) {
  const colors = useAppearance();
  const [selected,setSelected] = useState<GridPoint|null>(null);
  const started = useRef<number | undefined>(undefined);
  const pieces = useMemo(()=>decodeSetup(setup), [setup]);
  const legalTargets = useMemo(()=>selected ? legalTargetsFor(encode(pieces).reverse(),selected,bans ?? new Map()) : [], [pieces, selected, bans]);
  return <View testID="endgame-board"><Board maxWidth={width} darkAppearance={colors.darkBoard} flipped={turn==='black'}
    onBoardLayout={()=>{started.current ??= performance.now();}}
    state={{turn,pieces,selected,legalTargets,lastMove}} onPressPoint={point=>{
      started.current ??= performance.now();
      const action = resolveBoardPress(pieces, turn, selected, legalTargets, point);
      setSelected(action.selected);
      onError(action.invalid ? '此处不能落子，请重新选择' : '');
      if (action.move) onMove(moveCode(action.move),performance.now()-started.current);
    }}/></View>;
}

export const styles = StyleSheet.create({
  screen:{width:'100%',flex:1,minHeight:0,alignSelf:'center',maxWidth:760},
  flex:{flex:1,minWidth:0,minHeight:0},
  center:{flex:1,padding:20,gap:12,alignItems:'center',justifyContent:'center'},
  header:{flexDirection:'row',alignItems:'center',paddingVertical:8,paddingRight:12,gap:4,minHeight:64},
  back:{width:48,height:48,alignItems:'center',justifyContent:'center'},
  heading:{fontSize:21,lineHeight:28,fontWeight:'700'},
  title:{fontSize:18,lineHeight:25,fontWeight:'600'},
  label:{fontSize:16,lineHeight:23},
  detail:{fontSize:14,lineHeight:20},
  row:{flexDirection:'row',alignItems:'center',gap:8},
  wrap:{flexDirection:'row',flexWrap:'wrap',gap:8},
  body:{paddingHorizontal:16,paddingBottom:24,gap:16},
  panel:{paddingVertical:12,paddingHorizontal:14,gap:10},
  card:{padding:16,borderRadius:18,gap:12},
  action:{minHeight:46,paddingVertical:9,paddingHorizontal:12,borderRadius:12,flexDirection:'row',gap:6,
    alignItems:'center',justifyContent:'center'},
  buttonText:{fontSize:15,lineHeight:21,fontWeight:'600',textAlign:'center',flexShrink:1},
  footer:{flexDirection:'row',gap:8,padding:10,borderTopWidth:StyleSheet.hairlineWidth},
});
