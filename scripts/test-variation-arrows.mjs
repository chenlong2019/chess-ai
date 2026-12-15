import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { hitVariationArrow, layoutVariationArrows } from '../src/xiangqi/render/variationGeometry.ts';

// Use the board's actual spacing and stone radius. Its theme only needs
// Platform.select to choose a font, which has no bearing on geometry.
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'react-native') {
    return next('data:text/javascript,export const Platform={select:options=>options.web}');
  }
  if (specifier === './theme' || specifier === './constants') return next(specifier + '.ts', context);
  return next(specifier, context);
} });
const { createBoardMetrics } = await import('../src/xiangqi/layout.ts').finally(() => hooks.deregister());

function arrow(number, col, row, toCol, toRow) {
  return { number, lineIndex:number-2, name:String(number), from:{col,row}, to:{col:toCol,row:toRow} };
}

test('moves along one file share a source ring and point to their own intersections', () => {
  const metrics = createBoardMetrics(288);
  const arrows = [arrow(1, 0, 9, 0, 0), arrow(2, 0, 9, 0, 1)];
  const { origins, choices } = layoutVariationArrows(metrics, arrows);
  assert.deepEqual(origins, [metrics.point(arrows[0].from)]);
  assert.equal(choices.length, 2);
  for (const { arrow, triangle } of choices) {
    const [, x, y] = triangle.split(' ');
    assert.deepEqual({x:Number(x),y:Number(y)}, metrics.point(arrow.to));
    const opposite = metrics.point({col:8-arrow.to.col,row:9-arrow.to.row});
    assert.ok(Math.abs(metrics.width - Number(x) - opposite.x) < 1e-9);
    assert.ok(Math.abs(metrics.height - Number(y) - opposite.y) < 1e-9);
  }
});

test('shared corner destination leaves each numbered badge inside the board and independently tappable', () => {
  const arrows = [arrow(1, 0, 1, 0, 0), arrow(2, 1, 2, 0, 0), arrow(3, 2, 1, 0, 0)];
  for (const width of [205, 288, 560, 720, 960]) {
    const metrics = createBoardMetrics(width);
    const { badgeRadius, choices } = layoutVariationArrows(metrics, arrows);
    assert.deepEqual(choices.map(choice => choice.arrow), arrows);
    for (const { badge, hitSize } of choices) {
      assert.ok(badge.x >= badgeRadius && badge.x <= metrics.width - badgeRadius);
      assert.ok(badge.y >= badgeRadius && badge.y <= metrics.height - badgeRadius);
      assert.ok(hitSize >= 2 * badgeRadius);
      const hit = choices.filter(({badge:other,hitSize:size}) =>
        Math.abs(other.x - badge.x) <= size/2 && Math.abs(other.y - badge.y) <= size/2);
      assert.equal(hit.length, 1);
      assert.equal(hit[0].badge, badge);
    }
  }
});

test('flipped and upright arrows share touch coordinates and leave friendly centers and empty intersections playable', () => {
  // A cannon jumps over its own screen and shares the capture square with a horse.
  const choices = [arrow(1,1,7,1,3),arrow(2,2,5,1,3),arrow(3,3,4,1,3)];
  const friendly = [...choices.map(a=>a.from),{col:1,row:5},{col:0,row:3}];
  for(const width of [165,288,560,720,960]) {
    const metrics=createBoardMetrics(width), layout=layoutVariationArrows(metrics,choices,friendly);
    for(const flipped of [false,true]) {
      const hit = p => hitVariationArrow(metrics,layout,flipped?metrics.width-p.x:p.x,flipped?metrics.height-p.y:p.y,flipped);
      assert.equal(hit(metrics.point({col:1,row:6})),-1);
      assert.equal(hit(metrics.point({col:7,row:7})),undefined);
      for(const point of friendly) {
        const p=metrics.point(point);
        assert.equal(hit(p),undefined);
        assert.ok(layout.choices.every(({badge,hitSize})=>
          Math.max(Math.abs(p.x-badge.x),Math.abs(p.y-badge.y))>hitSize/2),'a badge stole a piece center');
      }
    }
  }
});
