#!/usr/bin/env node
/**
 * 联网对弈端到端验证：两位棋手和一位观众，各用独立浏览器上下文。
 *
 * 覆盖大厅和申请、鼠标和触摸走棋、时钟、音效、AI、重连、认输和换边重炮绝杀。
 *
 * 用法：
 *   npm run rooms:serve           # 另一个终端（默认 8083）
 *   npm run web:lan               # 另一个终端（默认 8081）
 *   node scripts/verify-rooms.mjs http://localhost:8081
 *   或在 chess-admin 执行 npm run test:rooms-web，以隔离的游戏账号测试公网房间。
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { checkRoomPreview, checkRoomSockets } from './room-browser-checks.mjs';

const url = process.argv.slice(2).find(arg => /^https?:\/\//.test(arg)) ?? 'http://localhost:8081';
const password = process.env.ROOMS_TEST_PASSWORD;
if (password) checkRoomPreview(url);
const outDir = resolve(process.env.VERIFY_OUT ?? 'screenshots');
mkdirSync(outDir, { recursive: true });

const COLS = 9;
const CELLS = COLS - 1 + 0.72 * 2; // 与 constants.PADDING_RATIO 对齐

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
});

const problems = [];
const pages = [];
const steps = [];
const aiRequests = [];
function step(text) {
  steps.push(text);
  console.log(`  ✓ ${text}`);
}

async function newPage(label) {
  const viewport = label === 'guest' ? { width: 390, height: 844 }
    : label === 'watcher' ? { width: 844, height: 390 } : { width: 1000, height: 1100 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: label === 'guest' });
  await context.addInitScript(() => {
    // Keep copied invitations in the test browser, including on HTTP LAN origins.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.roomInvite = value; } } });
    // Track successful real HTML media playback, including detached Expo audio elements.
    window.roomAudio = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const playback = play.call(this);
      const kind = this.src.match(/\/(move|capture|checkmate|check)\./)?.[1];
      if (kind) playback.then(() => window.roomAudio.push(kind)).catch(() => {});
      return playback;
    };
  });
  await context.addInitScript(addr => localStorage.setItem('xiangqi.rooms.origin', addr),
    password ? 'http://127.0.0.1:8083' : process.env.ROOMS_ORIGIN || `${new URL(url).protocol}//${new URL(url).hostname}:8083`);
  const page = await context.newPage();
  pages.push(page);
  page.setDefaultTimeout(process.env.ROOMS_METRO === '1' ? 45000 : 12000);
  page.on('request', req => {
    const target = new URL(req.url());
    if (!target.pathname.endsWith('/api/search')) return;
    let body = {};
    try { body = req.postDataJSON() ?? {}; } catch { /* only JSON search requests count */ }
    aiRequests.push({ path: target.pathname, timeMs: body.timeMs });
  });
  if (password) {
    page.on('request', req => { if (new URL(req.url()).port === '8083') problems.push('cloud accessed LAN'); });
    checkRoomSockets(page, url, problems);
  }
  page.on('pageerror', error => problems.push(`[${label}] pageerror ${error.message}`));
  page.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error' && !/favicon|Download the React DevTools/i.test(text)) {
      problems.push(`[${label}] console ${text}`);
    }
  });
  return page;
}

const base = url.replace(/\/$/, '');

