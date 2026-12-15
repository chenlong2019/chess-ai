import { COLS, PADDING_RATIO, ROWS } from './constants';
import { RATIO } from './theme';
import type { GridPoint } from './types';

export interface BoardMetrics {
  cell: number;
  padding: number;
  width: number;
  height: number;
  pieceRadius: number;
  lineWidth: number;
  x: (col: number) => number;
  y: (row: number) => number;
  point: (p: GridPoint) => { x: number; y: number };
}

/**
 * 唯一的坐标真源：Canvas 绘制、文字覆盖层、点击命中共用同一套换算。
 * 后续加规则 / 动画时不需要改动任何像素计算。
 */
export function createBoardMetrics(availableWidth: number): BoardMetrics {
  const cell = availableWidth / (COLS - 1 + PADDING_RATIO * 2);
  const padding = cell * PADDING_RATIO;
  const width = (COLS - 1) * cell + padding * 2;
  const height = (ROWS - 1) * cell + padding * 2;
  const x = (col: number): number => padding + col * cell;
  const y = (row: number): number => padding + row * cell;

  return {
    cell,
    padding,
    width,
    height,
    pieceRadius: cell * RATIO.pieceRadius,
    lineWidth: Math.max(1, cell * RATIO.lineWidth),
    x,
    y,
    point: (p) => ({ x: x(p.col), y: y(p.row) }),
  };
}

export const boardHeightPerWidth = createBoardMetrics(1).height;

/** Match the canvas aspect ratio without rounding the last row out of its frame. */
export function fitBoardWidth(width: number, height: number, maxWidth = 960) {
  return Math.max(0, Math.floor(Math.min(width, height / boardHeightPerWidth, maxWidth)));
}

/** Leave room for the back button and turn indicator outside the board. */
export function fullscreenBoardLayout(width: number, height: number, fontScale: number) {
  const full = fitBoardWidth(width, height, width);
  const sideSpace = (width - full) / 2;
  if (sideSpace >= Math.max(140, 120 * fontScale)) {
    return { boardWidth: full, paddingTop: 0, indicator: { right: 0, width: sideSpace } };
  }
  const labelHeight = Math.max(60, Math.ceil(44 * fontScale));
  const boardWidth = fitBoardWidth(width, height - labelHeight, width);
  const space = Math.max(0, height - boardWidth * boardHeightPerWidth);
  const paddingTop = Math.max(0, 2 * labelHeight - space);
  return { boardWidth, paddingTop, indicator: { top: 0, left: 60, right: 60, height: labelHeight } };
}

/** Use the usable window, including when an iPad app shares the display. */
export function boardLayout(width: number, height: number) {
  const roomy = width >= 700 && height >= 520;
  const split = width >= 540 && width > height && (width >= 780 || width >= height * 1.16);
  const gap = split ? (roomy ? (width >= 1000 ? 20 : 12) : 8) : 0;
  // Give the board its full height wherever possible, then use the remaining
  // width for the controls. Keep enough room for all five toolbar buttons.
  const remaining = width - gap * 3 - fitBoardWidth(width, height - gap * 2);
  const railWidth = split ? Math.max(roomy ? (width >= 900 ? 320 : 288) : 248, Math.min(440, Math.floor(remaining))) : 0;
  return { roomy, split, gap, railWidth };
}

/** 像素坐标 → 最近的交叉点（为后续点击选子预留，本阶段不接规则） */
export function pixelToPoint(metrics: BoardMetrics, px: number, py: number, actionable: GridPoint[] = []): GridPoint | null {
  if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px > metrics.width || py > metrics.height) return null;
  const x = (px - metrics.padding) / metrics.cell;
  const y = (py - metrics.padding) / metrics.cell;
  const col = Math.max(0, Math.min(COLS - 1, Math.round(x)));
  const row = Math.max(0, Math.min(ROWS - 1, Math.round(y)));
  if (actionable.some(p => p.col === col && p.row === row)) return { col, row };
  // Allow a small near miss only when the nearest intersection has no action.
  let closest: GridPoint | undefined;
  let distance = 0.7 ** 2;
  for (const point of actionable) {
    const d = (point.col - x) ** 2 + (point.row - y) ** 2;
    if (d < distance) { closest = point; distance = d; }
  }
  if (closest) return closest;
  return { col, row };
}
