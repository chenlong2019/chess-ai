import { useMemo } from 'react';
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { INITIAL_BOARD_STATE } from '../initialPosition';
import { createBoardMetrics, pixelToPoint } from '../layout';
import type { BoardState, GridPoint } from '../types';
import { BoardCanvas } from './BoardCanvas';
import { RiverLabels } from './RiverLabels';
import { PieceLayer } from './PieceLayer';
import { VariationOverlay, type VariationArrow } from './VariationOverlay';
import { hitVariationArrow, layoutVariationArrows } from './variationGeometry';
import { NIGHT_BOARD } from './nightBoard';

interface Props {
  darkAppearance?: boolean;
  flipped?: boolean;
  showTargets?: boolean;
  maxWidth?: number;
  prediction?: {from:GridPoint;to:GridPoint;name:string}|null;
  variationArrows?: readonly VariationArrow[];
  onSelectVariation?: (lineIndex:number)=>void;
  exactHit?: boolean;
  /** 不传则使用初始摆放；后续接入规则时由外部状态驱动 */
  state?: BoardState;
  /** 点击交叉点回调：本阶段只提供输入通道，不含任何规则判断 */
  onPressPoint?: (point: GridPoint) => void;
}

function rotate(p: GridPoint) { return {col:8-p.col,row:9-p.row}; }

function PredictionArrow({from,to,cell,name,color}:{from:{x:number;y:number};to:{x:number;y:number};cell:number;name:string;color:string}) {
  const dx=to.x-from.x, dy=to.y-from.y;
  const length=Math.hypot(dx,dy);
  if (!length) return null;
  const head=cell*0.28, shaft=cell*0.11;
  // Leave the moving piece visible; anchor the tip at the destination.
  const width=length-cell*0.21;
  const centerX=to.x-dx/length*width/2, centerY=to.y-dy/length*width/2;
  return <View pointerEvents="none" accessible accessibilityRole="image" accessibilityLabel={'预测着法：'+name}
    style={{position:'absolute',left:centerX-width/2,top:centerY-head*0.7,
      width,height:head*1.4,flexDirection:'row',alignItems:'center',opacity:0.9,
      transform:[{rotate:`${Math.atan2(dy,dx)}rad`}]}}>
    <View style={{width:width-head,height:shaft,backgroundColor:color,borderRadius:shaft/2}}/>
    <View style={{width:0,height:0,borderLeftWidth:head,borderLeftColor:color,borderTopWidth:head*0.7,
      borderBottomWidth:head*0.7,borderTopColor:'transparent',borderBottomColor:'transparent'}}/>
  </View>;
}

/** 棋盘对外唯一入口：负责尺寸计算与三层组合（Canvas / 文字 / 输入） */
export function Board({ state: original = INITIAL_BOARD_STATE, onPressPoint, prediction, variationArrows, onSelectVariation, darkAppearance=false, flipped=false, showTargets=true, exactHit = false, maxWidth }: Props) {
  const state=useMemo(()=>flipped ? {...original,
    pieces:original.pieces.map(p=>({...p,at:rotate(p.at)})),
    selected:original.selected && rotate(original.selected),
    legalTargets:original.legalTargets.map(rotate),
    lastMove:original.lastMove && {from:rotate(original.lastMove.from),to:rotate(original.lastMove.to)}
  } : original,[original,flipped]);
  const { width: screenWidth } = useWindowDimensions();
  const availableWidth = Math.min(screenWidth, maxWidth ?? Math.min(560, screenWidth - 32));
  const metrics = useMemo(() => createBoardMetrics(availableWidth), [availableWidth]);
  const interactive=!!onPressPoint;
  const variationLayout=useMemo(()=>variationArrows?.length ? layoutVariationArrows(metrics,variationArrows,
    interactive ? original.pieces.filter(p=>p.color===original.turn).map(p=>p.at) : []) : null,
    [metrics,variationArrows,interactive,original.pieces,original.turn]);
  const actionable = useMemo(() => [
    ...state.legalTargets,
    ...state.pieces.filter(piece => piece.color === state.turn).map(piece => piece.at),
  ], [state.legalTargets, state.pieces, state.turn]);

  return (
    <View style={[styles.container, { width: metrics.width, height: metrics.height }]}>
      <BoardCanvas metrics={metrics} state={showTargets ? state : {...state,legalTargets:[]}} darkAppearance={darkAppearance} />
      <RiverLabels metrics={metrics} darkAppearance={darkAppearance} />
      <PieceLayer key={flipped?'black-bottom':'red-bottom'} metrics={metrics} state={state} darkAppearance={darkAppearance} />
      {prediction && <PredictionArrow from={metrics.point(flipped?rotate(prediction.from):prediction.from)} to={metrics.point(flipped?rotate(prediction.to):prediction.to)}
        cell={metrics.cell} name={prediction.name} color={darkAppearance ? NIGHT_BOARD.prediction : '#138348'}/>}
      {onPressPoint || (variationLayout && onSelectVariation) ? (
        <Pressable
          style={styles.inputLayer}
          onPress={(event) => {
            let { locationX, locationY } = event.nativeEvent;
            if (Platform.OS === 'web') {
              const bounds = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
              const input = event.nativeEvent as unknown as MouseEvent & Partial<TouchEvent>;
              const pointer = input.changedTouches?.[0] ?? input;
              if (Number.isFinite(pointer.clientX) && Number.isFinite(pointer.clientY) && bounds.width && bounds.height) {
                locationX = (pointer.clientX - bounds.left) * metrics.width / bounds.width;
                locationY = (pointer.clientY - bounds.top) * metrics.height / bounds.height;
              }
            }
            if(variationLayout && onSelectVariation) {
              const target=hitVariationArrow(metrics,variationLayout,locationX,locationY,flipped);
              if(target!==undefined) {onSelectVariation(target);return;}
            }
            const hit = pixelToPoint(metrics, locationX, locationY, exactHit ? [] : actionable);
            if (hit) onPressPoint?.(flipped?rotate(hit):hit);
          }}
        />
      ) : null}
      {variationLayout && onSelectVariation ? <VariationOverlay metrics={metrics} layout={variationLayout}
        flipped={flipped} darkAppearance={darkAppearance} onSelect={onSelectVariation}/> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignSelf: 'center',
  },
  inputLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
});
