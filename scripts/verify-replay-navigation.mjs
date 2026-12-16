// Usage: node scripts/verify-replay-navigation.mjs http://127.0.0.1:8081
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { COLS, PADDING_RATIO } from '../src/xiangqi/constants.ts';

const url = new URL('/game', process.argv[2] ?? 'http://127.0.0.1:8081');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use a local Expo preview');
const browser = await chromium.launch({args:['--enable-unsafe-swiftshader']});
try {
  const page = await browser.newPage({viewport:{width:393,height:852}, hasTouch:true, isMobile:true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', {name, exact:true});
  const tap = async (name, expected) => {
    await button(name).tap();
    await page.getByText(expected, {exact:true}).waitFor();
  };
  const game = {format:'xiangqi-record', version:1, initialTurn:'red', turn:'black', cursor:3,
    moves:[['red',7,7,4,7], ['black',7,0,6,2], ['red',7,9,6,7]]};
  await page.addInitScript(body => localStorage.setItem('xiangqi.session.v1', JSON.stringify({
    id:'replay-navigation', body, created:true, settings:{red:'human', black:'human', soundEffects:false},
  })), JSON.stringify(game));
  await page.goto(url.href, {waitUntil:'domcontentloaded', timeout:90000});
  await button('打谱').waitFor({timeout:90000});
  await tap('打谱', '马2进3 · 3 / 3 手');
  assert.ok(await button('上变').isDisabled() && await button('下变').isDisabled());
  await tap('开局', '0 / 3 手');
  await tap('下一步', '炮2平5 · 1 / 3 手');

  // Create an alternative reply and a nested alternative through the review board.
  const board = page.locator('canvas:visible').last();
  await board.waitFor();
  const box = await board.boundingBox();
  const cell = box.width / (COLS - 1 + 2 * PADDING_RATIO);
  const point = (x,y) => page.touchscreen.tap(box.x + cell * (x + PADDING_RATIO), box.y + cell * (y + PADDING_RATIO));
  const move = async (x,y,tx,ty,expected) => {
    await point(x,y);
    await point(tx,ty);
    await page.getByText(expected, {exact:true}).waitFor();
  };
  await move(0,3,0,4, '卒1进1 · 2 / 2 手');
  await move(1,9,2,7, '马8进7 · 3 / 3 手');
  await tap('上一步', '卒1进1 · 2 / 3 手');
  await move(7,9,6,7, '马2进3 · 3 / 3 手');
  await tap('上变', '马8进7 · 3 / 3 手');
  await tap('下变', '马2进3 · 3 / 3 手');
  await tap('上一步', '卒1进1 · 2 / 3 手');
  await tap('上变', '马8进7 · 2 / 3 手');
  await tap('终局', '马2进3 · 3 / 3 手');
  await tap('上变', '炮2平5 · 1 / 3 手');
  await tap('开局', '0 / 3 手');
  await tap('下变', '炮2平5 · 1 / 3 手');
  assert.equal(await page.getByRole('button', {name:/^棋盘走法/}).count(), 2);
  await tap('下变', '卒1进1 · 2 / 3 手');
  await tap('上变', '马8进7 · 2 / 3 手');
  assert.deepEqual(errors, []);
  console.log('PASS 打谱主线、嵌套变着、远距离跳转和棋盘箭头');
} finally {
  await browser.close();
}
