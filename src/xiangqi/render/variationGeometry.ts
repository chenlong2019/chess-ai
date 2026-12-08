import type { BoardMetrics } from '../layout';
import type { GridPoint } from '../types';

export interface VariationArrow {
  from: GridPoint;
  to: GridPoint;
  name: string;
  number: number;
  lineIndex: number;
}

interface Point { x: number; y: number }

// Lay out in board coordinates before rotating, so flipping mirrors the arrow
// and its hit target together, even when several branches arrive at one square.
export function layoutVariationArrows(metrics: BoardMetrics, arrows: readonly VariationArrow[], selectable: readonly GridPoint[] = []) {
  const { cell, width, height, pieceRadius } = metrics;
  const badgeRadius = Math.max(7, Math.min(13, cell * 0.205));
  const occupied: Point[] = [];
  const ringRadius = pieceRadius + cell * 0.018;
  const origins = new Map<string, Point>();
  const pieceCenters = selectable.map(metrics.point);
  const centerRadius = pieceRadius * 0.65;
  const squareDistance = (a:Point,b:Point) => Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y));

  const markers = arrows.flatMap(arrow => {
    const from = metrics.point(arrow.from), to = metrics.point(arrow.to);
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (!length) return [];
    const dx = (to.x - from.x) / length, dy = (to.y - from.y) / length;
    const along = (back: number, lateral = 0): Point => ({
      x: to.x - dx * back - dy * lateral, y: to.y - dy * back + dx * lateral,
    });
    const tipWidth = cell * 0.26;
    const head = cell * 0.36;
    const start = along(length - ringRadius);
    const base = along(head);
    const left = along(head, tipWidth), right = along(head, -tipWidth);
    const shaft = `M ${start.x} ${start.y} L ${base.x} ${base.y}`;
    const triangle = `M ${to.x} ${to.y} L ${left.x} ${left.y} L ${right.x} ${right.y} Z`;
    origins.set(`${arrow.from.col},${arrow.from.row}`, from);

    // Expose the shoulders of the arrowhead even on one-step pawn moves.
    const back = Math.max(cell * 0.39, badgeRadius + cell * 0.17);
    const ideal = along(back);
    const separation = badgeRadius * 2 + 4;
    const margin = badgeRadius + 2;
    const inside = (p: Point) => ({
      x: Math.max(margin, Math.min(width - margin, p.x)),
      y: Math.max(margin, Math.min(height - margin, p.y)),
    });
    // Keep the badge on the shaft when possible. At a shared landing square,
    // try nearby slots until its printed number is clear of all earlier badges.
    let badge = inside(ideal);
    const overlaps = (p: Point) => occupied.some(o => squareDistance(o,p) < separation - 0.01) ||
      pieceCenters.some(o => squareDistance(o,p) < badgeRadius + centerRadius);
    const maxRings = selectable.length ? 4 : Math.min(occupied.length, 4);
    for (let ring = 1; overlaps(badge) && ring <= maxRings; ring++) {
      const extent = ring * separation;
      for (let step = 0; step < 8 * ring; step++) {
        const angle = step * Math.PI / (4 * ring);
        badge = inside(along(back + Math.cos(angle) * extent, Math.sin(angle) * extent));
        if (!overlaps(badge)) break;
      }
    }
    occupied.push(badge);
    return [{ arrow, shaft, triangle, badge, ideal, length, start, to }];
  });

  // Broad targets for isolated choices, reduced only where two target squares
  // would overlap and intercept taps meant for the other visible number.
  const choices = markers.map(marker => {
    let hitSize = 44;
    for (const other of occupied) {
      if (other === marker.badge) continue;
      hitSize = Math.min(hitSize, squareDistance(other,marker.badge));
    }
    // A broad invisible button must never steal a tap on a friendly piece.
    for (const center of pieceCenters) hitSize = Math.min(hitSize, 2 * (squareDistance(center,marker.badge) - centerRadius));
    hitSize = Math.max(2 * badgeRadius, hitSize);
    return { ...marker, hitSize };
  });
  return { badgeRadius, ringRadius, origins: [...origins.values()], choices, pieceCenters, centerRadius };
}

export type VariationLayout = ReturnType<typeof layoutVariationArrows>;

/** Only the drawn arrow accepts taps. Friendly centers and clear board space pass through to normal board input. */
export function hitVariationArrow(metrics:BoardMetrics, layout:VariationLayout, px:number, py:number, flipped:boolean) {
  const x=flipped?metrics.width-px:px, y=flipped?metrics.height-py:py;
  if(layout.pieceCenters.some(p=>Math.hypot(x-p.x,y-p.y)<=layout.centerRadius)) return undefined;
  let best:VariationLayout['choices'][number] | undefined;
  let nearest=Infinity;
  for(const choice of layout.choices) {
    const {start,to}=choice, dx=to.x-start.x, dy=to.y-start.y;
    const t=Math.max(0,Math.min(1,((x-start.x)*dx+(y-start.y)*dy)/(dx*dx+dy*dy)));
    const distance=Math.hypot(x-start.x-t*dx,y-start.y-t*dy);
    const tolerance=Math.max(5,metrics.cell*(Math.hypot(x-to.x,y-to.y)<metrics.cell*0.42?0.27:0.19));
    if(distance<=tolerance && (distance<nearest-0.01 || (Math.abs(distance-nearest)<=0.01 && choice.length<(best?.length??Infinity)))) {
      nearest=distance;best=choice;
    }
  }
  return best?.arrow.lineIndex;
}
