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
  const jumpOptions = ['开局','终局','上变','下变'];
  const tap = async (name, expected) => {
    if (jumpOptions.includes(name)) await button('跳转').tap();
    await button(name).tap();
    await page.getByText(expected, {exact:true}).waitFor();
  };
  const longNote = '红方以中炮控制中路。\n' + '黑方可以跳马保护中卒，随后出车抢占要道。\n'.repeat(22) + '末行。';
  const game = {format:'xiangqi-record', version:1, initialTurn:'red', turn:'black', cursor:3,
    annotations:{0:longNote, 1:'当头炮直指中卒。\n抢占中路。\n黑方可跳马防守。', 3:longNote},
    moves:[['red',7,7,4,7], ['black',7,0,6,2], ['red',7,9,6,7]]};
  await page.addInitScript(body => localStorage.setItem('xiangqi.session.v1', JSON.stringify({
    id:'replay-navigation', body, created:true, settings:{red:'human', black:'human', soundEffects:false},
  })), JSON.stringify(game));
  await page.goto(url.href, {waitUntil:'domcontentloaded', timeout:90000});
  await button('打谱').waitFor({timeout:90000});
  await tap('打谱', '马2进3 · 3 / 3 手');
  const board = page.locator('canvas:visible').last();
  await board.waitFor();
  const box = await board.boundingBox();
  const cell = box.width / (COLS - 1 + 2 * PADDING_RATIO);
  const point = (x,y) => page.touchscreen.tap(box.x + cell * (x + PADDING_RATIO), box.y + cell * (y + PADDING_RATIO));
  const footer = ['跳转','自动播放','上一步','下一步','设置'];
  const boxes = await Promise.all(footer.map(name => button(name).boundingBox()));
  assert.ok(boxes.every((item,i) => item.height >= 44 && item.width >= 44 && item.y === boxes[0].y &&
    (i === 0 || item.x >= boxes[i-1].x + boxes[i-1].width)), 'five controls in order');
  assert.equal(await button('编辑注解').count(), 0);
  assert.equal(await page.getByText('注解',{exact:true}).count(), 0);
  const preview = button('展开注解'), expanded = button('收起注解');
  const rect = await preview.boundingBox();
  assert.ok(rect.y + rect.height <= box.y);
  await preview.tap();
  await expanded.waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.getByRole('textbox').count(), 0);
  assert.equal(await button('关闭').count(), 0);
  assert.deepEqual(await board.boundingBox(), box);
  const full = await expanded.boundingBox();
  assert.equal(full.y, rect.y, 'expands in place');
  assert.ok(full.y + full.height > box.y, 'text extends over the board');
  await page.mouse.move(full.x + 30, full.y + 60);
  await page.mouse.wheel(0, 4000);
  await page.waitForFunction(start => {
    const body = document.querySelector('[aria-label="收起注解"]');
    return body && body.getBoundingClientRect().y < start - 50;
  }, rect.y);
  await page.touchscreen.tap(rect.x + 20, rect.y + 18);
  await preview.waitFor();
  await preview.tap();
  await tap('上一步', '马8进7 · 2 / 3 手');
  assert.equal(await expanded.count() + await preview.count(), 0);
  assert.deepEqual(await board.boundingBox(), box, 'no jump on a move without notes');
  await tap('下一步', '马2进3 · 3 / 3 手');
  await preview.waitFor();
  await button('跳转').tap();
  await button('开局').waitFor();
  for (const name of ['上变','下变','终局']) assert.ok(await button(name).isDisabled());
  assert.equal(await page.getByRole('dialog').count(), 0, 'the jump menu does not trap toolbar taps');
  assert.deepEqual(await Promise.all(footer.map(name=>button(name).boundingBox())), boxes);
  assert.deepEqual(await board.boundingBox(), box);
  for (const name of jumpOptions) {
    const rect = await button(name).boundingBox();
    assert.ok(rect.height>=44 && rect.y+rect.height<=boxes[0].y, name+' above the toolbar');
  }
  await button('跳转').tap();
  await button('开局').waitFor({state:'detached'});
  await button('跳转').tap();
  await tap('上一步', '马8进7 · 2 / 3 手');
  assert.equal(await button('开局').count(),0);
  await button('跳转').tap();
  await tap('下一步', '马2进3 · 3 / 3 手');
  assert.equal(await button('开局').count(),0);
  await button('跳转').tap();
  await button('设置').tap();
  await button('关闭设置').tap();
  assert.equal(await button('开局').count(),0);
  await button('跳转').tap();
  await tap('自动播放', '0 / 3 手');
  await button('停止播放').tap();
  await button('自动播放').waitFor();
  await button('自动播放').tap();
  await preview.tap();
  await button('自动播放').waitFor();
  await page.waitForTimeout(1150);
  assert.ok(await page.getByText('0 / 3 手', {exact:true}).isVisible(), 'reading pauses autoplay');
  await point(0,9); // Closing on the red rook must not select it or play a move.
  await preview.waitFor();
  await point(0,8);
  assert.ok(await page.getByText('0 / 3 手', {exact:true}).isVisible());
  await preview.tap();
  await button('自动播放').tap();
  await button('停止播放').waitFor();
  assert.equal(await expanded.count(), 0);
  await tap('下一步', '炮2平5 · 1 / 3 手');
  await button('自动播放').waitFor();
  await page.getByText(game.annotations[1], {exact:true}).waitFor();
  assert.equal(await preview.count(), 0, 'notes that fit need no interaction');
  // The same three lines fit on a tall phone, but a height-only resize can hide the last line.
  await page.setViewportSize({width:393,height:712});
  await preview.waitFor();
  await preview.tap();
  await expanded.waitFor();
  await expanded.tap();
  await page.setViewportSize({width:393,height:852});
  await preview.waitFor({state:'detached'});
  assert.deepEqual(await board.boundingBox(), box);
  await button('自动播放').tap();
  await page.getByText('马2进3 · 3 / 3 手', {exact:true}).waitFor();
  await button('自动播放').waitFor();
  await preview.tap();
  await button('设置').tap();
  await button('棋谱操作').tap();
  await button('编辑注解').tap();
  const editor = page.getByRole('textbox', {name:'棋谱注解'});
  assert.equal(await editor.inputValue(), longNote);
  await editor.fill('黑方可继续出车。');
  await button('保存注解').tap();
  await editor.waitFor({state:'detached'});
  await page.getByText('黑方可继续出车。',{exact:true}).waitFor();
  assert.equal(await expanded.count() + await preview.count(), 0);
  await tap('开局', '0 / 3 手');
  await tap('下一步', '炮2平5 · 1 / 3 手');
  assert.deepEqual(await board.boundingBox(), box);
  console.log('PASS 棋盘上方注解、原位展开和滚动、收起防误触、棋谱操作编辑与自动播放');

  // Create an alternative reply and a nested alternative through the review board.
  const move = async (x,y,tx,ty,expected) => {
    await point(x,y);
    await point(tx,ty);
    await page.getByText(expected, {exact:true}).waitFor();
  };
  await move(0,3,0,4, '卒1进1 · 2 / 2 手');
  await move(1,9,2,7, '马8进7 · 3 / 3 手');
  await tap('上一步', '卒1进1 · 2 / 3 手');
  await move(7,9,6,7, '马2进3 · 3 / 3 手');
  // Extend the nested line, then add a third fork several moves later.
  await move(1,0,2,2, '马2进3 · 4 / 4 手');
  await move(0,6,0,5, '兵9进1 · 5 / 5 手');
  await move(7,0,6,2, '马8进7 · 6 / 6 手');
  await tap('上一步', '兵9进1 · 5 / 6 手');
  await move(8,3,8,4, '卒9进1 · 6 / 6 手');
  const jumpToFork = async (direction, expected, arrows=2) => {
    await tap(direction,expected);
    assert.equal(await page.getByRole('button', {name:/^棋盘走法/}).count(),arrows);
    assert.equal(await page.getByText('选择变着',{exact:true}).count(),0);
  };
  const checkEnds = async (previous, next) => {
    await button('跳转').tap();
    assert.equal(await button('上变').isEnabled(), previous);
    assert.equal(await button('下变').isEnabled(), next);
    await button('跳转').tap();
  };
  await jumpToFork('上变', '兵9进1 · 5 / 6 手');
  await checkEnds(true,false);
  await jumpToFork('上变', '卒1进1 · 2 / 6 手');
  await jumpToFork('上变', '炮2平5 · 1 / 6 手');
  await checkEnds(false,true);
  await jumpToFork('下变', '卒1进1 · 2 / 6 手');
  await jumpToFork('下变', '兵9进1 · 5 / 6 手');
  await tap('终局', '卒9进1 · 6 / 6 手');
  await tap('开局', '0 / 6 手');
  await jumpToFork('下变', '炮2平5 · 1 / 6 手');
  const choose = async () => {
    await button('下一步').tap();
    await page.getByText('选择变着',{exact:true}).waitFor();
  };
  await button('跳转').tap();
  await choose();
  assert.equal(await button('开局').count(),0);
  assert.equal(await button('2，卒1进1，推演 1').getAttribute('aria-selected'),'true');
  await tap('取消', '炮2平5 · 1 / 6 手');
  await choose();
  await tap('2，卒1进1，推演 1', '卒1进1 · 2 / 3 手');
  await choose();
  await tap('2，马2进3，推演 2', '马2进3 · 3 / 6 手');
  await jumpToFork('上变', '卒1进1 · 2 / 6 手');
  await choose();
  assert.equal(await button('2，马2进3，推演 2').getAttribute('aria-selected'),'true');
  await tap('1，马8进7，推演 1', '马8进7 · 3 / 3 手');
  await tap('上一步', '卒1进1 · 2 / 3 手');
  await tap('上一步', '炮2平5 · 1 / 3 手');
  await choose();
  await tap('1，马8进7，主线', '马8进7 · 2 / 3 手');
  await tap('下一步', '马2进3 · 3 / 3 手');
  await jumpToFork('上变', '炮2平5 · 1 / 3 手');
  await checkEnds(false,false); // The later forks belong to the other line.
  await choose();
  assert.equal(await button('1，马8进7，主线').getAttribute('aria-selected'),'true');
  await tap('取消', '炮2平5 · 1 / 3 手');
  await tap('开局', '0 / 3 手');
  await move(7,9,6,7, '马2进3 · 1 / 1 手');
  await jumpToFork('上变', '0 / 1 手');
  await checkEnds(false,false);
  console.log('PASS 跳转不遮挡底栏、上变下变按分支节点跳转、开局分叉、棋盘箭头、下一步选择和取消变着');

  // Deleting a reply must not play it. Protect the main line and the parent of a nested fork.
  const deletions = page.getByRole('button', {name:/^删除分支，/});
  const requestDeletion = async (name, question, count=1) => {
    assert.equal(await deletions.count(),count);
    const action = button('删除分支，'+name);
    const hit = await action.boundingBox();
    assert.ok(hit.width>=44 && hit.height>=44);
    await action.tap();
    await page.getByText(question,{exact:true}).waitFor();
    const confirm = await button('确认删除').boundingBox();
    assert.ok(confirm.x+confirm.width<=hit.x, 'a double tap on Delete cannot confirm');
  };
  await choose();
  await requestDeletion('马2进3，推演 4','删除第 1 手的「马2进3」？');
  await tap('取消','选择变着');
  assert.equal(await button('2，马2进3，推演 4').getAttribute('aria-selected'),'true');
  await requestDeletion('马2进3，推演 4','删除第 1 手的「马2进3」？');
  await tap('确认删除','0 / 3 手');
  assert.equal(await page.getByRole('button', {name:/^棋盘走法/}).count(),0);
  await tap('下一步','炮2平5 · 1 / 3 手');
  await move(1,0,2,2,'马2进3 · 2 / 2 手');
  await tap('上一步','炮2平5 · 1 / 2 手');
  await choose();
  await tap('2，卒1进1，推演 1','卒1进1 · 2 / 3 手');
  await choose();
  await requestDeletion('马2进3，推演 2','删除第 3 手的「马2进3」？');
  await page.getByText(/及其 1 条子分支/).waitFor();
  await tap('取消','选择变着');
  await tap('2，马2进3，推演 2','马2进3 · 3 / 6 手');
  await jumpToFork('上变','卒1进1 · 2 / 6 手');
  await choose();
  await requestDeletion('马2进3，推演 2','删除第 3 手的「马2进3」？');
  await tap('确认删除','卒1进1 · 2 / 3 手');
  await tap('下一步','马8进7 · 3 / 3 手');
  await jumpToFork('上变','炮2平5 · 1 / 3 手',3);
  await choose();
  // Delete an earlier sibling, then continue in the still-open, renumbered picker.
  await tap('3，马2进3，推演 2','马2进3 · 2 / 2 手');
  await tap('上一步','炮2平5 · 1 / 2 手');
  await choose();
  await requestDeletion('卒1进1，推演 1','删除第 2 手的「卒1进1」？',2);
  await tap('确认删除','选择变着');
  assert.equal(await button('2，马2进3，推演 1').getAttribute('aria-selected'),'true');
  await requestDeletion('马2进3，推演 1','删除第 2 手的「马2进3」？');
  await tap('确认删除','炮2平5 · 1 / 3 手');
  await page.getByText('已删除分支',{exact:true}).waitFor();
  await checkEnds(false,false);
  await tap('下一步','马8进7 · 2 / 3 手');
  await tap('下一步','马2进3 · 3 / 3 手');
  await page.getByText('黑方可继续出车。',{exact:true}).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS 从变着面板取消或确认删除、保护主线和父分支、移除子分支、保留原有着法和注解');
} finally {
  await browser.close();
}
