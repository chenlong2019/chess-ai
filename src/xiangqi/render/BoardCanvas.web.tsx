import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { useWindowDimensions } from 'react-native';
import {
  BLACK_PALACE_BOTTOM_ROW, BLACK_PALACE_TOP_ROW, COLS, PALACE_LEFT_COL, PALACE_RIGHT_COL,
  RED_PALACE_BOTTOM_ROW, RED_PALACE_TOP_ROW, RIVER_BOTTOM_ROW, RIVER_TOP_ROW, ROWS,
} from '../constants';
import type { BoardMetrics } from '../layout';
import { COLORS } from '../theme';
import type { BoardState, GridPoint } from '../types';
import { buildMarksPath } from './boardMarks';
import { NIGHT_BOARD } from './nightBoard';

const grain = require('../../../assets/xiangqi/dark/charcoal-grain.jpg').uri;

function gridPath({x,y}: BoardMetrics) {
  const grid = new Path2D();
  const line = (a:number,b:number,c:number,d:number) => {
    grid.moveTo(x(a),y(b));
    grid.lineTo(x(c),y(d));
  };
  for (let row=0; row<ROWS; row++) line(0,row,COLS-1,row);
  for (let col=0; col<COLS; col++) {
    if (!col || col===COLS-1) line(col,0,col,ROWS-1);
    else {
      line(col,0,col,RIVER_TOP_ROW);
      line(col,RIVER_BOTTOM_ROW,col,ROWS-1);
    }
  }
  for (const [top,bottom] of [[BLACK_PALACE_TOP_ROW,BLACK_PALACE_BOTTOM_ROW],[RED_PALACE_TOP_ROW,RED_PALACE_BOTTOM_ROW]]) {
    line(PALACE_LEFT_COL,top,PALACE_RIGHT_COL,bottom);
    line(PALACE_RIGHT_COL,top,PALACE_LEFT_COL,bottom);
  }
  return grid;
}

// Only the board background is drawn here. Native and web keep the same
// piece, river label, arrow and input layers, including flipped coordinates.
export const BoardCanvas = memo(function BoardCanvas({ metrics, state, darkAppearance }: {
  metrics: BoardMetrics; state: BoardState; darkAppearance: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height, cell, padding, lineWidth, pieceRadius, point } = metrics;
  const { scale } = useWindowDimensions();
  const ratio = Math.min(3, Math.max(1, scale));
  const grid = useMemo(() => gridPath(metrics), [metrics]);
  const marks = useMemo(() => new Path2D(buildMarksPath(metrics)), [metrics]);
  useLayoutEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx || !width || !height) return;
    ctx.setTransform(element.width/width,0,0,element.height/height,0,0);
    ctx.clearRect(0,0,width,height);
    const colors = darkAppearance ? NIGHT_BOARD : COLORS;
    if (!darkAppearance) {
      const surface = ctx.createLinearGradient(0,0,width*0.35,height);
      surface.addColorStop(0,'#F3F3F0');
      surface.addColorStop(0.5,COLORS.boardInner);
      surface.addColorStop(1,'#D4D5DA');
      ctx.fillStyle = surface;
      ctx.fillRect(0,0,width,height);
    }
    const border = padding-cell*0.26;
    ctx.strokeStyle = colors.outerBorder;
    ctx.lineWidth = lineWidth;
    ctx.strokeRect(border,border,width-2*border,height-2*border);
    ctx.strokeStyle = colors.gridLine;
    ctx.stroke(grid);
    ctx.lineWidth = lineWidth*1.3;
    ctx.stroke(marks);

    const circle = (at:GridPoint,radius:number) => {
      const {x,y} = point(at);
      ctx.beginPath();
      ctx.arc(x,y,radius,0,Math.PI*2);
    };
    if (state.lastMove) {
      ctx.strokeStyle = colors.lastMove;
      ctx.lineWidth = lineWidth*1.5;
      circle(state.lastMove.from,cell*0.2);
      ctx.stroke();
      const dest = point(state.lastMove.to);
      ctx.beginPath();
      for (const dx of [-1,1]) for (const dy of [-1,1]) {
        const x = dest.x+dx*cell*0.47, y = dest.y+dy*cell*0.47;
        ctx.moveTo(x-dx*cell*0.18,y);
        ctx.lineTo(x,y);
        ctx.lineTo(x,y-dy*cell*0.18);
      }
      ctx.stroke();
    }
    ctx.fillStyle = colors.legalDot;
    for (const target of state.legalTargets) {
      circle(target,cell*0.14);
      ctx.fill();
    }
    if (state.selected) {
      ctx.strokeStyle = colors.selection;
      ctx.lineWidth = lineWidth*2;
      circle(state.selected,pieceRadius*1.18);
      ctx.stroke();
    }
  }, [width,height,ratio,cell,padding,pieceRadius,lineWidth,point,grid,marks,state,darkAppearance]);
  return <canvas ref={canvas} aria-hidden="true" width={Math.round(width*ratio)} height={Math.round(height*ratio)}
    style={{width,height,display:'block',background:darkAppearance
      ? `url("${grain}") center/100% 100%, linear-gradient(168deg,${NIGHT_BOARD.surface.join(',')})` : undefined}}/>;
});
