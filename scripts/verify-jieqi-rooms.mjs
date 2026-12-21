// Run from chess-admin with npm run test:rooms-web. The harness supplies three disposable users.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { checkRoomPreview, checkRoomSockets } from './room-browser-checks.mjs';

const base = new URL(process.argv[2]);
checkRoomPreview(base);
const password = process.env.ROOMS_TEST_PASSWORD;
assert.ok(password);
const out = resolve(process.env.VERIFY_OUT ?? 'output/playwright/jieqi-rooms');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
const problems = [];
const pages = [];
const received = new Map();
const button = (p, name) => p.getByRole('button', { name, exact: true });
const text = (p, name) => p.getByText(name, { exact: true });
const square = (p, index) => p.getByTestId(`jieqi-at-${index}`);
const storedGames = p => p.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('jieqi.online.v1.'))
  .map(key => JSON.parse(localStorage.getItem(key))).filter(record => record.moves));
const redPiece = { rook: '车', horse: '马', cannon: '炮', elephant: '相', advisor: '仕', pawn: '兵' };
const shot = async (p, name) => {
  await p.locator('img:visible').evaluateAll(images => Promise.all(images.map(image => image.decode())));
  await p.screenshot({ path: resolve(out, `${name}.png`), animations: 'disabled' });
};
const step = label => console.log(`  ✓ 揭棋 ${label}`);

async function login(name, viewport, path) {
  const page = await browser.newPage({ viewport, hasTouch: name === 'bob', deviceScaleFactor: 1 });
  pages.push(page);
  const captures = [];
  received.set(page, captures);
  page.setDefaultTimeout(process.env.ROOMS_METRO === '1' ? 35000 : 15000);
  checkRoomSockets(page, base, problems);
  page.on('pageerror', err => problems.push(err.message));
  page.on('request', req => {
    const request = new URL(req.url());
    if (request.pathname.endsWith('/api/search')) problems.push('Unexpected Xiangqi search');
    if (request.pathname.startsWith('/api/v1/rooms') && request.searchParams.get('variant') !== 'jieqi') problems.push(request.pathname);
  });
  page.on('websocket', socket => {
    if (!socket.url().includes('/api/v1/rooms/play')) return;
    socket.on('framereceived', ({ payload }) => {
      if (/"(deal|reviewDeal|before|keys|quietPlies|seed)":/.test(String(payload))) problems.push('Private state exposed');
      const message = JSON.parse(String(payload));
      const moves = message.type === 'COMMIT' ? [message] : message.type === 'SYNC' ? message.moves : [];
      for (const move of moves) if (move.step === 1) captures.push(move.reveals.captured);
    });
    socket.on('framesent', ({ payload }) => {
      const input = JSON.parse(String(payload));
      if (input.type === 'MOVE' && ('hash' in input || 'reveals' in input || 'result' in input || 'reason' in input)) problems.push('Client submitted an outcome');
    });
  });
  await page.addInitScript(() => {
    // Keep invitation links inside the isolated browser and leave the system clipboard untouched.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.roomInvite = value; } } });
    window.jieqiAudio = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const audio = play.call(this);
      const name = this.src.match(/\/(move|capture|checkmate|check)\./)?.[1];
      if (name) audio.then(() => window.jieqiAudio.push(name)).catch(() => {});
      return audio;
    };
  });
  await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
  await page.locator('input[name=username]').fill(name);
  await page.locator('input[name=password]').fill(password);
  await button(page, '登录').click();
  return page;
}

async function settle(page) {
  await page.getByTestId('jieqi-reveal').waitFor({ state: 'hidden' });
  await page.getByTestId('jieqi-slide').waitFor({ state: 'hidden' });
  await page.getByTestId('jieqi-rewind').waitFor({ state: 'hidden' });
}

async function drag(page, from, to, touch) {
  const center = async at => {
    const box = await square(page, at).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const start = await center(from), end = await center(to);
  const cdp = touch && await page.context().newCDPSession(page);
  if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  else { await page.mouse.move(start.x, start.y); await page.mouse.down(); }
  for (let i = 1; i <= 6; i++) {
    const x = start.x + (end.x - start.x) * i / 6, y = start.y + (end.y - start.y) * i / 6;
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    else await page.mouse.move(x, y);
  }
  await page.getByTestId('jieqi-drag-piece').waitFor({ timeout: 3500 });
  if (cdp) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await cdp.detach(); }
  else await page.mouse.up();
  await page.getByTestId('jieqi-drag-piece').waitFor({ state: 'hidden' });
}

