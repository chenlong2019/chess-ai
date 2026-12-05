import type { BoardState, Piece, PieceColor, PieceKind } from './types';

/** 底线布局：车 马 象 士 将 士 象 马 车 */
const BACK_RANK: PieceKind[] = [
  'rook',
  'horse',
  'elephant',
  'advisor',
  'king',
  'advisor',
  'elephant',
  'horse',
  'rook',
];

function makePiece(color: PieceColor, kind: PieceKind, col: number, row: number): Piece {
  return {
    id: `${color}-${kind}-${col}-${row}`,
    color,
    kind,
    at: { col, row },
  };
}

/** 初始摆放是「数据」，不是规则；后续接入规则时从这里派生 BoardState */
function buildInitialPieces(): Piece[] {
  const pieces: Piece[] = [];

  // 黑方（上方）
  BACK_RANK.forEach((kind, col) => pieces.push(makePiece('black', kind, col, 0)));
  pieces.push(makePiece('black', 'cannon', 1, 2));
  pieces.push(makePiece('black', 'cannon', 7, 2));
  [0, 2, 4, 6, 8].forEach((col) => pieces.push(makePiece('black', 'pawn', col, 3)));

  // 红方（下方）
  [0, 2, 4, 6, 8].forEach((col) => pieces.push(makePiece('red', 'pawn', col, 6)));
  pieces.push(makePiece('red', 'cannon', 1, 7));
  pieces.push(makePiece('red', 'cannon', 7, 7));
  BACK_RANK.forEach((kind, col) => pieces.push(makePiece('red', kind, col, 9)));

  return pieces;
}

export const INITIAL_PIECES: Piece[] = buildInitialPieces();

export const INITIAL_BOARD_STATE: BoardState = {
  turn: 'red',
  pieces: INITIAL_PIECES,
  selected: null,
  legalTargets: [],
};
