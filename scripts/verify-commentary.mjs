// Local Expo preview + real Pikafish. No game account or stored credentials are used.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { COLS, PADDING_RATIO } from '../src/xiangqi/constants.ts';

const url = new URL('/game', process.argv[2] ?? 'http://127.0.0.1:8081');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
const out = 'output/playwright/xiangqi-commentary';
await mkdir(out, {recursive:true});
const browser = await chromium.launch({args:['--enable-unsafe-swiftshader']});
const issues = [];

async function start(settings = {}, moves = []) {
  const page = await browser.newPage({viewport:{width:390,height:844}, hasTouch:true, isMobile:true});
  page.on('pageerror', err => issues.push(err.message));
  const searches = [];
  page.on('request', req => {
    if (req.url().endsWith('/pikafish/api/search') && req.method() === 'POST') searches.push(req.postDataJSON());
  });
  await page.route('**/api/v1/capabilities', route => route.fulfill({json:{authenticated:true, scope:'local-commentary-test'}}));
  const body = JSON.stringify({format:'xiangqi-record', version:1, initialTurn:'red', cursor:moves.length,
    moves:moves.map((code, i) => [i%2 ? 'black':'red', ...Array.from(code, Number)]), turn:moves.length%2 ? 'black':'red'});
  await page.addInitScript(session => {
    if (!localStorage.getItem('xiangqi.session.v1')) localStorage.setItem('xiangqi.session.v1', JSON.stringify(session));
  }, {id:'local-commentary-test', body, created:true, settings:{red:'human', black:'human', soundEffects:false, ...settings}});
  await page.goto(url.href, {waitUntil:'domcontentloaded', timeout:90000});
  const board = page.locator('canvas').first();
  await board.waitFor({timeout:90000});
  const button = name => page.getByRole('button',{name, exact:true});
  const toggle = page.getByRole('switch',{name:'AI 解说', exact:true});
  const text = pattern => page.getByText(pattern).first().waitFor({timeout:12000});
  const snapshot = () => page.locator('body').innerText();
  const shot = async name => {
    // Wait for RN Web and the canvas to both apply an orientation change.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({path:`${out}/${name}.png`});
  };
  async function move(code) {
    const {x,y,width} = await board.boundingBox();
    const unit = width / (COLS - 1 + 2 * PADDING_RATIO);
    for (const i of [0,2]) await page.touchscreen.tap(x + unit * (+code[i] + PADDING_RATIO), y + unit * (+code[i+1] + PADDING_RATIO));
  }
  return {page, board, button, toggle, text, snapshot, shot, move, searches};
}

