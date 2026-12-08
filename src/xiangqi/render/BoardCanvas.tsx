import { memo, useMemo } from 'react';
import {
  Canvas,
  Circle,
  Group,
  Image,
  Line,
  LinearGradient,
  Path,
  Rect,
  Skia,
  useImage,
  vec,
} from '@shopify/react-native-skia';
import {
  BLACK_PALACE_BOTTOM_ROW,
  BLACK_PALACE_TOP_ROW,
  CANNON_POINTS,
  COLS,
  PALACE_LEFT_COL,
  PALACE_RIGHT_COL,
  RED_PALACE_BOTTOM_ROW,
  RED_PALACE_TOP_ROW,
  RIVER_BOTTOM_ROW,
  RIVER_TOP_ROW,
  ROWS,
  SOLDIER_POINTS,
} from '../constants';
import type { BoardMetrics } from '../layout';
import { COLORS, RATIO } from '../theme';
import type { BoardState } from '../types';
import { NIGHT_BOARD } from './nightBoard';

interface Props {
  metrics: BoardMetrics;
  state: BoardState;
  darkAppearance: boolean;
}

const DARK_GRAIN = require('../../../assets/xiangqi/dark/charcoal-grain.jpg');

function CharcoalSurface({ width, height }: Pick<BoardMetrics, 'width' | 'height'>) {
  const image = useImage(DARK_GRAIN);
  if (image) return <Image image={image} x={0} y={0} width={width} height={height} fit="fill" />;
  return <Rect x={0} y={0} width={width} height={height}>
    <LinearGradient start={vec(0, 0)} end={vec(width * 0.22, height)} colors={NIGHT_BOARD.surface} />
  </Rect>;
}

/** 生成炮位 / 兵卒位的「L」形角标路径，一次绘制完成 */
function buildMarksPath(metrics: BoardMetrics) {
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
  return Skia.Path.MakeFromSVGString(segments.join(' '));
}

/**
 * Canvas 绘制盘面、双线外框、网格、九宫、炮兵位置及行棋标记。
 * 不含任何规则逻辑，只消费 BoardState。
 */
