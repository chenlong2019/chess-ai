import { useRef, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Board } from './render/BoardSurface';
import { BoardPhotoImport } from './BoardPhotoImport';
import { boardHeightPerWidth, createBoardMetrics, fitBoardWidth } from './layout';
import { BoardWorkspace } from './render/BoardWorkspace';
import { useWindowLayout } from './windowLayout';
import { DEFAULT_LIGHT_PIECE_STYLE, getPieceImage } from './render/PieceLayer';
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
  const [takingPhoto,setTakingPhoto]=useState(false);
  const [photoDraft,setPhotoDraft]=useState(false);
  const [uncertain,setUncertain]=useState<GridPoint[]>([]);
  const nextId=useRef(0);
  const palette=useAppearance();
  const layout=useWindowLayout();
  const {width,height,split,roomy}=layout;
  const clearTools=()=>{setBrush(null);select(null);setError('');};
  function press(point:GridPoint) {
    const at=flipped?rotate(point):point;
    const target=pieces.find(p=>p.at.col===at.col && p.at.row===at.row);
    setError('');
    if ((!brush && !selected) || (selected && selected===target)) {
      select(target===selected?null:target??null);return;
    }
    if (!photoDraft && target?.kind==='king') {setError('将帅所在的位置不能被覆盖');return;}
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
    if(!photoDraft && facingKings(next)) {setError('将帅之间需要隔子');return;}
    setPieces(next);
    if(photoDraft) setUncertain(points=>points.filter(p=>!(p.col===at.col && p.row===at.row) &&
      !(p.col===selected?.at.col && p.row===selected.at.row)));
    select(null);
    if(brush && next.filter(p=>p.kind===brush.kind && p.color===brush.color).length >= (brush.kind==='pawn'?5:brush.kind==='king'?1:2)) setBrush(null);
  }
  function tray(color:PieceColor) {
    const sideName=color==='red'?'红':'黑';
    const kinds:readonly PieceKind[]=photoDraft && !pieces.some(p=>p.color===color && p.kind==='king') ? ['king',...trayKinds] : trayKinds;
    return <View style={[styles.tray,{backgroundColor:palette.surface}]}>{kinds.map(kind=>{
      const count=Math.max(0,(kind==='pawn'?5:kind==='king'?1:2)-pieces.filter(p=>p.kind===kind && p.color===color).length);
      const active=brush?.color===color && brush.kind===kind;
      return <Pressable key={kind} disabled={!count} accessibilityRole="button"
        accessibilityLabel={sideName+PIECE_LABEL[color][kind]+' 剩余'+count} accessibilityState={{disabled:!count,selected:active}}
        style={({pressed})=>[styles.slot,split && styles.railSlot,active && {backgroundColor:palette.tint,borderColor:palette.accent},pressed && styles.pressed]}
        onPress={()=>{clearTools();if(!active)setBrush({kind,color});}}>
        <Image source={getPieceImage(color,kind,palette.darkBoard,DEFAULT_LIGHT_PIECE_STYLE,active)} fadeDuration={0}
          style={[styles.stone,roomy && styles.largeStone,!count && styles.empty]} />
        <Text style={[styles.count,{backgroundColor:active?palette.accent:palette.secondarySurface,color:active?palette.onAccent:palette.secondaryText}]}>{count}</Text>
      </Pressable>;
    })}</View>;
  }
  function reset() {
    clearTools();
    setPhotoDraft(false);setUncertain([]);
    // Offset the kings inside their palaces to keep the empty setup legal.
    setPieces(pieces.length===2?INITIAL_PIECES:INITIAL_PIECES.filter(p=>p.kind==='king').map(p=>
      p.color==='black'?{...p,at:{col:3,row:0}}:p));
  }
  const top:PieceColor=flipped?'red':'black';
  const bottom:PieceColor=flipped?'black':'red';
  const header=<View style={[styles.header,split && styles.railBar,{backgroundColor:palette.surface,borderColor:palette.separator}]}>
    <Control label="取消" onPress={onCancel}/>
    <Text accessibilityRole="header" style={[styles.title,{color:palette.text}]}>摆设棋局</Text>
    <Control label="完成" primary onPress={()=>{try {onSave(pieces,turn);} catch(e){setError((e as Error).message);}}}/>
  </View>;
  const footer=<View style={[styles.bar,split && styles.railBar,{backgroundColor:palette.surface,borderColor:palette.separator}]}>
    <Control label={pieces.length===2?'摆满棋盘':'清空棋盘'} onPress={reset}/>
    <Control label="翻转棋盘" onPress={()=>flip(!flipped)}/>
    <Control label={turn==='red'?'红方先行':'黑方先行'} hint="切换先行方" onPress={()=>{setTurn(turn==='red'?'black':'red');setError('');}}/>
  </View>;
  const photoActions=<View style={styles.photoActions}>
    <Control label="拍照识谱" onPress={()=>setTakingPhoto(true)}/>
    {photoDraft && <Control label="旋转识别局面" hint="将所有识别棋子旋转一百八十度，校正照片朝向" onPress={()=>{
      clearTools();setPieces(old=>old.map(p=>({...p,at:rotate(p.at)})));setUncertain(old=>old.map(rotate));
    }}/>}
  </View>;
  function renderBoard(boardWidth:number) {
    const metrics=createBoardMetrics(boardWidth);
    return <View style={{width:boardWidth,alignSelf:'center'}}>
      <Board darkAppearance={palette.darkBoard} maxWidth={boardWidth} state={{pieces:flipped?pieces.map(p=>({...p,at:rotate(p.at)})):pieces,turn,
        selected:selected?(flipped?rotate(selected.at):selected.at):null,legalTargets:[]}} onPressPoint={press} exactHit />
      {uncertain.length>0 && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {uncertain.map(square=>{
          const {x,y}=metrics.point(flipped?rotate(square):square);
          return <View key={square.row+'-'+square.col} style={[styles.photoMarker,{
            left:x+metrics.pieceRadius*.58-4,top:y-metrics.pieceRadius*.65-4,
          }]}/>;
        })}
      </View>}
    </View>;
  }
  const guidance=<>
    <View style={styles.message}><Text accessibilityLiveRegion="polite" style={[styles.hint,{color:error?palette.danger:palette.secondaryText}]}>
      {error || (selected?'点目标位置移子':brush?'点棋盘交叉点摆子':photoDraft?'请核对棋子、朝向和先行方，再点完成。':'点备选棋子摆子，点盘上棋子移子')}</Text>
      {selected && (photoDraft || selected.kind!=='king') && <Control label="移除" danger onPress={()=>{const rest=pieces.filter(p=>p!==selected);if(!photoDraft && facingKings(rest)){setError('将帅之间需要隔子');return;}setPieces(rest);
        setUncertain(old=>old.filter(p=>p.row!==selected.at.row || p.col!==selected.at.col));clearTools();}}/>}
    </View>
    {photoDraft && uncertain.length>0 && <Text style={[styles.hint,{color:palette.secondaryText}]}>
      请核对橙点标记的格位（红方在下，左起 A–I）：{uncertain.map(p=>'ABCDEFGHI'[p.col]+(9-p.row)).join('、')}
    </Text>}
  </>;
  // Keep the two trays next to their side of the board in a narrow window.
  // The trays and controls scroll together on short screens or with larger text.
  const portraitWidth=fitBoardWidth(width-(roomy?48:32),Math.max(250*boardHeightPerWidth,height-(roomy?400:364)));
  return <View style={[styles.page,{backgroundColor:palette.bg}]}>
    {split ? <BoardWorkspace layout={layout} header={header} footer={footer} panel={()=><ScrollView
      style={styles.panel} contentContainerStyle={styles.tools}>
      {photoActions}
      {[top,bottom].map(color=><View key={color}>
        <Text style={[styles.trayTitle,{color:palette.text}]}>{color==='red'?'红方':'黑方'}</Text>
        {tray(color)}
      </View>)}
      {guidance}
    </ScrollView>}>{renderBoard}</BoardWorkspace> : <>
      {header}
      <ScrollView contentContainerStyle={styles.content}>
        <View style={{width:Math.min(width-24,Math.max(portraitWidth,288))}}>
          {photoActions}
          {tray(top)}
          {renderBoard(portraitWidth)}
          {tray(bottom)}
          {guidance}
        </View>
      </ScrollView>
      {footer}
    </>}
    {takingPhoto && <BoardPhotoImport onClose={()=>setTakingPhoto(false)} onApply={(draft,points)=>{
      setPieces(draft);setPhotoDraft(true);setUncertain(points);flip(false);clearTools();setTakingPhoto(false);
    }}/>}
  </View>;
}
const styles=StyleSheet.create({
  page:{flex:1},header:{flexDirection:'row',minHeight:58,alignItems:'center',justifyContent:'space-between',paddingHorizontal:12,borderBottomWidth:StyleSheet.hairlineWidth},
  title:{fontSize:17,fontWeight:'600'},content:{flexGrow:1,alignItems:'center',justifyContent:'center',paddingVertical:8},
  panel:{flex:1,minHeight:0},tools:{paddingVertical:12,gap:12},
  railBar:{borderRadius:16,borderTopWidth:0,borderBottomWidth:0,flexWrap:'wrap'},
  trayTitle:{fontSize:17,fontWeight:'600',paddingLeft:8},railSlot:{width:'33.33%',paddingVertical:6},
  largeStone:{width:58,height:58},
  photoActions:{flexDirection:'row',justifyContent:'center',flexWrap:'wrap'},
  photoMarker:{position:'absolute',width:9,height:9,borderRadius:5,borderWidth:1,borderColor:'#4d2d07',backgroundColor:'#ffb238'},
  tray:{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between',padding:4,marginVertical:8,borderRadius:14},
  slot:{minHeight:46,minWidth:44,alignItems:'center',justifyContent:'center',borderRadius:10,borderWidth:1,borderColor:'transparent'},
  stone:{width:44,height:44},empty:{opacity:.32},count:{position:'absolute',right:0,top:0,fontSize:11,fontWeight:'600',minWidth:16,textAlign:'center',borderRadius:8,overflow:'hidden'},
  message:{minHeight:48,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:8},hint:{fontSize:14,flexShrink:1,textAlign:'center'},
  bar:{flexDirection:'row',justifyContent:'space-evenly',paddingVertical:6,borderTopWidth:StyleSheet.hairlineWidth},
  control:{minWidth:52,minHeight:44,paddingHorizontal:10,alignItems:'center',justifyContent:'center',borderRadius:12},controlText:{fontSize:16,fontWeight:'600'},pressed:{opacity:.65},
});
