import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { INITIAL_BOARD_STATE } from '../initialPosition';
import { createBoardMetrics, pixelToPoint, type BoardMetrics } from '../layout';
import type { TrendMove } from '../trendMove';
import type { BoardState, GridPoint } from '../types';
import { BoardCanvas } from './BoardCanvas';
import { RiverLabels } from './RiverLabels';
import { PieceLayer } from './PieceLayer';
import { TrendMoveOverlay } from './TrendMoveOverlay';
import { VariationOverlay, type VariationArrow } from './VariationOverlay';
import { hitVariationArrow, layoutVariationArrows } from './variationGeometry';
import { NIGHT_BOARD } from './nightBoard';
import { pressPosition } from './pressPosition';

type Prediction = {from:GridPoint; to:GridPoint; name:string};

interface Props {
  darkAppearance?: boolean;
  flipped?: boolean;
  showTargets?: boolean;
  maxWidth?: number;
  prediction?: Prediction | null;
  predictedReply?: Prediction | null;
  numberPredictions?: boolean;
  trendMove?: TrendMove;
  variationArrows?: readonly VariationArrow[];
  onSelectVariation?: (lineIndex:number)=>void;
  exactHit?: boolean;
  /** 不传则使用初始摆放；后续接入规则时由外部状态驱动 */
  state?: BoardState;
  /** Fired by the mounted board, after any web rendering assets have loaded. */
  onBoardLayout?: () => void;
  /** 点击交叉点回调：本阶段只提供输入通道，不含任何规则判断 */
  onPressPoint?: (point: GridPoint) => void;
}

function rotate(p: GridPoint) { return {col:8-p.col,row:9-p.row}; }

function PredictionArrows({metrics, first, reply, numbered, flipped, darkAppearance}: {
  metrics: BoardMetrics; first: Prediction; reply?: Prediction | null; numbered?: boolean;
  flipped: boolean; darkAppearance: boolean;
}) {
  const {cell, point} = metrics;
  const head = cell * 0.28, shaft = cell * 0.11;
  const size = Math.max(16, Math.min(32, Math.round(cell * 0.49)));
  const arrows = (reply ? [first,reply] : [first]).flatMap(({from,to,name},i) => {
    const start = point(flipped ? rotate(from) : from), tip = point(flipped ? rotate(to) : to);
    const dx = tip.x-start.x, dy = tip.y-start.y, length = Math.hypot(dx,dy);
    if (!length) return [];
    // Keep the tip on the intersection, with the number just behind the arrowhead.
    const width = length-cell*0.21, back = head+size/2-1;
    const color = i === 0 ? (darkAppearance ? NIGHT_BOARD.prediction : '#138348')
      : (darkAppearance ? NIGHT_BOARD.lastMove : '#1b60a4');
    const label = (i === 0 ? '预测着法：' : '预测应着：') + name;
    return [{order:i+1, label, color, width, angle:Math.atan2(dy,dx),
      centerX:tip.x-dx/length*width/2, centerY:tip.y-dy/length*width/2,
      x:tip.x-dx/length*back, y:tip.y-dy/length*back}];
  });

  // Captures and recaptures can converge. Separate the badges without moving either tip.
  const [a,b] = arrows;
  if (numbered && a && b) {
    const dx = b.x-a.x, dy = b.y-a.y, gap = Math.hypot(dx,dy);
    if (gap < size+2) {
      const shift = (size+2-gap)/2;
      const x = shift * (gap > 1 ? dx/gap : -Math.sin(a.angle));
      const y = shift * (gap > 1 ? dy/gap : Math.cos(a.angle));
      a.x -= x; a.y -= y; b.x += x; b.y += y;
    }
  }

  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {arrows.map(({order,label,color,width,angle,centerX,centerY}) => <View key={order} accessible accessibilityRole="image"
      accessibilityLabel={numbered ? '第 '+order+' 手，'+label : label}
      style={{position:'absolute',left:centerX-width/2,top:centerY-head*0.7,
        width,height:head*1.4,flexDirection:'row',alignItems:'center',opacity:0.9,
        transform:[{rotate:angle+'rad'}]}}>
      <View style={{width:width-head,height:shaft,backgroundColor:color,borderRadius:shaft/2}}/>
      <View style={{width:0,height:0,borderLeftWidth:head,borderLeftColor:color,borderTopWidth:head*0.7,
        borderBottomWidth:head*0.7,borderTopColor:'transparent',borderBottomColor:'transparent'}}/>
    </View>)}
    {numbered && arrows.map(({order,x,y,color}) => <View key={'order'+order} aria-hidden testID={'prediction-order-'+order}
      style={[styles.orderBadge,{left:x-size/2,top:y-size/2,width:size,height:size,borderRadius:size/2,backgroundColor:color}]}>
      <Text allowFontScaling={false} numberOfLines={1} style={[styles.orderDigit,{
        color:darkAppearance ? '#101820' : '#FFF',fontSize:Math.round(size*0.68),lineHeight:size-2,
      }]}>{order}</Text>
    </View>)}
  </View>;
}

/** 棋盘对外唯一入口：负责尺寸计算与三层组合（Canvas / 文字 / 输入） */
export function Board({ state: original = INITIAL_BOARD_STATE, onPressPoint, onBoardLayout, prediction, predictedReply, numberPredictions, trendMove, variationArrows, onSelectVariation, darkAppearance=false, flipped=false, showTargets=true, exactHit = false, maxWidth }: Props) {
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
    <View onLayout={onBoardLayout} style={[styles.container, { width: metrics.width, height: metrics.height }]}>
      <BoardCanvas metrics={metrics} state={showTargets ? state : {...state,legalTargets:[]}} darkAppearance={darkAppearance} />
      <RiverLabels metrics={metrics} darkAppearance={darkAppearance} />
      <PieceLayer key={flipped?'black-bottom':'red-bottom'} metrics={metrics} state={state} darkAppearance={darkAppearance} />
      {trendMove && state.lastMove && <TrendMoveOverlay metrics={metrics} move={trendMove} landing={state.lastMove.to}
        flipped={flipped} darkAppearance={darkAppearance}/>}
      {prediction && <PredictionArrows metrics={metrics} first={prediction} reply={predictedReply}
        numbered={numberPredictions} flipped={flipped} darkAppearance={darkAppearance}/>}
      {onPressPoint || (variationLayout && onSelectVariation) ? (
        <Pressable
          style={styles.inputLayer}
          onPress={(event) => {
            const { x: locationX, y: locationY } = pressPosition(event, metrics.width, metrics.height);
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
  orderBadge: {
    position:'absolute', alignItems:'center', justifyContent:'center', borderWidth:1, borderColor:'#FFF',
  },
  orderDigit: {
    fontWeight:'800', textAlign:'center', includeFontPadding:false, fontVariant:['tabular-nums'],
  },
  inputLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
});