async function login(page, username) {
  await page.locator('input[name=username]').fill(username);
  await page.locator('input[name=password]').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

async function open(label) {
  const page = await newPage(label);
  const identity = password ? '**/api/v1/rooms/session' : '**/health';
  // Simulate the first connection to an older room server, then use the real endpoint.
  const legacyIdentity = async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const json = await response.json();
    delete json.lobbyVersion;
    await route.fulfill({ response, json });
  };
  if (label === 'host') await page.route(identity, legacyIdentity);
  await page.goto(`${base}/rooms${password ? '' : '/lan'}`, { waitUntil: 'domcontentloaded' });
  if (password) await login(page, label === 'host' ? 'alice' : 'bob');
  await page.getByText('服务已连接').waitFor({ timeout: 25_000 });
  if (label === 'host') {
    await button(page, '重新检测').waitFor();
    assert.equal(await button(page, '刷新房间列表').count(), 0);
    await page.getByRole('button', { name: /^创建房间/ }).click();
    await page.getByText('创建并进入').waitFor();
    assert.equal(await page.getByLabel('允许 AI 测试').count(), 0);
    assert.equal(await page.getByLabel('在房间列表中显示').count(), 0);
    await button(page, '关闭').click();
    await page.getByText('创建并进入').waitFor({ state: 'hidden' });
    await page.unroute(identity, legacyIdentity);
    await button(page, '重新检测').click();
    await button(page, '刷新房间列表').waitFor();
    assert.equal(await button(page, '重新检测').count(), 0);
    step('旧服务保留按号加入，升级后原页面可重新检测并启用大厅');
  }
  if (password) {
    await page.getByText(label === 'host' ? '溪边弈客' : '云中棋友').waitFor();
    assert.equal(await page.getByRole('button', { name: '地址' }).count(), 0);
    await page.screenshot({ path: resolve(outDir, `rooms-${label}-lobby.png`) });
  }
  return page;
}

/** 用实际画布宽度和内边距把交叉点换算到视口。 */
async function pointer(page) {
  const canvas = page.locator('canvas').first();
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('找不到棋盘 canvas');
  const cell = box.width / CELLS;
  const pad = cell * 0.72;
  return (col, row) => ({ x: box.x + pad + col * cell, y: box.y + pad + row * cell });
}

async function move(page, from, to) {
  const at = await pointer(page);
  const a = at(from[0], from[1]);
  await page.mouse.click(a.x, a.y);
  await page.waitForTimeout(120);
  const b = at(to[0], to[1]);
  await page.mouse.click(b.x, b.y);
}

async function drag(page, from, to, touch = false) {
  const at = await pointer(page);
  const a = at(...from);
  const b = at(...to);
  const canvas = page.locator('canvas').first();
  const initial = await canvas.boundingBox();
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
  else { await page.mouse.move(a.x, a.y); await page.mouse.down(); }
  for (let i = 1; i <= 6; i++) {
    const point = { x: a.x + (b.x - a.x) * i / 6, y: a.y + (b.y - a.y) * i / 6 };
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
    else await page.mouse.move(point.x, point.y);
  }
  await page.getByTestId('room-drag-piece').waitFor();
  assert.deepEqual(await canvas.boundingBox(), initial, 'drag should not move the board');
  if (cdp) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else await page.mouse.up();
  await page.getByTestId('room-drag-piece').waitFor({ state: 'hidden' });
}

const sounds = page => page.evaluate(() => window.roomAudio);
const heard = (page, kind) => page.waitForFunction(name => window.roomAudio.at(-1) === name, kind, { timeout: 5000 });
const button = (page, name) => page.getByRole('button', { name, exact: true });

