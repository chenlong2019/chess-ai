import { CANNON_POINTS, COLS, SOLDIER_POINTS } from '../constants';
import type { BoardMetrics } from '../layout';
import { RATIO } from '../theme';

/** 生成炮位 / 兵卒位的「L」形角标路径，一次绘制完成 */
export function buildMarksPath(metrics: BoardMetrics) {
  const { x, y, cell } = metrics;
  const gap = cell * RATIO.markGap;
  const len = cell * RATIO.markLength;
  const segments: string[] = [];

  for (const point of [...CANNON_POINTS, ...SOLDIER_POINTS]) {
    const cx = x(point.col);
    const cy = y(point.row);
    for (const sx of [-1, 1]) {
      // 贴棋盘边缘的点省略外侧角标
      if ((point.col === 0 && sx === -1) || (point.col === COLS - 1 && sx === 1)) {
        continue;
      }
      for (const sy of [-1, 1]) {
        const bx = cx + sx * gap;
        const by = cy + sy * gap;
        segments.push(
          `M ${bx + sx * len} ${by} L ${bx} ${by} L ${bx} ${by + sy * len}`,
        );
      }
    }
  }
  return segments.join(' ');
}
