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