try {
  const host = await login('alice', { width: 1280, height: 820 }, '/jieqi');
  const identity = '**/api/v1/rooms/session?variant=jieqi';
  await host.route(identity, async route => {
    const response = await route.fetch();
    const legacy = await response.json();
    delete legacy.variant;
    delete legacy.jieqiVersion;
    await route.fulfill({ response, json: legacy });
  });
  await host.getByRole('tab', { name: '联网对弈' }).click();
  await text(host, '揭棋 · 联网对弈').waitFor();
  await text(host, '当前房间服务尚未支持揭棋，请更新后台后重试').waitFor();
  assert.equal(await host.getByRole('button', { name: /^创建房间/ }).isDisabled(), true);
  await host.unroute(identity);
  await button(host, '重试').click();
  await text(host, '服务已连接').waitFor();
  await host.getByRole('button', { name: /^创建房间/ }).click();
  await text(host, '红方').click();
  await host.getByLabel('允许 AI 测试').click();
  const activation = host.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/v1/rooms');
  await button(host, '创建并进入').click();
  const { code, inviteUrl, variant } = await (await activation).json();
  assert.equal(variant, 'jieqi');
  assert.equal(new URL(inviteUrl).pathname, '/jieqi/online');
  await text(host, `揭棋 房间 ${code}`).waitFor();
  await button(host, '准备').waitFor();
  await button(host, '菜单').click();
  await button(host, '复制邀请链接').click();
  await button(host, '邀请链接已复制').waitFor();
  const copied = new URL(await host.evaluate(() => window.roomInvite));
  assert.equal(copied.origin, base.origin);
  assert.equal(copied.pathname, '/jieqi/online');
  for (const key of ['roomId', 'code', 'invite']) assert.ok(copied.searchParams.get(key) === new URL(inviteUrl).searchParams.get(key));
  await button(host, '退出房间').click();
  await button(host, '确认退出').click();
  await text(host, '待处理 0').waitFor();
  const guest = await login('bob', { width: 390, height: 844 }, '/jieqi/online');
  await text(guest, `房间 ${code}`).waitFor();
  await shot(guest, 'mobile-lobby');
  await guest.getByLabel('房间号').fill(code);
  await button(guest, '查询').click();
  await button(guest, '申请执子').click();
  await text(guest, '已提交申请').waitFor();
  await text(host, '待处理 1').waitFor();
  await host.reload({ waitUntil: 'domcontentloaded' });
  await text(host, '云中棋友 申请执子').waitFor();
  await shot(host, 'lobby-application');
  await button(host, '同意').click();
  await text(host, `回到房间 ${code}`).click();
  await button(guest, '准备').click();
  await button(host, '准备').click();
  await button(host, '开始对局').click();
  await text(host, '轮到你走').waitFor();
  await text(guest, '等待对手落子').waitFor();
  await shot(host, 'opening');
  step('登录、建房、大厅审批、双方准备开局');
  await square(host, 54).click();
  await square(host, 45).and(host.locator('[aria-label*="可走"]')).waitFor();
  await square(host, 54).click();
  await drag(host, 64, 56, false);
  await text(host, '轮到你走').waitFor();
  await drag(host, 64, 1, false);
  await guest.getByTestId('jieqi-captured-black').waitFor();
  await settle(guest);
  const getCapture = p => p.getByTestId('jieqi-captured-black').getAttribute('aria-label');
  const back = '红方吃到黑方棋子 1 枚，暗子';
  const checkBack = async p => {
    assert.equal(await getCapture(p), back);
    const image = p.getByTestId('jieqi-captured-black').locator('img');
    assert.equal(await image.getAttribute('src'), await square(p, 2).locator('img').getAttribute('src'));
  };
  const taken = await getCapture(host);
  assert.match(taken, /，暗[车马象士炮卒]$/);
  assert.match(received.get(host)[0], /^(rook|horse|elephant|advisor|cannon|pawn)$/);
  assert.deepEqual(received.get(guest), ['hidden']);
  await checkBack(guest);
  await host.waitForFunction(() => window.jieqiAudio.includes('capture'));
  assert.equal(await guest.getByTestId('jieqi-captured-black').locator('[style*="opacity: 0.5"]').count(), 1);
  await guest.getByText(/^第 1 手 · .*揭.*吃暗子$/).waitFor();
  await shot(host, 'mover-capture');
  await shot(guest, 'mobile-capture');
  const roomTitle = text(guest, `揭棋 房间 ${code}`);
  for (const width of [390, 320, 375]) {
    await guest.setViewportSize({ width, height: 844 });
    await roomTitle.evaluate(el => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await roomTitle.evaluate(el => el.scrollWidth <= el.clientWidth), `房间号在 ${width} 宽度被截断`);
  }
  await guest.setViewportSize({ width: 390, height: 844 });
  await button(guest, '红方在下').click();
  await checkBack(guest);
  await button(guest, '黑方在下').click();
  await button(guest, '每手用时').click();
  await guest.getByText(/^红 · .*吃暗子$/).waitFor();
  await button(guest, '关闭').click();
  await button(guest, '复盘').click();
  await text(guest, '本局回看').waitFor();
  await button(guest, '下一步').click();
  await guest.getByTestId('jieqi-reveal').waitFor();
  await settle(guest);
  await checkBack(guest.getByTestId('jieqi-replay-board'));
  assert.equal(await button(guest, '选择变着').count(), 0);
  assert.equal(await square(guest, 0).isDisabled(), true);
  await button(guest, '着法列表').click();
  await guest.getByRole('dialog').getByRole('button', { name: /^第 1 手 · 红方 · .*吃暗子$/ }).waitFor();
  await button(guest, '关闭').click();
  await shot(guest, 'mobile-live-review');
  await button(guest, '回到对局').click();
  await text(guest, '轮到你走').waitFor();
  await square(guest, 0).tap();
  await square(guest, 1).and(guest.locator('[aria-label*="可吃"]')).waitFor();
  await square(guest, 0).tap();
  await drag(guest, 0, 1, true);
  await host.getByTestId('jieqi-captured-red').waitFor();
  await settle(host);
  assert.match(await host.getByTestId('jieqi-captured-red').getAttribute('aria-label'), /明/);
  assert.equal(await guest.getByTestId('jieqi-captured-red').getAttribute('aria-label'),
    await host.getByTestId('jieqi-captured-red').getAttribute('aria-label'));
  await button(host, '每手用时').click();
  await text(host, '第 2 手').waitFor();
  await shot(host, 'move-times');
  await button(host, '关闭').click();
  step('两端揭子、明暗吃子、黑方翻转触控和每手用时');

  const viewer = await login('viewer', { width: 844, height: 390 }, copied.href);
  await text(viewer, '已提交申请').waitFor();
  await button(host, '同意').click();
  await text(viewer, '观战中').waitFor();
  await checkBack(viewer);
  assert.deepEqual(received.get(viewer), ['hidden']);
  assert.equal(await button(viewer, 'AI 走一步').count(), 0);
  assert.equal(await button(viewer, '认输').count(), 0);
  await shot(viewer, 'landscape-spectator');
  await button(host, '聊天').click();
  await button(host, '选择表情').click();
  await button(host, '添加表情 👍').click();
  await button(host, '发送').click();
  await button(host, '关闭聊天').click();
  await guest.getByRole('button', { name: /^聊天/ }).click();
  await guest.getByText(/溪边弈客：👍/).waitFor();
  await button(guest, '关闭聊天').click();
  await button(viewer, '复盘').click();
  await button(viewer, '最新').click();
  await settle(viewer);
  await checkBack(viewer);
  await shot(viewer, 'landscape-live-review');
  await guest.reload({ waitUntil: 'domcontentloaded' });
  await text(guest, `回到房间 ${code}`).click();
  await text(host, '轮到你走').waitFor();
  await text(guest, '等待对手落子').waitFor();
  await checkBack(guest);
  assert.ok(received.get(guest).length >= 2 && received.get(guest).every(kind => kind === 'hidden'));
  assert.equal(await guest.getByTestId('jieqi-reveal').count(), 0);
  step('邀请链接登录回跳、观战同步、表情聊天和刷新重连');
  await button(host, 'AI 走一步').click();
  await text(guest, '轮到你走').waitFor();
  await guest.getByText(/^AI 上手/).waitFor();
  await text(viewer, '2 / 3').waitFor();
  await checkBack(viewer);
  await settle(guest);
  await button(guest, '认输').click();
  await text(host, '棋谱已存入揭棋复盘').waitFor();
  await text(guest, '棋谱已存入揭棋复盘').waitFor();
  await text(viewer, '棋谱已存入揭棋复盘').waitFor();
  for (const page of pages) {
    const saved = (await storedGames(page)).map(record => [record.version, record.reviewDeal?.length, record.moves[0].reveals.captured]);
    assert.deepEqual(saved, [[2, 30, received.get(host)[0]]]);
  }
  const [original] = await storedGames(guest);
  assert.equal(await text(viewer, '本局回看').count(), 0);
  await shot(guest, 'mobile-result');
  await button(guest, '复盘本局').click();
  await text(guest, '初始局面 · 共 3 手').waitFor();
  await button(guest, '下一步').click();
  await guest.getByTestId('jieqi-reveal').waitFor();
  await guest.getByText(/^第 1 手 · 红方 · .*吃暗[车马象士炮卒]$/).waitFor();
  await settle(guest);
  assert.equal(await getCapture(guest), taken);
  await button(guest, '翻转').click();
  assert.equal(await getCapture(guest), taken);
  await shot(guest, 'mobile-replay');
  await button(guest, '上一步').click();
  await guest.getByTestId('jieqi-rewind').waitFor();
  await settle(guest);
  assert.equal(await guest.getByTestId('jieqi-captured-black').count(), 0);
  await button(guest, '着法列表').click();
  await text(guest, '主线 · 着法列表').waitFor();
  await shot(guest, 'mobile-review-moves');
  await guest.getByRole('button', { name: /^第 1 手 · 红方 · .*吃暗[车马象士炮卒]$/ }).click();
  await guest.getByTestId('jieqi-reveal').waitFor();
  await settle(guest);
  await drag(guest, 25, 88, true);
  await guest.getByTestId('jieqi-reveal').waitFor();
  await settle(guest);
  await guest.getByText(/^第 2 手 · 黑方 · .*吃暗[车马相仕炮兵]$/).waitFor();
  const redCapture = await guest.getByTestId('jieqi-captured-red').getAttribute('aria-label');
  assert.equal(redCapture, `黑方吃到红方棋子 1 枚，暗${redPiece[original.reviewDeal[21]]}`);
  assert.equal(await getCapture(guest), taken);
  await square(guest, 54).tap();
  await square(guest, 45).tap();
  await guest.getByText(/^第 3 手 · 红方 ·/).waitFor();
  await settle(guest);
  await shot(guest, 'mobile-variation');
  await button(guest, '着法列表').click();
  await text(guest, '变着 1 · 着法列表').waitFor();
  await guest.getByRole('button', { name: /^第 2 手 · 黑方 · .*吃暗[车马相仕炮兵]$/ }).click();
  await guest.getByTestId('jieqi-rewind').waitFor();
  await settle(guest);
  await button(guest, '下一步').click();
  await settle(guest);
  await button(guest, '回到主线').click();
  await guest.getByText(/^AI · 用时 /).waitFor();
  await settle(guest);
  await button(guest, '返回房间').click();
  await text(guest, `揭棋 房间 ${code}`).waitFor();
  await button(guest, '复盘').click();
  await button(guest, '选择变着').click();
  await shot(guest, 'mobile-branches');
  await button(guest, '变着 1').click();
  await settle(guest);
  assert.equal(await guest.getByTestId('jieqi-captured-red').getAttribute('aria-label'), redCapture);
  await button(guest, '下一步').click();
  await guest.getByText(/^第 3 手 · 红方 · 兵九进一/).waitFor();
  await button(guest, '返回房间').click();
  await button(guest, '查看结果').click();
  assert.deepEqual(await storedGames(guest), [original]);
  step('对局中只读回看、终局解锁双方暗吃、正反动画、触控变着与重新打开');
  await button(host, '查看每手用时').click();
  await text(host, '第 3 手').waitFor();
  await button(host, '关闭').click();
  await button(host, '菜单').click();
  await button(host, '查看本局棋谱').click();
  await text(host, '初始局面 · 共 3 手').waitFor();
  const replay = host.getByTestId('jieqi-replay-board');
  await replay.waitFor();
  assert.equal(await replay.getByTestId('jieqi-captured-black').count(), 0);
  await button(host, '下一步').click();
  assert.equal(await getCapture(replay), taken);
  await settle(host);
  await button(host, '终局').click();
  await host.getByText(/^第 3 手 · 红方 ·/).waitFor();
  await host.locator('[role="dialog"]').waitFor({ state: 'hidden' });
  await replay.getByTestId('jieqi-captured-red').waitFor();
  await settle(host);
  await shot(host, 'replay');
  await button(host, '自动播放').click();
  await text(host, '初始局面 · 共 3 手').waitFor();
  await host.getByText(/^第 3 手 · 红方 ·/).waitFor();
  await settle(host);
  // The move after resignation is local. Choosing a legal reply on the board creates a new line.
  const blackPieces = replay.locator('[data-testid^="jieqi-at-"][aria-label*="黑方"]');
  const available = replay.locator('[data-testid^="jieqi-at-"][aria-label*="，可"]');
  for (const piece of await blackPieces.all()) {
    await piece.click();
    if (await available.count()) break;
  }
  await available.first().click();
  await host.getByText(/^第 4 手 · 黑方 ·/).waitFor();
  await settle(host);
  await button(host, '回到主线').click();
  await text(host, '3 / 3').waitFor();
  await settle(host);
  await button(host, '返回房间').click();
  step('在线 AI、认输结算和本机逐手复盘');
  await button(host, '查看结果').click();
  await button(host, '再来一局').click();
  await button(guest, '再来一局').click();
  await button(guest, '准备').click();
  await button(host, '准备').click();
  await button(host, '开始对局').click();
  await text(guest, '轮到你走').waitFor();
  await text(host, '等待对手落子').waitFor();
  for (const page of pages) {
    assert.equal(await page.getByTestId('jieqi-captured-black').count(), 0);
    assert.equal(await page.getByTestId('jieqi-captured-red').count(), 0);
  }
  await drag(guest, 64, 1, true);
  await host.getByTestId('jieqi-captured-black').waitFor();
  await settle(host);
  await checkBack(host);
  const rematchBlack = await getCapture(guest);
  await drag(host, 25, 88, false);
  await guest.getByTestId('jieqi-captured-red').waitFor();
  await settle(guest);
  const rematchRed = await host.getByTestId('jieqi-captured-red').getAttribute('aria-label');
  assert.match(rematchBlack, /，暗[车马象士炮卒]$/);
  assert.match(rematchRed, /，暗[车马相仕炮兵]$/);
  for (const page of [guest, viewer]) {
    assert.equal(await page.getByTestId('jieqi-captured-red').getAttribute('aria-label'), '黑方吃到红方棋子 1 枚，暗子');
  }
  await checkBack(viewer);
  await button(host, 'AI 托管').click();
  await square(guest, 54).tap();
  await square(guest, 45).tap();
  await guest.getByText(/^第 4 手 · /).waitFor();
  await button(host, '停止托管').click();
  await text(guest, '轮到你走').waitFor();
  await guest.getByText(/^AI 上手/).waitFor();
  await button(guest, '提和').click();
  await button(host, '接受和棋').click();
  await text(viewer, '双方议和 · 共 4 手').waitFor();
  await text(host, '棋谱已存入揭棋复盘').waitFor();
  await button(viewer, '复盘本局').click();
  await button(viewer, '下一步').click();
  await settle(viewer);
  await button(viewer, '下一步').click();
  await settle(viewer);
  assert.equal(await getCapture(viewer), rematchBlack);
  assert.equal(await viewer.getByTestId('jieqi-captured-red').getAttribute('aria-label'), rematchRed);
  await shot(viewer, 'landscape-both-captures');
  await button(viewer, '返回房间').click();
  await button(host, '查看每手用时').click();
  await button(host, '关闭').click();
  await button(host, '菜单').click();
  await button(host, '解散房间').click();
  await button(host, '确认解散').click();
  await text(guest, '房间已解散').waitFor();
  await text(viewer, '房间已解散').waitFor();
  assert.deepEqual(problems, []);
  await host.goto(new URL('/jieqi', base).href);
  await host.getByRole('tab', { name: '复盘' }).click();
  await text(host, '本机联网棋谱 · 2 局').waitFor();
  await host.getByText('云中棋友 对 溪边弈客', { exact: true }).click();
  await text(host, '初始局面 · 共 4 手').waitFor();
  await button(host, '终局').click();
  await host.getByText(/^AI · 用时 /).waitFor();
  await guest.goto(new URL('/jieqi/review', base).href);
  await text(guest, '本机联网棋谱 · 2 局').waitFor();
  await text(guest, '溪边弈客 对 云中棋友').click();
  await text(guest, '初始局面 · 共 3 手').waitFor();
  await button(guest, '选择变着').click();
  await button(guest, '变着 1').click();
  await settle(guest);
  assert.equal(await guest.getByTestId('jieqi-captured-red').getAttribute('aria-label'), redCapture);
  assert.equal(await getCapture(guest), taken);
  await button(guest, '下一步').click();
  await guest.getByText(/^第 3 手 · 红方 · 兵九进一/).waitFor();
  step('双向暗吃终局公开、认输后续走、离开房间后从本机棋谱恢复变着');
  assert.deepEqual(problems, []);
  step('换边重赛、手机点按、AI 托管、提和、解散和棋谱列表');
} catch (err) {
  for (const [index, page] of pages.entries()) {
    await shot(page, `failure-${index}`).catch(() => {});
    console.error((await page.locator('body').innerText().catch(() => '')).slice(0, 550));
  }
  console.error(problems);
  throw err;
} finally {
  await browser.close();
}
