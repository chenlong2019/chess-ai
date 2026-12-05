/** 棋子颜色：red = 红方（下方，先手），black = 黑方（上方） */
export type PieceColor = 'red' | 'black';

/** 棋子种类：仅用于绘制与数据建模，不含任何走子规则 */
export type PieceKind =
  | 'king'
  | 'advisor'
  | 'elephant'
  | 'horse'
  | 'rook'
  | 'cannon'
  | 'pawn';

/** 棋盘交叉点：col 0..8（左→右），row 0..9（上→下，0 为黑方底线） */
export interface GridPoint {
  col: number;
  row: number;
}

export interface Piece {
  id: string;
  color: PieceColor;
  kind: PieceKind;
  at: GridPoint;
}

/**
 * 棋盘状态。当前阶段只有静态摆放数据。
 * selected / legalTargets 为后续「规则与交互」预留，绘制层已支持渲染高亮。
 */
export interface BoardState {
  turn: PieceColor;
  lastMove?: { from: GridPoint; to: GridPoint };
  pieces: Piece[];
  selected: GridPoint | null;
  legalTargets: GridPoint[];
}
