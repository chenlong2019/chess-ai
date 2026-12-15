import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Resolve the native theme's font choice without mounting React Native.
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'react-native') return next('data:text/javascript,export const Platform={select:options=>options.web}');
  if (specifier === './theme' || specifier === './constants') return next(specifier + '.ts', context);
  return next(specifier, context);
} });
const { boardLayout, createBoardMetrics, fitBoardWidth, fullscreenBoardLayout, pixelToPoint } =
  await import('../src/xiangqi/layout.ts').finally(() => hooks.deregister());

const landscape = [[1024,768],[1133,744],[1194,834],[1366,1024]];
const portrait = landscape.map(([w,h])=>[h,w]);
const compact = [[320,568],[390,844],[375,834],[507,768]];

test('landscape tablet boards use the available height while reserving a five-button rail', () => {
  for (const [width,height] of [...landscape,[700,520],[650,480]]) {
    const {split,gap,railWidth}=boardLayout(width,height);
    assert.equal(split,true);
    assert.ok(railWidth>=44*5);
    const stageWidth=width-3*gap-railWidth, stageHeight=height-2*gap;
    const board=fitBoardWidth(stageWidth,stageHeight);
    assert.ok(board<=stageWidth && createBoardMetrics(board).height<=stageHeight);
    if (width>=1024) assert.ok(board>560);
    assert.ok(board+1>stageWidth || createBoardMetrics(board+1).height>stageHeight);
  }
});

test('rotation and Split View switch layout by usable window size', () => {
  for (const [width,height] of [...portrait,...compact]) {
    const {roomy,split,railWidth}=boardLayout(width,height);
    assert.equal(split,false);
    assert.equal(railWidth,0);
    assert.equal(roomy,width>=700);
  }
  assert.equal(fitBoardWidth(-32,0),0);
});

test('fullscreen leaves room for return and turn status, with all 90 squares tappable', () => {
  for (const [width,height] of [...landscape,...portrait,...compact,[744,744],[1024,724],[1194,790]]) {
    for (const fontScale of [1,1.6]) {
      const {boardWidth,paddingTop,indicator}=fullscreenBoardLayout(width,height,fontScale);
      const metrics=createBoardMetrics(boardWidth);
      const top=(height+paddingTop-metrics.height)/2, left=(width-boardWidth)/2;
      assert.ok(top>=-0.001 && left>=0 && top+metrics.height<=height+0.001);
      assert.ok(top>=52 || left>=52, 'return button overlaps the board');
      if ('width' in indicator) assert.ok(left>=indicator.width);
      else assert.ok(top>=indicator.height-0.001);
      if (height>=width*1.25) assert.equal(boardWidth,width);
      for (let col=0;col<9;col++) for (let row=0;row<10;row++) {
        assert.deepEqual(pixelToPoint(metrics,metrics.x(col),metrics.y(row)),{col,row});
      }
    }
  }
});
