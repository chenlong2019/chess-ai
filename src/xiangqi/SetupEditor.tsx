import { useRef, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Board } from './render/Board';
import { pieceImages } from './render/PieceLayer';
import { facingKings, placementError } from './setup';
import { INITIAL_PIECES } from './initialPosition';
import { PIECE_LABEL } from './constants';
import type { GridPoint, Piece, PieceColor, PieceKind } from './types';

const trayKinds = ['pawn','cannon','horse','rook','elephant','advisor'] as const;
const rotate = ({col,row}:GridPoint) => ({col:8-col,row:9-row});
function Control({label,onPress,primary=false}:{label:string;onPress:()=>void;primary?:boolean}) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={[styles.control,primary && styles.primary]}>
    <Text style={primary ? styles.light : styles.ink}>{label}</Text>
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
    return <View style={styles.tray}>{trayKinds.map(kind=>{
      const count=(kind==='pawn'?5:2)-pieces.filter(p=>p.kind===kind && p.color===color).length;
      const active=brush?.color===color && brush.kind===kind;
      return <Pressable key={kind} disabled={!count} accessibilityRole="button"
        accessibilityLabel={sideName+PIECE_LABEL[color][kind]+' 剩余'+count} accessibilityState={{disabled:!count,selected:active}}
        style={[styles.slot,active && styles.active]} onPress={()=>{clearTools();if(!active)setBrush({kind,color});}}>
        <Image source={pieceImages[color][kind]} style={[styles.stone,!count && styles.empty]} />
        <Text style={styles.count}>{count}</Text>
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
  return <View style={styles.page}>
    <View style={styles.header}><Control label="返回" onPress={onCancel}/><Text accessibilityRole="header" style={styles.title}>摆设棋局</Text><View style={styles.spacer}/></View>
    <ScrollView contentContainerStyle={styles.content}>
      <View style={{width:boardWidth}}>
        {tray(top)}
        <Board maxWidth={boardWidth} state={{pieces:flipped?pieces.map(p=>({...p,at:rotate(p.at)})):pieces,turn,
          selected:selected?(flipped?rotate(selected.at):selected.at):null,legalTargets:[]}} onPressPoint={press} exactHit />
        {tray(flipped?'black':'red')}
        <View style={styles.message}><Text accessibilityLiveRegion="polite" style={error?styles.error:styles.hint}>
          {error || (selected?'点目标位置移子':brush?'点棋盘交叉点摆子':'点备选棋子摆子，点盘上棋子移子')}</Text>
          {selected && selected.kind!=='king' && <Control label="移除" onPress={()=>{const rest=pieces.filter(p=>p!==selected);if(facingKings(rest)){setError('将帅之间需要隔子');return;}setPieces(rest);clearTools();}}/>}
        </View>
      </View>
    </ScrollView>
    <View style={styles.bar}><Control label={pieces.length===2?'摆满棋盘':'清空棋盘'} onPress={reset}/>
      <Control label="翻转" onPress={()=>flip(!flipped)}/>
      <Control label={turn==='red'?'红先':'黑先'} onPress={()=>{setTurn(turn==='red'?'black':'red');setError('');}}/>
      <Control label="完成" primary onPress={()=>{try {onSave(pieces,turn);} catch(e){setError((e as Error).message);}}}/>
    </View>
  </View>;
}
const styles=StyleSheet.create({
  page:{flex:1,backgroundColor:'#f5f3eb'},header:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:12,borderBottomWidth:1,borderColor:'#d9d4c7'},
  title:{fontSize:20,fontWeight:'600',color:'#33352f'},spacer:{width:52},content:{flexGrow:1,alignItems:'center',justifyContent:'center',paddingVertical:8},
  tray:{flexDirection:'row',justifyContent:'space-between',paddingVertical:5},slot:{height:46,minWidth:44,alignItems:'center',justifyContent:'center',borderRadius:8},
  stone:{width:44,height:44},empty:{opacity:.32},active:{backgroundColor:'#d6dfce'},count:{position:'absolute',right:0,top:0,fontSize:11,minWidth:16,textAlign:'center',color:'white',backgroundColor:'#864429',borderRadius:8},
  message:{minHeight:44,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:8},hint:{color:'#55574e'},error:{color:'#9c3021',flexShrink:1},
  bar:{flexDirection:'row',justifyContent:'space-evenly',paddingVertical:6,borderTopWidth:1,borderColor:'#d9d4c7',backgroundColor:'#faf9f4'},
  control:{minWidth:52,minHeight:44,paddingHorizontal:10,alignItems:'center',justifyContent:'center',borderRadius:8},primary:{backgroundColor:'#394d40'},light:{color:'white',fontWeight:'600'},ink:{color:'#34392f',fontSize:16},
});