export const BoardCanvas = memo(function BoardCanvas({ metrics, state, darkAppearance }: Props) {
  const { x, y, width, height, cell, padding, pieceRadius, lineWidth, point } = metrics;
  const colors = darkAppearance ? NIGHT_BOARD : COLORS;
  const marksPath = useMemo(() => buildMarksPath(metrics), [metrics]);
  const rows = useMemo(() => Array.from({ length: ROWS }, (_, i) => i), []);
  const cols = useMemo(() => Array.from({ length: COLS }, (_, i) => i), []);
  const selectedPoint = state.selected ? point(state.selected) : null;
  const origin = state.lastMove && point(state.lastMove.from);
  const destination = state.lastMove && point(state.lastMove.to);

  return (
    <Canvas style={{ width, height }}>
      {darkAppearance ? <CharcoalSurface width={width} height={height} /> : <Rect x={0} y={0} width={width} height={height}>
        <LinearGradient start={vec(0, 0)} end={vec(width * 0.35, height)}
          colors={['#F3F3F0', COLORS.boardInner, '#D4D5DA']} />
      </Rect>}
      <Rect
        x={padding - cell * 0.26}
        y={padding - cell * 0.26}
        width={width - 2 * (padding - cell * 0.26)}
        height={height - 2 * (padding - cell * 0.26)}
        color={colors.outerBorder}
        style="stroke"
        strokeWidth={lineWidth}
      />

      {/* 横线：10 条贯通 */}
      {rows.map((row) => (
        <Line
          key={`h-${row}`}
          p1={vec(x(0), y(row))}
          p2={vec(x(COLS - 1), y(row))}
          color={colors.gridLine}
          strokeWidth={lineWidth}
        />
      ))}

      {/* 竖线：最左最右贯通，其余在楚河汉界处断开 */}
      {cols.map((col) =>
        col === 0 || col === COLS - 1 ? (
          <Line
            key={`v-${col}`}
            p1={vec(x(col), y(0))}
            p2={vec(x(col), y(ROWS - 1))}
            color={colors.gridLine}
            strokeWidth={lineWidth}
          />
        ) : (
          <Group key={`v-${col}`}>
            <Line
              p1={vec(x(col), y(0))}
              p2={vec(x(col), y(RIVER_TOP_ROW))}
              color={colors.gridLine}
              strokeWidth={lineWidth}
            />
            <Line
              p1={vec(x(col), y(RIVER_BOTTOM_ROW))}
              p2={vec(x(col), y(ROWS - 1))}
              color={colors.gridLine}
              strokeWidth={lineWidth}
            />
          </Group>
        ),
      )}

      {/* 九宫斜线 */}
      <Line
        p1={vec(x(PALACE_LEFT_COL), y(BLACK_PALACE_TOP_ROW))}
        p2={vec(x(PALACE_RIGHT_COL), y(BLACK_PALACE_BOTTOM_ROW))}
        color={colors.gridLine}
        strokeWidth={lineWidth}
      />
      <Line
        p1={vec(x(PALACE_RIGHT_COL), y(BLACK_PALACE_TOP_ROW))}
        p2={vec(x(PALACE_LEFT_COL), y(BLACK_PALACE_BOTTOM_ROW))}
        color={colors.gridLine}
        strokeWidth={lineWidth}
      />
      <Line
        p1={vec(x(PALACE_LEFT_COL), y(RED_PALACE_TOP_ROW))}
        p2={vec(x(PALACE_RIGHT_COL), y(RED_PALACE_BOTTOM_ROW))}
        color={colors.gridLine}
        strokeWidth={lineWidth}
      />
      <Line
        p1={vec(x(PALACE_RIGHT_COL), y(RED_PALACE_TOP_ROW))}
        p2={vec(x(PALACE_LEFT_COL), y(RED_PALACE_BOTTOM_ROW))}
        color={colors.gridLine}
        strokeWidth={lineWidth}
      />

      {/* 炮位 / 兵卒位角标：比网格略粗，接近实物印刷 */}
      {marksPath ? (
        <Path
          path={marksPath}
          style="stroke"
          strokeWidth={lineWidth * 1.3}
          color={colors.gridLine}
        />
      ) : null}

      {origin && (
        <Circle cx={origin.x} cy={origin.y} r={cell * 0.20}
          style="stroke" strokeWidth={lineWidth * 1.5} color={colors.lastMove} />
      )}

      {/* 可走点提示（规则接入后由 BoardState.legalTargets 驱动） */}
      {state.legalTargets.map((target) => {
        const p = point(target);
        return (
          <Circle
            key={`legal-${target.col}-${target.row}`}
            cx={p.x}
            cy={p.y}
            r={cell * 0.14}
            color={colors.legalDot}
          />
        );
      })}

      {/* 选中框 */}
      {selectedPoint ? (
        <Circle
          cx={selectedPoint.x}
          cy={selectedPoint.y}
          r={pieceRadius * 1.18}
          color={colors.selection}
          style="stroke"
          strokeWidth={lineWidth * 2}
        />
      ) : null}

      {destination && (
        <Group>
          {[-1, 1].flatMap(dx => [-1, 1].map(dy => {
            const cornerX = destination.x + dx * cell * 0.47;
            const cornerY = destination.y + dy * cell * 0.47;
            return <Path key={dx + ',' + dy}
              path={`M ${cornerX - dx * cell * 0.18} ${cornerY} H ${cornerX} V ${cornerY - dy * cell * 0.18}`}
              style="stroke" strokeWidth={lineWidth * 1.5} color={colors.lastMove} />;
          }))}
        </Group>
      )}
    </Canvas>
  );
});
