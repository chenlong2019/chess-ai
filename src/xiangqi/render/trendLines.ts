interface PlotPoint { x: number; y: number }
type Side = -1 | 0 | 1;
type Line = {side: Side; points: PlotPoint[]};

// Split in plotted coordinates: mate scores have already been clipped to the axis.
export function trendLines(points: readonly (PlotPoint | null)[], zeroY: number) {
  const lines: Line[] = [];
  let line: Line | undefined;
  let previous: PlotPoint | null = null;
  const sideAt = (p: PlotPoint): Side => p.y < zeroY ? 1 : p.y > zeroY ? -1 : 0;

  function append(a: PlotPoint, b: PlotPoint, side: Side) {
    if (line && line.points.length === 1) line.side = side;
    if (!line || line.side !== side) {
      line = {side, points: [a]};
      lines.push(line);
    }
    line.points.push(b);
  }

  for (const point of points) {
    if (!point) {
      line = undefined;
    } else if (!previous) {
      line = {side: sideAt(point), points: [point]};
      lines.push(line);
    } else {
      const from = sideAt(previous), to = sideAt(point);
      if (from * to < 0) {
        const t = (zeroY - previous.y) / (point.y - previous.y);
        const crossing = {x: previous.x + t * (point.x - previous.x), y: zeroY};
        append(previous, crossing, from);
        append(crossing, point, to);
      } else {
        append(previous, point, from || to);
      }
    }
    previous = point;
  }
  return lines;
}
