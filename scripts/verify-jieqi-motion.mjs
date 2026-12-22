// Run with a local Expo preview: node scripts/verify-jieqi-motion.mjs http://127.0.0.1:8081
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createGame, saveGame } from '../modules/jieqi-engine/rules.ts';

const url = new URL('/jieqi/local', process.argv[2] ?? 'http://127.0.0.1:8081');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use a local Expo preview');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // A local UI fixture with an ordered deal. No account or backend needed.
  await page.route('**/api/v1/capabilities', route => route.fulfill({ json: { authenticated: true } }));
  await page.addInitScript(raw => {
    if (!localStorage.getItem('jieqi.local.v1')) localStorage.setItem('jieqi.local.v1', raw);
  }, saveGame(createGame(() => 0.999)));
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  const board = page.getByTestId('jieqi-board');
  const square = at => page.getByTestId(`jieqi-at-${at}`);
  const animation = page.getByTestId('jieqi-reveal');
  const sliding = page.getByTestId('jieqi-slide');
  const effect = page.locator('[aria-label="将军"], [aria-label="绝杀"], [aria-label="困毙"]');
  const undo = page.getByRole('button', { name: '悔棋', exact: true });
  const history = page.getByRole('button', { name: '着法列表', exact: true });
  await board.waitFor();
  await page.clock.pauseAt(now + 60000);
  const center = async locator => {
    const r = await locator.boundingBox();
    assert.ok(r, 'Missing piece or intersection');
    return [r.x + r.width / 2, r.y + r.height / 2];
  };
  const tap = async locator => page.touchscreen.tap(...await center(locator));
  async function inspectHistory(count, notation) {
    const sheet = page.getByText('本局着法', { exact: true });
    assert.equal(await sheet.count(), 0, '棋盘外不应常驻着法列表');
    await tap(history);
    await page.clock.runFor(350);
    await sheet.waitFor({ timeout: 3000 });
    assert.ok(await page.getByText(`共 ${count} 手`, { exact: true }).isVisible());
    if (count) {
      const last = page.getByText(String(count), { exact: true });
      await last.scrollIntoViewIfNeeded({ timeout: 3000 });
      assert.ok((await center(last))[1] < page.viewportSize().height, '着法列表应能滚动到最后一手');
    }
    if (notation) assert.ok(await page.getByText(notation, { exact: true }).isVisible());
    await tap(page.getByRole('button', { name: '关闭', exact: true }));
    await page.clock.runFor(350);
    assert.equal(await sheet.count(), 0);
  }
  // 比较交叉点及其上下边缘，避开相邻棋子被选中时的抬起效果。
  const snapshot = async at => {
    const { x, y, width, height } = await square(at).boundingBox();
    return page.screenshot({ clip: { x: x + width * 0.2, y: y - height * 0.1, width: width * 0.6, height: height * 1.2 } });
  };
  const frame = async () => animation.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const [back, front] = Array.from(el.children, child => child.getBoundingClientRect().width / rect.width);
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, back, front };
  });
  async function slide(from, to, captured) {
    const [x, y] = await center(square(from));
    const [tx, ty] = await center(square(to));
    await board.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
    const before = await snapshot(to);
    await tap(square(from));
    const after = await snapshot(to);
    if (captured) assert.ok(before.equals(after), '可吃棋子不应添加标记');
    else assert.ok(!before.equals(after), '空位仍应显示落点');
    await tap(square(to));
    await animation.waitFor({ state: 'attached', timeout: 3000 });
    const start = await frame();
    assert.ok(Math.hypot(start.x - x, start.y - y) < 1, '暗子应从原位出发');
    await page.clock.runFor(112);
    const mid = await frame();
    const distance = Math.hypot(tx - x, ty - y);
    assert.ok(Math.hypot(mid.x - (x + tx) / 2, mid.y - (y + ty) / 2) < distance * 0.25, '缺少移动过程');
    assert.ok(mid.back > 0.99 && mid.front < 0.01, '移动途中应保持背面');
    const target = page.getByTestId('jieqi-capture-target');
    if (captured) {
      const src = await target.locator('img').getAttribute('src');
      assert.ok(src.replace(/\.[a-f0-9]{32}(?=\.png)/, '').includes(captured), '移动途中保留目标的明暗状态');
      const [cx, cy] = await center(target);
      assert.ok(Math.hypot(cx - tx, cy - ty) < 1, '被吃棋子应留在原位');
    } else assert.equal(await target.count(), 0);
    await page.clock.runFor(128);
    const end = await frame();
    assert.ok(Math.hypot(end.x - tx, end.y - ty) < 1, '落点偏移');
    assert.equal(await target.count(), 0);
  }
  async function flip() {
    await animation.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
    await page.clock.runFor(96);
    const back = await frame();
    assert.ok(back.back < 0.99 && back.front === 0, '到达后应先收起背面');
    await page.clock.runFor(128);
    const front = await frame();
    assert.ok(front.back === 0 && front.front > 0, '翻面后应显示明子');
    await page.clock.runFor(160);
    assert.equal(await animation.count(), 0);
  }

  assert.equal(await page.getByRole('button', { name: /^(和棋|认输)$/ }).count(), 0);
  const toolbar = await Promise.all(['翻转棋盘', '悔棋', '着法列表', '重开']
    .map(name => center(page.getByRole('button', { name, exact: true }))));
  assert.ok(toolbar.every(([x, y], i) => y === toolbar[0][1] && (!i || x > toolbar[i - 1][0])), '四个按钮应在同一栏');
  await inspectHistory(0);
  await slide(64, 1, 'black-back.png'); // 红炮跨七格，黑车在同一格回吃。
  await flip();
  await slide(0, 1, 'red-cannon.png');
  await flip();
  assert.doesNotMatch(await page.getByTestId('jieqi-local').innerText(), /车1平2|揭车/, '落子后不在棋盘旁显示上一手');
  await inspectHistory(2, '车1平2 · 揭车 · 吃炮');
  await tap(undo);
  await inspectHistory(1, '炮八进七 · 揭炮 · 吃暗马');
  await tap(undo);
  await page.emulateMedia({ colorScheme: 'dark' });
  await tap(page.getByRole('button', { name: '翻转棋盘' }));
  await slide(82, 65);
  await tap(undo);
  await page.clock.runFor(750);
  assert.equal(await animation.count(), 0);
  assert.equal(await board.locator('[aria-label*="暗子"]').count(), 30);
  assert.ok(await undo.isDisabled());

  let clockTime = now + 60000;
  async function resume(deal, moves) {
    await page.clock.resume();
    await page.evaluate(saved => localStorage.setItem('jieqi.local.v1', JSON.stringify(saved)), { deal, moves });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await board.waitFor();
    assert.equal(await animation.or(sliding).or(effect).count(), 0, '续局不重播上一手');
    clockTime += 60000;
    await page.clock.pauseAt(clockTime);
  }
  async function expectEffect(label) {
    assert.equal(await effect.count(), 1, `应单独播放${label}`);
    assert.equal(await effect.getAttribute('aria-label'), label);
    const [x, y] = await center(board);
    const [ex, ey] = await center(effect);
    assert.ok(Math.hypot(ex - x, ey - y) < 1, '特效应位于棋盘中央');
  }
  async function expectFinish(label, detail) {
    const result = page.getByText(detail, { exact: true });
    await expectEffect(label);
    assert.equal(await result.count(), 0);
    await page.clock.runFor(1152);
    await expectEffect(label);
    assert.equal(await result.count(), 0, '不能提前遮住终局特效');
    await page.clock.runFor(480);
    assert.equal(await effect.count(), 0);
    await result.waitFor({ timeout: 3000 });
    if (label === '困毙') {
      await tap(page.getByRole('button', { name: '查看棋盘', exact: true }));
      await page.clock.runFor(350);
      await inspectHistory(37);
      assert.equal(await page.getByTestId('jieqi-turn').innerText(), '红方胜', '查看着法不能重开终局');
    }
    await tap(undo);
    await page.clock.runFor(1800);
    assert.equal(await result.or(effect).count(), 0, '悔棋后不能重播特效或结果');
  }
  const deal = [
    'pawn', 'pawn', 'cannon', 'rook', 'pawn', 'pawn', 'elephant', 'advisor', 'horse', 'rook', 'elephant', 'horse', 'cannon', 'advisor', 'pawn',
    'advisor', 'advisor', 'elephant', 'pawn', 'rook', 'cannon', 'horse', 'pawn', 'pawn', 'horse', 'pawn', 'pawn', 'cannon', 'rook', 'elephant',
  ];
  await resume(deal, [[58, 49], [3, 13], [70, 7]]);
  await board.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
  const kingBefore = await snapshot(85);
  await slide(31, 40);
  assert.equal(await effect.count(), 0, '暗子未翻开前不能预告将军');
  await flip();
  await expectEffect('将军');
  await page.clock.runFor(320);
  assert.ok(kingBefore.equals(await snapshot(85)), '被将军时将帅周围不应另画红圈');
  assert.equal(await page.getByTestId('jieqi-turn').innerText(), '红方应将');
  // 红炮位于棋盘中央，特效覆盖时也能选中并应将。
  await tap(square(49));
  await tap(square(13));
  assert.equal(await sliding.count(), 1);
  assert.equal(await effect.count(), 0, '应将后旧特效立即消失');
  await page.clock.runFor(256);
  assert.equal(await sliding.count(), 0);
  await slide(2, 22);
  assert.equal(await effect.count(), 0);
  await flip();
  await expectEffect('绝杀');
  await tap(undo);
  await page.clock.runFor(1800);
  assert.equal(await effect.or(page.getByText('查看棋盘', { exact: true })).count(), 0, '动画中悔棋应取消待弹出的胜负框');
  await slide(2, 22);
  await flip();
  await expectFinish('绝杀', '将死 · 共 6 手');

  await page.emulateMedia({ colorScheme: 'light' });
  await resume([
    'rook', 'horse', 'pawn', 'advisor', 'pawn', 'rook', 'pawn', 'horse', 'elephant', 'elephant', 'advisor', 'cannon', 'cannon', 'pawn', 'pawn',
    'rook', 'cannon', 'advisor', 'elephant', 'rook', 'advisor', 'horse', 'elephant', 'pawn', 'pawn', 'horse', 'cannon', 'pawn', 'pawn', 'pawn',
  ], [[70, 7], [31, 40], [84, 76], [40, 44], [7, 8], [44, 89], [64, 1]]);
  await tap(square(89));
  await tap(square(87));
  await page.clock.runFor(112);
  assert.equal(await sliding.count(), 1);
  assert.equal(await effect.count(), 0, '明子移动中不提前显示绝杀');
  await page.clock.runFor(144);
  await expectFinish('绝杀', '将死 · 共 8 手');

  // 从完整发牌合法走到黑方只剩将，红车封住最后一个出口。
  await resume([
    'horse', 'pawn', 'advisor', 'horse', 'pawn', 'cannon', 'advisor', 'pawn', 'rook', 'elephant', 'cannon', 'elephant', 'pawn', 'rook', 'pawn',
    'horse', 'pawn', 'elephant', 'cannon', 'rook', 'pawn', 'pawn', 'rook', 'pawn', 'cannon', 'horse', 'advisor', 'advisor', 'pawn', 'elephant',
  ], [[70, 7], [19, 82], [81, 82], [25, 61], [7, 5], [2, 22], [5, 8], [6, 26], [8, 3], [26, 62], [89, 62], [31, 40],
    [62, 35], [33, 42], [3, 0], [1, 12], [35, 29], [42, 60], [29, 27], [60, 87], [83, 67], [87, 88], [64, 65], [88, 86],
    [85, 86], [61, 77], [86, 77], [40, 49], [58, 49], [22, 30], [27, 30], [12, 21], [30, 21], [4, 13], [54, 45], [13, 4]]);
  await tap(page.getByRole('button', { name: '翻转棋盘' }));
  await tap(square(21));
  await tap(square(12));
  await page.clock.runFor(256);
  await expectFinish('困毙', '困毙 · 共 37 手');
  assert.deepEqual(errors, []);
  console.log('PASS 揭棋底部菜单、着法列表、落点、明暗子吃子、移动翻面、翻转、悔棋、续局、将军应将、绝杀和困毙特效及弹窗顺序');
} finally {
  await browser.close();
}
