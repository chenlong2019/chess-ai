import type { GridPoint, PieceColor, PieceKind } from './types';

/** 中国象棋：9 列 × 10 行，棋子落在交叉点上 */
export const COLS = 9;
export const ROWS = 10;

/** 楚河汉界位于 row 4 与 row 5 之间 */
export const RIVER_TOP_ROW = 4;
export const RIVER_BOTTOM_ROW = 5;

/** 棋盘外框留白，相对格距的比例 */
export const PADDING_RATIO = 0.72;

/** 九宫范围 */
export const PALACE_LEFT_COL = 3;
export const PALACE_RIGHT_COL = 5;
export const BLACK_PALACE_TOP_ROW = 0;
export const BLACK_PALACE_BOTTOM_ROW = 2;
export const RED_PALACE_TOP_ROW = 7;
export const RED_PALACE_BOTTOM_ROW = 9;

/** 炮位：需绘制「L」形角标 */
export const CANNON_POINTS: GridPoint[] = [
  { col: 1, row: 2 },
  { col: 7, row: 2 },
  { col: 1, row: 7 },
  { col: 7, row: 7 },
];

/** 兵/卒位：需绘制「L」形角标 */
export const SOLDIER_POINTS: GridPoint[] = [
  { col: 0, row: 3 },
  { col: 2, row: 3 },
  { col: 4, row: 3 },
  { col: 6, row: 3 },
  { col: 8, row: 3 },
  { col: 0, row: 6 },
  { col: 2, row: 6 },
  { col: 4, row: 6 },
  { col: 6, row: 6 },
  { col: 8, row: 6 },
];

/** 棋子汉字：按传统实物棋子使用繁体字形，红黑仅以字色区分 */
export const PIECE_LABEL: Record<PieceColor, Record<PieceKind, string>> = {
  red: {
    king: '帥',
    advisor: '仕',
    elephant: '相',
    horse: '馬',
    rook: '車',
    cannon: '炮',
    pawn: '兵',
  },
  black: {
    king: '將',
    advisor: '士',
    elephant: '象',
    horse: '馬',
    rook: '車',
    cannon: '砲',
    pawn: '卒',
  },
};

export const RIVER_TEXT_LEFT = '楚河';
export const RIVER_TEXT_RIGHT = '漢界';
