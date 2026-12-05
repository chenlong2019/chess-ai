import { useRef, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { chrome, SectionTitle, Tool, Toolbar, ui } from '../ui/game-chrome';
import { Board } from './render/Board';
import { pieceImages } from './render/PieceLayer';
import { facingKings, placementError } from './setup';
import { INITIAL_PIECES } from './initialPosition';
import { PIECE_LABEL } from './constants';
import type { GridPoint, Piece, PieceColor, PieceKind } from './types';

const trayKinds = ['pawn','cannon','horse','rook','elephant','advisor'] as const;
const rotate = ({col,row}:GridPoint) => ({col:8-col,row:9-row});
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
  const nativeHeader = process.env.EXPO_OS === 'ios';
  return <SafeAreaView style={chrome.screen} edges={nativeHeader ? ['left', 'right'] : ['top', 'left', 'right']}>
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
      <View style={{ width: boardWidth, gap: 8 }}>
        {!nativeHeader && <View style={styles.header}>
          <Text accessibilityRole="header" style={chrome.title}>摆设棋局</Text>
          <Pressable accessibilityRole="button" onPress={onCancel} style={styles.link}><Text style={styles.linkText}>返回</Text></Pressable>
        </View>}
        <SectionTitle>{top === 'red' ? '红方备选' : '黑方备选'}</SectionTitle>
        {tray(top)}
        <Board maxWidth={boardWidth} state={{pieces:flipped?pieces.map(p=>({...p,at:rotate(p.at)})):pieces,turn,
          selected:selected?(flipped?rotate(selected.at):selected.at):null,legalTargets:[]}} onPressPoint={press} exactHit />
        <SectionTitle>{top === 'red' ? '黑方备选' : '红方备选'}</SectionTitle>
        {tray(flipped?'black':'red')}
        <View style={styles.message}>
          <Text accessibilityLiveRegion="polite" style={[error ? chrome.error : chrome.note, styles.hint]}>
            {error || (selected?'点目标位置移子':brush?'点棋盘交叉点摆子':'点备选棋子摆子，点盘上棋子移子')}</Text>
          {selected && selected.kind!=='king' && <Pressable accessibilityRole="button" style={styles.link} onPress={()=>{
            const rest=pieces.filter(p=>p!==selected);if(facingKings(rest)){setError('将帅之间需要隔子');return;}setPieces(rest);clearTools();
          }}><Text style={styles.remove}>移除</Text></Pressable>}
        </View>
      </View>
    </ScrollView>
    <Toolbar>
      <Tool icon="clear" label={pieces.length===2?'摆满棋盘':'清空棋盘'} onPress={reset}/>
      <Tool icon="flip" label="翻转" onPress={()=>flip(!flipped)}/>
      <Tool icon="turn" label={turn==='red'?'红先':'黑先'} onPress={()=>{setTurn(turn==='red'?'black':'red');setError('');}}/>
      <Tool icon="done" label="完成" onPress={()=>{try {onSave(pieces,turn);} catch(e){setError((e as Error).message);}}}/>
    </Toolbar>
  </SafeAreaView>;
}
const styles=StyleSheet.create({
  header:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
  content:{flexGrow:1,alignItems:'center',paddingHorizontal:16,paddingTop:10,paddingBottom:15},
  tray:{flexDirection:'row',justifyContent:'space-between',paddingVertical:5,backgroundColor:ui.surface,borderRadius:16,borderCurve:'continuous'},
  slot:{height:46,minWidth:44,alignItems:'center',justifyContent:'center',borderRadius:8},
  stone:{width:44,height:44},empty:{opacity:.32},active:{backgroundColor:'#d6dfce'},count:{position:'absolute',right:0,top:0,fontSize:11,minWidth:16,textAlign:'center',color:'white',backgroundColor:'#864429',borderRadius:8},
  message:{minHeight:44,flexDirection:'row',alignItems:'center',gap:8,paddingHorizontal:3},hint:{flex:1},
  link:{minHeight:44,minWidth:44,alignItems:'center',justifyContent:'center'},linkText:{fontSize:16,color:ui.tint},remove:{fontSize:16,color:ui.warning},
});