try {
  {
    const {page, board, button, toggle, text, snapshot, shot, move, searches} = await start();
    assert.equal(await toggle.isChecked(), false);
    await move('7770');
    await text('第 1 手');
    assert.equal(searches.length, 0);
    const before = await board.boundingBox();
    await toggle.tap();
    await text(/吃回红炮/);
    assert.equal(searches.length, 1);
    assert.doesNotMatch(await snapshot(), /车9平8/);
    await button('看变化').tap();
    await text(/黑方可走车9平8.*红方可接/);
    assert.deepEqual(await board.boundingBox(), before);
    assert.equal(searches.length, 2);
    assert.ok(searches.every(s => s.pool === 'score'));
    assert.match(await snapshot(), /第 1 手/);
    await shot('capture');
    await page.setViewportSize({width:1350, height:862});
    await shot('desktop');
    await page.emulateMedia({colorScheme:'dark'});
    await page.setViewportSize({width:812, height:375});
    await shot('landscape');
    await page.setViewportSize({width:546,height:350});
    await shot('narrow-landscape');
    assert.ok(await page.getByText('双人对弈',{exact:true}).first().evaluate(el => el.clientWidth >= el.scrollWidth));
    await page.setViewportSize({width:320,height:568});
    await shot('small');
    await toggle.tap();
    await toggle.tap();
    await button('看变化').waitFor();
    assert.doesNotMatch(await snapshot(), /车9平8/);
    assert.equal(searches.length, 2);
    await button('悔棋').tap();
    await text(/第 0 手/);
    assert.doesNotMatch(await snapshot(), /吃回红炮|车9平8|黑方稍优/);
    await page.reload({waitUntil:'domcontentloaded'});
    await board.waitFor();
    assert.equal(await toggle.isChecked(), true);
    await button('看变化').waitFor();
    await page.route('**/pikafish/api/search', route => route.fulfill({status:503, json:{error:'offline'}}), {times:1});
    await move('7747');
    await text(/皮卡鱼暂不可用/);
    assert.match(await snapshot(), /红方炮二平五/);
    await button('重试皮卡鱼解说').tap();
    await button('看变化').waitFor();
    await page.route('**/pikafish/api/search', route => route.fulfill({status:503, json:{error:'offline'}}), {times:1});
    await button('看变化').tap();
    await text('暂时无法推演应着');
    const next = page.waitForRequest(req => req.url().endsWith('/pikafish/api/search'));
    await button('重试推演应着').tap();
    await next;
    await button('悔棋').tap();
    await button('看变化').waitFor();
    assert.doesNotMatch(await snapshot(), /红方炮二平五|黑方可走|正在推演/);
    await toggle.tap();
    assert.doesNotMatch(await snapshot(), /皮卡鱼|看变化/);
    await page.close();
    console.log('PASS 默认关闭、实战回吃、只读推演、布局、悔棋、刷新、断线重试与取消');
  }
  {
    const {page, button, text, move, snapshot, shot, searches} = await start({black:'ai', blackEngine:'pikafish',
      commentary:true, analysisEngine:'pikafish', showScore:true, moveTimeMs:300});
    await button('看变化').waitFor();
    assert.equal(searches.length, 1);
    await move('7747');
    await text('第 2 手');
    await button('看变化').waitFor();
    assert.match(await snapshot(), /红方炮二平五.*中卒/);
    assert.match(await snapshot(), /黑方.{3,6}，/);
    assert.equal(searches.filter(s => !s.pool || s.pool === 'play').length, 1);
    assert.equal(searches.filter(s => s.pool === 'score' && !s.black).length, 2);
    await shot('fast-reply');
    await button('菜单').tap();
    await button('认输').tap();
    await button('确认认输').tap();
    await text('终局解说');
    assert.doesNotMatch(await snapshot(), /看变化|皮卡鱼 ·|分析中/);
    await page.close();
    console.log('PASS 人机快棋保留前一手、评分复用、皮卡鱼对弈独立运行与认输终局');
  }
  {
    const line = '7747 7062 7967 8070 8979 6364 7975 1022 1927 1216 2625 1666 3948'.split(' ');
    const {page, button, text, move, snapshot, searches} = await start({commentary:true}, line);
    await text(/黑方有一步杀/);
    await button('看变化').tap();
    await text(/黑方可走炮7进3.*绝杀/);
    await move('6669');
    await text(/黑方绝杀获胜/);
    assert.doesNotMatch(await snapshot(), /看变化|皮卡鱼 ·|正在推演/);
    assert.equal(searches.length, 1);
    await page.close();
    console.log('PASS 绝杀预告、实际绝杀、终局不再搜索');
  }
  {
    const {page, button, text, move, snapshot, toggle, searches} = await start();
    const option = name => page.getByRole('radio', {name:`AI 解说 ${name}`, exact:true});
    await button('设置').tap();
    assert.equal(await option('关').isChecked(), true);
    await option('开').tap();
    await button('确定').tap();
    await button('看变化').waitFor();
    assert.equal(await toggle.isChecked(), true);
    await move('7747');
    await text(/红方炮二平五/);
    await button('看变化').waitFor();
    await button('翻转棋盘').tap();
    assert.match(await snapshot(), /红方炮二平五.*中卒/);
    assert.equal(searches.length, 2);
    await button('看变化').tap();
    await text(/黑方可走/);
    await button('菜单').tap();
    await button('重开本局').tap();
    await button('确认重开').tap();
    await text(/第 0 手/);
    await button('看变化').waitFor();
    assert.doesNotMatch(await snapshot(), /红方炮二平五|黑方可走|正在推演/);
    assert.match(await snapshot(), /轮到红方/);
    await button('设置').tap();
    assert.equal(await option('开').isChecked(), true);
    await option('关').tap();
    await button('确定').tap();
    await button('看变化').waitFor({state:'detached'});
    assert.equal(await toggle.isChecked(), false);
    await page.close();
    console.log('PASS 设置开关与顶栏同步、翻转不改解说、重开清除上一局变化');
  }
  assert.deepEqual(issues, []);
} finally {
  await browser.close();
}
