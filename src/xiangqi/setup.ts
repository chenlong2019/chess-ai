import type { GridPoint, Piece, PieceColor, PieceKind } from './types';
import { isCheck } from './engine/ChessPieceRule.js';

const kinds: PieceKind[] = ['rook','horse','elephant','advisor','king','cannon','pawn'];
export function encode(pieces: Piece[]) {
  const board: number[][] = Array.from({length:10}, () => Array(9).fill(0));
  for (const {at,kind,color} of pieces) board[at.row][at.col] = kinds.indexOf(kind)+1+(color==='black'?7:0);
  return board;
}

export function decodeSetup(text: unknown): Piece[] {
  if (typeof text!=='string' || !/^[0-9a-e]{9}(\/[0-9a-e]{9}){9}$/.test(text)) throw Error('起始棋盘格式无效');
  const pieces: Piece[] = [];
  text.split('/').forEach((line,row) => [...line].forEach((ch,col) => {
    const n = parseInt(ch,16);
    if (n) pieces.push({id:`setup-${row}-${col}`, at:{row,col}, kind:kinds[(n-1)%7], color:n>7?'black':'red'});
  }));
  return pieces;
}

export function placementError(kind: PieceKind, at: GridPoint, color: PieceColor, others: Piece[]) {
  const x=at.col, y=color==='red'?9-at.row:at.row;
  switch (kind) {
    case 'king':
      if (x<3 || x>5 || y>2) return '将帅只能摆在己方九宫内';
      break;
    case 'advisor':
      if (!(y===1 && x===4 || (y===0 || y===2) && (x===3 || x===5))) return '士仕只能摆在己方九宫的四角或中心';
      break;
    case 'elephant':
      if (!((y===0 || y===4) && (x===2 || x===6) || y===2 && [0,4,8].includes(x))) return '相象只能摆在己方七个象位';
      break;
    case 'pawn':
      if (y<3 || (y<5 && x%2!==0)) return '未过河的兵卒只能摆在本路起点或其前一格';
      if (y<5 && others.some(p=>p.kind===kind && p.color===color && p.at.col===x &&
        (color==='red'?9-p.at.row:p.at.row)<5)) return '同一路不能摆两枚未过河的兵卒';
      break;
  }
  return null;
}

export function facingKings(pieces: Piece[]) {
  const kings=pieces.filter(p=>p.kind==='king');
  if(kings.length!==2) return false;
  const [a,b]=kings.map(p=>p.at);
  return a.col===b.col && !pieces.some(p=>p.at.col===a.col &&
    p.at.row>Math.min(a.row,b.row) && p.at.row<Math.max(a.row,b.row));
}

export function validateSetup(pieces: Piece[], turn: PieceColor) {
  for (const color of ['red','black'] as const) {
    const own = pieces.filter(p=>p.color===color);
    const side = color==='red'?'红方':'黑方';
    if (own.filter(p=>p.kind==='king').length!==1) throw Error(side+'需有一枚将帅');
    for (const kind of kinds) {
      const group=own.filter(p=>p.kind===kind);
      if (group.length>(kind==='pawn'?5:2)) throw Error(side+'同类棋子超出数量上限');
      for (const p of group) {
        const error=placementError(kind,p.at,color,group.filter(other=>other!==p));
        if (error) throw Error(error);
      }
    }
  }
  if (facingKings(pieces)) throw Error('将帅之间需要隔子');
  if (isCheck(encode(pieces).reverse(),turn==='black')) throw Error('后走方正在被将军，请调整先行方或棋子位置');
}