// Headless contexts stay visible even when the other player is in front.
async function switchTab(page, hidden) {
  await page.evaluate(background => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: background ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

const appears = (locator, timeout = 8000) =>
  locator.waitFor({ timeout }).then(() => true).catch(() => false);

try {
  const host = await open('host');
  const guest = await open('guest');
  step('两个客户端连上房间服务');

  // ---- 建房
  await host.getByRole('button', { name: '创建房间' }).click();
  await host.getByText('红方', { exact: true }).click();
  await host.getByRole('radio', { name: '30', exact: true }).nth(1).click();
  await host.getByLabel('允许 AI 测试').click();
  const activation = password && host.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/v1/rooms');
  await host.getByText('创建并进入').click();
  const inviteUrl = activation && (await (await activation).json()).inviteUrl;
  const title = host.getByText(/^房间 \d{6}$/).first();
  await title.waitFor({ timeout: 20_000 });
  const code = (await title.textContent()).replace(/\D/g, '');
  step(`房主建房成功，房间号 ${code}`);
  await host.getByText('AI 测试', { exact: true }).waitFor();
  await host.getByText('AI 引擎', { exact: true }).waitFor();
  await host.getByText('在线 Pikafish', { exact: true }).waitFor();
  await host.getByRole('radio', { name: '1000', exact: true }).waitFor();
  await host.getByRole('radio', { name: '500', exact: true }).click();
  await button(guest, '刷新房间列表').click();
  await guest.getByText(`房间 ${code}`, { exact: true }).waitFor();
  await guest.getByRole('radio', { name: '可执子' }).click();
  await guest.getByText(/每手 30 秒.*AI 测试/).waitFor();
  await guest.screenshot({ path: resolve(outDir, 'rooms-directory.png') });
  step('公开列表展示可申请的房间、时间和 AI 测试标记');

  // ---- 查房 + 申请
  await guest.getByLabel('房间号').fill(code);
  await guest.getByRole('button', { name: '查询', exact: true }).click();
  await guest.getByText(/房主/).first().waitFor({ timeout: 10_000 });
  await guest.getByRole('button', { name: '申请执子' }).click();
  await guest.getByText('已提交申请').waitFor({ timeout: 10_000 });
  step('对手查到房间并申请执子');

  await host.getByText('待处理的申请').waitFor();
  await button(guest, '取消申请并返回大厅').click();
  await guest.getByText('已取消申请').waitFor();
  await host.getByText('待处理的申请').waitFor({ state: 'hidden' });
  await guest.getByText(`房间 ${code}`, { exact: true }).waitFor();
  await guest.getByRole('button', { name: '申请执子' }).click();
  await guest.getByText('已提交申请').waitFor();
  step('撤回按号申请后可直接从房间列表重新申请');

  await button(host, '菜单').click();
  let copiedInvite;
  if (password) {
    await button(host, '复制邀请链接').click();
    await button(host, '邀请链接已复制').waitFor();
    copiedInvite = new URL(await host.evaluate(() => window.roomInvite));
    assert.equal(copiedInvite.origin, new URL(base).origin);
    assert.equal(copiedInvite.pathname, '/rooms/online');
    for (const key of ['roomId', 'code', 'invite']) assert.ok(copiedInvite.searchParams.get(key) === new URL(inviteUrl).searchParams.get(key));
  }
  await button(host, '退出房间').click();
  await button(host, '确认退出').click();
  await host.getByText(`回到房间 ${code}`).waitFor();
  await host.getByText('待处理 1', { exact: true }).waitFor({ timeout: 6000 });
  await switchTab(guest, true);
  // Fetch the queue afresh while the applicant's tab remains hidden. A stale badge cannot pass.
  await host.reload({ waitUntil: 'domcontentloaded' });
  await host.getByText(`回到房间 ${code}`).waitFor();
  await host.getByText('入房申请', { exact: true }).waitFor();
  await host.getByText('待处理 1', { exact: true }).waitFor({ timeout: 6000 });
  const applicant = host.getByText(password ? '云中棋友 申请执子' : /棋友\d{4} 申请执子/);
  await applicant.waitFor();
  await host.screenshot({ path: resolve(outDir, 'rooms-lobby-applications.png') });
  await button(host, '拒绝').click();
  await host.getByText('待处理 0', { exact: true }).waitFor();
  await switchTab(guest, false);
  await guest.getByText('房主拒绝了你的申请').waitFor();
  step('申请人切走标签页，房主回大厅并刷新仍能看到昵称、身份和数量，可直接拒绝');

  await switchTab(host, true);
  await guest.getByText(`房间 ${code}`, { exact: true }).waitFor();
  await button(guest, '申请观战').click();
  await guest.getByText('已提交申请').waitFor();
  await switchTab(guest, true);
  await switchTab(host, false);
  await host.getByText(password ? '云中棋友 申请观战' : /棋友\d{4} 申请观战/).waitFor();
  await switchTab(guest, false);
  await button(guest, '取消申请并返回大厅').click();
  await host.getByText('暂无待处理申请').waitFor();
  assert.equal(await button(host, '同意').count(), 0);
  step('房主留在大厅时公开房间仍能申请，观战申请和撤回实时更新');

  await button(guest, '申请执子').click();
  await guest.getByText('已提交申请').waitFor();
  await switchTab(guest, true);
  await applicant.waitFor();
  await button(host, '同意').click();
  await host.getByText('待处理 0', { exact: true }).waitFor();
  await switchTab(guest, false);
  await guest.getByRole('button', { name: '准备' }).waitFor({ timeout: 10_000 });
  await host.getByText(`回到房间 ${code}`).click();
  await button(host, '准备').waitFor();
  assert.equal(await host.getByText('待处理的申请').count(), 0);
  step('房主直接在大厅同意，对手进入棋手席位，回房后没有重复的申请');

  const start = async () => {
    await button(guest, '准备').click();
    await button(host, '准备').click();
    await button(host, '开始对局').click();
  };
  await start();
  await button(guest, '取消开局').click();
  await host.getByText(/开局已取消/).waitFor();
  await button(guest, '准备').waitFor();
  step('开局倒计时可以取消，双方回到未准备状态');

  // ---- 双方准备 + 开局
  await start();
  await host.locator('canvas').first().waitFor({ timeout: 25_000 });
  await guest.locator('canvas').first().waitFor({ timeout: 25_000 });

  // ---- 谁执红：开局后只有红方看到「轮到你走」
  const red = (await appears(host.getByText('轮到你走'), 15_000)) ? host : guest;
  const black = red === host ? guest : host;
  if (red !== host && !(await appears(guest.getByText('轮到你走'), 10_000))) {
    throw new Error('开局后没有任何一方看到「轮到你走」');
  }
  step(`双方确认同一初始局面并开局，红方 = ${red === host ? '房主' : '对手'}`);

  assert.equal(await button(black, 'AI 走一步').isEnabled(), false);
  assert.equal(await black.getByTestId('room-board-input').count(), 0);
  const timeLabel = red.getByText(/^用时 /);
  const initialTime = await timeLabel.innerText();
  await red.waitForFunction(t => !document.body.innerText.includes(t), initialTime);
  await red.getByText(/剩余 0:(30|2\d)/).waitFor();
  await drag(red, [7, 7], [6, 6]);
  await drag(red, [7, 7], [9, 7]);
  assert.equal(await red.evaluate(() => window.getSelection()?.toString()), '');
  await red.getByText('轮到你走').waitFor();
  assert.deepEqual(await sounds(red), []);
  await drag(red, [7, 7], [4, 7]);
  await black.getByText('第 2 手').waitFor();
  await black.getByText('轮到你走').waitFor();
  await Promise.all([heard(red, 'move'), heard(black, 'move')]);
  assert.deepEqual(await sounds(red), ['move']);
  await black.getByText(/^上手 0:/).waitFor();
  step('计时开始，非法拖动不落子，合法鼠标拖子后双方只播放一次音效');

  // Black's default view is rotated. The cannon at [7,2] moves to [4,2].
  await button(black, '关闭音效').click();
  await drag(black, [1, 7], [4, 7], true);
  await red.getByText('第 3 手').waitFor();
  await red.waitForFunction(() => window.roomAudio.length === 2);
  assert.deepEqual(await sounds(black), ['move']);
  await button(black, '开启音效').click();
  await button(black, '红方在下').click();
  step('黑方翻转视角下触摸拖子成功，棋盘保持固定，静音仅影响本机');
  if (password) {
    await guest.reload();
    await guest.getByText(`回到房间 ${code}`).click();
    await guest.getByText('第 3 手').waitFor();
    await host.getByText('轮到你走').waitFor();
    assert.deepEqual(await sounds(guest), []);
    step('刷新后恢复席位和局面，不重播历史音效');
  }
  await button(guest, '每手用时').click();
  await guest.getByText(/炮2平5/).waitFor();
  await guest.getByText(/炮8平5/).waitFor();
  await guest.waitForTimeout(300);
  await guest.screenshot({ path: resolve(outDir, 'rooms-times.png') });
  await button(guest, '关闭').click();
  await button(guest, '关闭').waitFor({ state: 'hidden' });
  step('逐手用时与棋谱同步');

  await host.screenshot({ path: resolve(outDir, 'rooms-host.png'), fullPage: true });
  await guest.screenshot({ path: resolve(outDir, 'rooms-guest.png'), fullPage: true });
  for (const [width, height] of [[320, 568], [568, 320]]) {
    await guest.emulateMedia({ colorScheme: width === 320 ? 'light' : 'dark' });
    await guest.setViewportSize({ width, height });
    await guest.waitForFunction(() => {
      const board = document.querySelector('canvas')?.getBoundingClientRect();
      return board && board.top >= 0 && board.bottom <= innerHeight && board.left >= 0 && board.right <= innerWidth;
    });
    await guest.waitForTimeout(250);
    for (const item of [guest.locator('canvas').first(), button(guest, '每手用时'), button(guest, 'AI 托管')]) {
      const box = await item.boundingBox();
      assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
        `控件超出 ${width} × ${height} 的可见区域`);
    }
    for (const text of await guest.getByText(/^(房间 \d{6}|上手 \d+:)/).all()) {
      assert.ok(await text.evaluate(node => node.scrollWidth <= node.clientWidth + 1), `房号或上手时间在 ${width}px 被截断`);
    }
    await guest.screenshot({ path: resolve(outDir, `rooms-compact-${width}.png`) });
  }
  await guest.emulateMedia({ colorScheme: 'light' });
  await guest.setViewportSize({ width: 390, height: 844 });
  step('小屏竖向与深色横向布局完整显示棋盘、计时和托管按钮');

  // ---- 聊天
  await black.getByRole('button', { name: /聊天/ }).click();
  await black.getByLabel('聊天内容').fill('这一手走得漂亮 ');
  await black.getByRole('button', { name: '选择表情' }).click();
  await black.getByRole('button', { name: '添加表情 🎉' }).click();
  assert.equal(await black.getByLabel('聊天内容').inputValue(), '这一手走得漂亮 🎉');
  await black.getByRole('button', { name: '发送' }).click();
  await black.mouse.click(10, 10);
  await red.getByRole('button', { name: /聊天/ }).click();
  await red.getByText('这一手走得漂亮 🎉').waitFor({ timeout: 10_000 });
  await red.mouse.click(10, 10);
  step('聊天表情插入并随消息在两端可见');

  // ---- 观战：用房间号直达 /rooms/online
  const watcher = await newPage('watcher');
  await watcher.goto(copiedInvite?.href || `${base}/rooms/lan?code=${code}`, { waitUntil: 'domcontentloaded' });
  if (password) {
    await login(watcher, 'viewer');
    await watcher.waitForURL(/\/rooms\/online\?/);
    assert.equal(new URL(watcher.url()).searchParams.get('invite'), new URL(inviteUrl).searchParams.get('invite'));
  }
  await watcher.getByText('已提交申请').waitFor({ timeout: 15000 });
  await host.getByText('待处理的申请').waitFor({ timeout: 10_000 });
  await host.getByRole('button', { name: '同意' }).click();
  await watcher.locator('canvas').first().waitFor({ timeout: 15_000 });
  await watcher.getByText('第 3 手').waitFor({ timeout: 15_000 });
  assert.equal(await button(watcher, 'AI 走一步').count(), 0);
  assert.equal(await button(watcher, 'AI 托管').count(), 0);
  assert.equal(await watcher.getByTestId('room-board-input').count(), 0);
  assert.deepEqual(await sounds(watcher), []);
  await watcher.screenshot({ path: resolve(outDir, 'rooms-watcher.png'), fullPage: true });
  step('观战者从邀请进入并同步到当前局面');

  await move(red, [4, 7], [4, 3]);
  await Promise.all(pages.map(page => heard(page, 'check')));
  await watcher.getByText('第 4 手').waitFor();
  await button(red, '菜单').click();
  await button(red, '重新同步局面').click();
  await red.waitForTimeout(250);
  assert.deepEqual(await sounds(red), ['move', 'move', 'check']);
  step('点选走棋正常，三方收到将军音效，手动同步不重播');

  await button(black, 'AI 托管').click();
  await button(black, '停止托管').click();
  await black.waitForTimeout(750);
  await black.getByText('轮到你走').waitFor();
  await button(black, 'AI 走一步').click();
  await red.getByText('第 5 手').waitFor();
  await red.getByText(/^AI 上手/).waitFor();
  await button(red, 'AI 托管').click();
  await black.getByText('第 6 手').waitFor();
  await button(black, 'AI 托管').click();
  await black.getByText('第 8 手').waitFor();
  await button(black, '停止托管').click();
  await button(red, '停止托管').click();
  await watcher.getByText('第 8 手').waitFor();
  assert.ok(aiRequests.length > 0, 'web AI must call the online engine');
  assert.ok(aiRequests.every(item => item.path.endsWith('/api/search') && Number.isFinite(item.timeMs) && item.timeMs >= 50 && item.timeMs <= 1000),
    'web AI requests must stay within the 1000 ms cap');
  assert.ok(aiRequests.some(item => item.timeMs === 500), 'selected 500 ms budget reaches the online engine');
  if (password) assert.ok(aiRequests.every(item => item.path === '/pikafish/api/search'), 'web AI uses the online Pikafish endpoint');
  step('AI 可单步、持续托管和取消，观战者只有棋谱与计时');

  // ---- 认输结算
  const archiveResponse = password && red.waitForResponse(res => /\/api\/v1\/rooms\/games\//.test(res.url()));
  await black.getByRole('button', { name: '认输' }).click();
  await black.getByText(/^(胜|负|和棋|对局中断)$/).first().waitFor({ timeout: 15_000 });
  await red.getByText('对局结束').first().waitFor({ timeout: 15_000 });
  await red.getByText('棋谱已存入我的棋谱').waitFor();
  const archive = archiveResponse && await (await archiveResponse).json();
  await red.screenshot({ path: resolve(outDir, 'rooms-result.png'), fullPage: true });
  await button(red, '查看每手用时').click();
  await red.getByText('第 7 手', { exact: true }).waitFor();
  assert.equal(await red.getByText('AI', { exact: true }).count(), 4);
  await button(red, '关闭').click();
  await button(red, '查看结果').click();
  step('认输后双方都收到结算');
  await button(red, '再来一局').click();
  await button(red, '等待对手').waitFor();
  await button(black, '再来一局').click();
  await start();
  await guest.getByText('轮到你走').waitFor();
  await host.getByText('等待对手落子').waitFor();
  assert.equal(await button(host, '停止托管').count(), 0);
  for (const page of [guest, host]) {
    if (await button(page, '红方在下').count()) await button(page, '红方在下').click();
  }
  step('双方换边再战，棋盘、AI 和回合已重置');

  if (password) {
    const lowTime = guest.getByTestId('room-low-time');
    await lowTime.waitFor({ timeout: 26_000 });
    assert.equal(await lowTime.evaluate(node => getComputedStyle(node).pointerEvents), 'none');
    assert.match(await lowTime.textContent(), /^10秒$/);
    await guest.screenshot({ path: resolve(outDir, 'rooms-low-time.png') });
    step('当前手仅剩 10 秒时棋盘中央显示读秒，且不拦截落子');
  }

  // A legal double-cannon mate. No test-only board or WebSocket shortcuts.
  const sequence = ['7747', '0304', '4743', '8384', '1715', '2324', '1545'];
  for (const [i, ply] of sequence.entries()) {
    if (i === sequence.length - 1) {
      await button(watcher, '菜单').click();
      await button(watcher, '复制邀请链接').waitFor();
    }
    const [x, y, u, v] = [...ply].map(Number);
    const player = i % 2 ? host : guest;
    await player.getByText('轮到你走').waitFor();
    await move(player, [x, y], [u, v]);
    if (i === 2) await Promise.all(pages.map(page => heard(page, 'capture')));
  }
  await Promise.all(pages.map(async page => {
    const notice = page.getByRole('img', { name: '绝杀' }).first();
    const result = button(page, '返回大厅');
    await notice.waitFor();
    const begin = Date.now();
    assert.equal(await result.count(), 0);
    await heard(page, 'checkmate');
    await page.waitForTimeout(500);
    assert.equal(await result.count(), 0);
    if (page === host) await page.screenshot({ path: resolve(outDir, 'rooms-mate-effect.png') });
    await result.waitFor();
    assert.ok(Date.now() - begin >= 1200, 'the result appeared before the mate animation completed');
    assert.equal(await notice.count(), 0);
    await page.getByText(page === host ? '负' : page === guest ? '胜' : '红方胜', { exact: true }).waitFor();
    assert.equal((await sounds(page)).filter(name => name === 'checkmate').length, 1);
  }));
  await guest.getByText('棋谱已存入我的棋谱').waitFor();
  await host.screenshot({ path: resolve(outDir, 'rooms-mate-result.png') });
  step('七手重炮绝杀，双方和观众听到吃子与绝杀，动画完整播放后才出现结果');
  await button(watcher, '查看每手用时').click();
  await watcher.getByText('第 7 手', { exact: true }).waitFor();
  assert.equal(await button(watcher, '复制邀请链接').count(), 0);
  await button(watcher, '关闭').click();
  await button(watcher, '查看结果').click();
  await button(watcher, '返回大厅').click();
  await watcher.getByText('你已离开房间').waitFor();
  await button(host, '返回大厅').click();
  await host.getByText(`回到房间 ${code}`).waitFor();
  assert.equal(await guest.getByText('房间已解散').count(), 0);
  await host.getByText(`回到房间 ${code}`).click();
  await host.getByText('对局结束').first().waitFor();
  await host.mouse.click(8, 8);
  await button(host, '菜单').click();
  await button(host, '解散房间').click();
  await button(host, '确认解散').click();
  for (const page of [host, guest]) {
    await page.getByText('房间已解散').waitFor();
    assert.equal(await page.getByText(/回到房间/).count(), 0);
    assert.equal(await page.getByRole('button', { name: '创建房间' }).isEnabled(), true);
  }
  step('房主退出时房间保留并可回到原席位，手动解散后双方返回大厅');
  // Build a separate ordinary room with the fresh guest's default AI setting.
  await guest.getByRole('button', { name: '创建房间' }).click();
  await guest.getByLabel('在房间列表中显示').click();
  await guest.getByText('创建并进入').click();
  const privateTitle = guest.getByText(/^房间 \d{6}$/).first();
  await privateTitle.waitFor();
  const privateCode = (await privateTitle.textContent()).replace(/\D/g, '');
  await guest.getByText(/房间未在大厅展示/).waitFor();
  await button(host, '刷新房间列表').click();
  await host.getByText('暂无符合条件的公开房间').waitFor();
  await host.getByLabel('房间号').fill(privateCode);
  await button(host, '查询').click();
  await button(host, '申请执子').click();
  await button(guest, '同意').click();
  await button(host, '准备').click();
  await button(guest, '准备').click();
  await button(guest, '开始对局').click();
  await host.getByText('第 1 手').waitFor();
  for (const page of [host, guest]) {
    assert.equal(await button(page, 'AI 走一步').count(), 0);
    assert.equal(await button(page, 'AI 托管').count(), 0);
  }
  await button(host, '认输').click();
  await guest.getByText('胜', { exact: true }).waitFor();
  await guest.mouse.click(8, 8);
  await button(guest, '菜单').click();
  await button(guest, '解散房间').click();
  await button(guest, '确认解散').click();
  for (const page of [host, guest]) await page.getByText('房间已解散').waitFor();
  step('未公开的普通房间可按房号加入，双方均无 AI 入口');
  if (archive) {
    assert.deepEqual(archive.aiSteps, [4, 5, 6, 7]);
    const replay = await red.context().newPage();
    pages.push(replay);
    await replay.goto(`${base}/records/online-${archive.gameId}`, { waitUntil: 'domcontentloaded' });
    await replay.getByRole('button', { name: /^第 4 手，黑方，.*有注解/ }).click();
    const tenths = Math.floor(archive.moveTimesMs[3] / 100);
    await replay.getByText(`AI 走棋 · 用时 0:${String(Math.floor(tenths / 10)).padStart(2, '0')}.${tenths % 10}`).first().waitFor();
    await replay.screenshot({ path: resolve(outDir, 'rooms-record.png') });
    await replay.close();
    pages.pop();
    step('退出房间后在棋谱复盘核对 AI 标识和服务端单步耗时');
  }
} catch (error) {
  for (const [index, page] of pages.entries()) {
    console.log(index, await page.locator('body').innerText().catch(() => 'unavailable'));
    await page.screenshot({ path: resolve(outDir, `failed-${index}.png`) }).catch(() => {});
  }
  problems.push(`流程失败：${error instanceof Error ? error.message : String(error)}`);
  console.error(error);
} finally {
  await browser.close();
}

console.log(`\n通过 ${steps.length} 步，问题 ${problems.length} 条`);
for (const item of problems) console.log(`  ! ${item}`);
process.exit(problems.length ? 1 : 0);
