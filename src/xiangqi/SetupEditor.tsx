import { useRef, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Board } from './render/BoardSurface';
import { getPieceImage } from './render/PieceLayer';
import { facingKings, placementError } from './setup';
import { INITIAL_PIECES } from './initialPosition';
import { PIECE_LABEL } from './constants';
import { useAppearance } from './appearance';
import type { GridPoint, Piece, PieceColor, PieceKind } from './types';

const trayKinds = ['pawn','cannon','horse','rook','elephant','advisor'] as const;
const rotate = ({col,row}:GridPoint) => ({col:8-col,row:9-row});
function Control({label,onPress,primary=false,danger=false,hint}:{label:string;onPress:()=>void;primary?:boolean;danger?:boolean;hint?:string}) {
  const palette=useAppearance();
  return <Pressable accessibilityRole="button" accessibilityHint={hint} onPress={onPress}
    style={({pressed})=>[styles.control, primary && {backgroundColor:palette.accent}, pressed && styles.pressed]}>
    <Text style={[styles.controlText,{color:primary?palette.onAccent:danger?palette.danger:palette.accent}]}>{label}</Text>
  </Pressable>;
}

export function SetupEditor({initial,side,onSave,onCancel}:{initial:Piece[];side:PieceColor;
  onSave:(pieces:Piece[],turn:PieceColor)=>void;onCancel:()=>void}) {
  const [pieces,setPieces]=useState(initial);
  const [turn,setTurn]=useState(side);
  const [brush,setBrush]=useState<{kind:PieceKind;color:PieceColor}|null>(null);
  const [selected,select]=useState<Piece|null>(null);
  const [flipped,flip]=useState(false);
  const [error,setError]=useState('');
  const nextId=useRef(0);
  const palette=useAppearance();
  const {width,height}=useWindowDimensions();
  const boardWidth=Math.min(560,width-32,Math.max(250,(height-300)*0.90));
  const clearTools=()=>{setBrush(null);select(null);setError('');};
  function press(point:GridPoint) {
    const at=flipped?rotate(point):point;
    const target=pieces.find(p=>p.at.col===at.col && p.at.row===at.row);
    setError('');
    if ((!brush && !selected) || (selected && selected===target)) {
      select(target===selected?null:target??null);return;
    }
    if (target?.kind==='king') {setError('将帅所在的位置不能被覆盖');return;}
    const moving=selected??brush;
    if (!moving) return;
    const rest=pieces.filter(p=>p!==target && p!==selected);
    const invalid=placementError(moving.kind,at,moving.color,rest);
    if (invalid) {setError(invalid);return;}
    let id=selected?.id;
    if (!id) {
      do {id='placed-'+nextId.current++;} while(pieces.some(p=>p.id===id));
    }
    const next=[...rest,{...moving,at,id}];
    if(facingKings(next)) {setError('将帅之间需要隔子');return;}
    setPieces(next);
    select(null);
    if(brush && next.filter(p=>p.kind===brush.kind && p.color===brush.color).length >= (brush.kind==='pawn'?5:2)) setBrush(null);
  }
  function tray(color:PieceColor) {
    const sideName=color==='red'?'红':'黑';
    return <View style={[styles.tray,{backgroundColor:palette.surface}]}>{trayKinds.map(kind=>{
      const count=(kind==='pawn'?5:2)-pieces.filter(p=>p.kind===kind && p.color===color).length;
      const active=brush?.color===color && brush.kind===kind;
      return <Pressable key={kind} disabled={!count} accessibilityRole="button"
        accessibilityLabel={sideName+PIECE_LABEL[color][kind]+' 剩余'+count} accessibilityState={{disabled:!count,selected:active}}
        style={({pressed})=>[styles.slot,active && {backgroundColor:palette.tint,borderColor:palette.accent},pressed && styles.pressed]}
        onPress={()=>{clearTools();if(!active)setBrush({kind,color});}}>
        <Image source={getPieceImage(color,kind,palette.darkBoard)} style={[styles.stone,!count && styles.empty]} />
        <Text style={[styles.count,{backgroundColor:active?palette.accent:palette.secondarySurface,color:active?palette.onAccent:palette.secondaryText}]}>{count}</Text>
      </Pressable>;
    })}</View>;
  }
  function reset() {
    clearTools();
    // Offset the kings inside their palaces to keep the empty setup legal.
    setPieces(pieces.length===2?INITIAL_PIECES:INITIAL_PIECES.filter(p=>p.kind==='king').map(p=>
      p.color==='black'?{...p,at:{col:3,row:0}}:p));
  }
  const top=flipped?'red':'black';
  return <View style={[styles.page,{backgroundColor:palette.bg}]}>
    <View style={[styles.header,{backgroundColor:palette.surface,borderColor:palette.separator}]}>
      <Control label="取消" onPress={onCancel}/>
      <Text accessibilityRole="header" style={[styles.title,{color:palette.text}]}>摆设棋局</Text>
      <Control label="完成" primary onPress={()=>{try {onSave(pieces,turn);} catch(e){setError((e as Error).message);}}}/>
    </View>
    <ScrollView contentContainerStyle={styles.content}>
      <View style={{width:Math.min(width-24,Math.max(boardWidth,288))}}>
        {tray(top)}
        <Board darkAppearance={palette.darkBoard} maxWidth={boardWidth} state={{pieces:flipped?pieces.map(p=>({...p,at:rotate(p.at)})):pieces,turn,
          selected:selected?(flipped?rotate(selected.at):selected.at):null,legalTargets:[]}} onPressPoint={press} exactHit />
        {tray(flipped?'black':'red')}
        <View style={styles.message}><Text accessibilityLiveRegion="polite" style={[styles.hint,{color:error?palette.danger:palette.secondaryText}]}>
          {error || (selected?'点目标位置移子':brush?'点棋盘交叉点摆子':'点备选棋子摆子，点盘上棋子移子')}</Text>
          {selected && selected.kind!=='king' && <Control label="移除" danger onPress={()=>{const rest=pieces.filter(p=>p!==selected);if(facingKings(rest)){setError('将帅之间需要隔子');return;}setPieces(rest);clearTools();}}/>}
        </View>
      </View>
    </ScrollView>
    <View style={[styles.bar,{backgroundColor:palette.surface,borderColor:palette.separator}]}>
      <Control label={pieces.length===2?'摆满棋盘':'清空棋盘'} onPress={reset}/>
      <Control label="翻转棋盘" onPress={()=>flip(!flipped)}/>
      <Control label={turn==='red'?'红方先行':'黑方先行'} hint="切换先行方" onPress={()=>{setTurn(turn==='red'?'black':'red');setError('');}}/>
    </View>
  </View>;
}
const styles=StyleSheet.create({
  page:{flex:1},header:{flexDirection:'row',minHeight:58,alignItems:'center',justifyContent:'space-between',paddingHorizontal:12,borderBottomWidth:StyleSheet.hairlineWidth},
  title:{fontSize:17,fontWeight:'600'},content:{flexGrow:1,alignItems:'center',justifyContent:'center',paddingVertical:8},
  tray:{flexDirection:'row',justifyContent:'space-between',padding:4,marginVertical:8,borderRadius:14},
  slot:{minHeight:46,minWidth:44,alignItems:'center',justifyContent:'center',borderRadius:10,borderWidth:1,borderColor:'transparent'},
  stone:{width:44,height:44},empty:{opacity:.32},count:{position:'absolute',right:0,top:0,fontSize:11,fontWeight:'600',minWidth:16,textAlign:'center',borderRadius:8,overflow:'hidden'},
  message:{minHeight:48,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:8},hint:{fontSize:14,flexShrink:1,textAlign:'center'},
  bar:{flexDirection:'row',justifyContent:'space-evenly',paddingVertical:6,borderTopWidth:StyleSheet.hairlineWidth},
  control:{minWidth:52,minHeight:44,paddingHorizontal:10,alignItems:'center',justifyContent:'center',borderRadius:12},controlText:{fontSize:16,fontWeight:'600'},pressed:{opacity:.65},
});
