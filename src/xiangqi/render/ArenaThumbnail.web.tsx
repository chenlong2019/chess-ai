import { memo } from 'react';
import { CANNON_POINTS, PADDING_RATIO, RIVER_TEXT_LEFT, RIVER_TEXT_RIGHT, SOLDIER_POINTS } from '../constants';
import { COLORS, FONTS, RATIO } from '../theme';
import type { BoardState } from '../types';
import { NIGHT_BOARD } from './nightBoard';
import { getPieceImage } from './PieceLayer';

// One SVG unit per intersection. Thumbnails share the normal piece art without
// mounting a Skia canvas or an animation controller for each game and piece.
const pad = PADDING_RATIO;
const size = RATIO.pieceRadius * 3;
const grid = [
  'M0 0V9 M8 0V9 M3 0L5 2 M5 0L3 2 M3 7L5 9 M5 7L3 9',
  ...Array.from({length:10},(_,row)=>`M0 ${row}H8`),
  ...Array.from({length:7},(_,i)=>`M${i+1} 0V4 M${i+1} 5V9`),
  ...[...CANNON_POINTS,...SOLDIER_POINTS].flatMap(({col,row})=>[-1,1].flatMap(dx=>
    col+dx<0 || col+dx>8 ? [] : [-1,1].map(dy=>
      `M${col+dx*.27} ${row+dy*.1}h${-dx*.17}v${dy*.17}`))),
].join(' ');

export const ArenaThumbnail = memo(function ArenaThumbnail({pieces,lastMove,dark}:
  Pick<BoardState,'pieces'|'lastMove'> & {dark:boolean}) {
  const colors = dark ? NIGHT_BOARD : COLORS;
  return <svg className="ar-thumbnail" viewBox={`${-pad} ${-pad} ${8+pad*2} ${9+pad*2}`} aria-hidden="true"
    style={{backgroundColor:dark ? NIGHT_BOARD.surface[0] : COLORS.boardInner}}>
    <g stroke={colors.gridLine} strokeWidth={.038} fill="none">
      <rect x={-.24} y={-.24} width={8.48} height={9.48}/>
      <path d={grid}/>
    </g>
    <g textAnchor="middle" fill={colors.riverText} fontFamily={FONTS.calligraphy} fontSize={.58} fontWeight="600" letterSpacing={.12}>
      <text x={2} y={4.7}>{RIVER_TEXT_LEFT}</text><text x={6} y={4.7}>{RIVER_TEXT_RIGHT}</text>
    </g>
    {pieces.map(({id,at,color,kind})=>{
      const source = getPieceImage(color,kind,dark);
      return <image key={id} href={source.uri} width={size} height={size} x={at.col-size/2} y={at.row-size/2}/>;
    })}
    {lastMove && <g stroke={colors.lastMove} strokeWidth={.084} fill="none">
      <circle cx={lastMove.from.col} cy={lastMove.from.row} r={.18}/>
      <rect x={lastMove.to.col-.47} y={lastMove.to.row-.47} width={.94} height={.94} rx={.15}/>
    </g>}
  </svg>;
});
