#!/usr/bin/env node
/**
 * 联网对弈端到端验证：两个浏览器上下文当作两位棋手，真的走完一局。
 *
 * 覆盖：建房 → 查房 → 申请执子 → 房主同意 → 双方准备 → 开局 → 双方各走一手
 * → 校验两端手数/行棋方一致 → 认输结算。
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

const url = process.argv.slice(2).find(arg => /^https?:\/\//.test(arg)) ?? 'http://localhost:8081';
const password = process.env.ROOMS_TEST_PASSWORD;
if (password) assert.equal(new URL(url).hostname, '127.0.0.1');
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
function step(text) {
  steps.push(text);
  console.log(`  ✓ ${text}`);
}

async function newPage(label) {
  const viewport = label === 'guest' ? { width: 390, height: 844 } : { width: 1000, height: 1100 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addInitScript(addr => localStorage.setItem('xiangqi.rooms.origin', addr),
    password ? 'http://127.0.0.1:8083' : process.env.ROOMS_ORIGIN || `${new URL(url).protocol}//${new URL(url).hostname}:8083`);
  const page = await context.newPage();
  pages.push(page);
  page.setDefaultTimeout(process.env.ROOMS_DEV_PORT ? 45000 : 12000);
  if (password) {
    page.on('request', req => { if (new URL(req.url()).port === '8083') problems.push('cloud accessed LAN'); });
    page.on('websocket', ws => {
      const addr = new URL(ws.url());
      if (process.env.ROOMS_DEV_PORT && addr.port === new URL(url).port && ['/hot', '/message', '/events'].includes(addr.pathname)) return;
      if (addr.pathname !== '/api/v1/rooms/play' || addr.search) problems.push('unexpected socket URL');
      if (addr.port !== (process.env.ROOMS_DEV_PORT || new URL(url).port)) problems.push('unexpected socket port');
    });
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
  await page.goto(`${base}/rooms${password ? '' : '/lan'}`, { waitUntil: 'domcontentloaded' });
  if (password) await login(page, label === 'host' ? 'alice' : 'bob');
  await page.getByText('服务已连接').waitFor({ timeout: 25_000 });
  if (password) {
    await page.getByText(label === 'host' ? '溪边弈客' : '云中棋友').waitFor();
    assert.equal(await page.getByRole('button', { name: '地址' }).count(), 0);
    await page.screenshot({ path: resolve(outDir, `rooms-${label}-lobby.png`) });
  }
  return page;
}

/** 交叉点到页面坐标；棋盘可用宽度 = min(视口, 520)。坐标为 [列, 行]。 */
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

const appears = (locator, timeout = 8000) =>
  locator.waitFor({ timeout }).then(() => true).catch(() => false);

try {
  const host = await open('host');
  const guest = await open('guest');
  step('两个客户端连上房间服务');

  // ---- 建房
  await host.getByRole('button', { name: '创建房间' }).click();
  await host.getByText('红方', { exact: true }).click();
  const activation = password && host.waitForResponse(res => new URL(res.url()).pathname === '/api/v1/rooms');
  await host.getByText('创建并进入').click();
  const inviteUrl = activation && (await (await activation).json()).inviteUrl;
  const title = host.getByText(/^房间 \d{6}$/).first();
  await title.waitFor({ timeout: 20_000 });
  const code = (await title.textContent()).replace(/\D/g, '');
  step(`房主建房成功，房间号 ${code}`);

  // ---- 查房 + 申请
  await guest.getByLabel('房间号').fill(code);
  await guest.getByRole('button', { name: '查询' }).click();
  await guest.getByText(/房主/).first().waitFor({ timeout: 10_000 });
  await guest.getByRole('button', { name: '申请执子' }).click();
  await guest.getByText('已提交申请').waitFor({ timeout: 10_000 });
  step('对手查到房间并申请执子');

  await host.getByText('待处理的申请').waitFor();
  await guest.getByRole('button', { name: '返回大厅' }).click();
  await guest.getByText('已取消申请').waitFor();
  await host.getByText('待处理的申请').waitFor({ state: 'hidden' });
  await guest.getByRole('button', { name: '查询' }).click();
  await guest.getByRole('button', { name: '申请执子' }).click();
  await guest.getByText('已提交申请').waitFor();
  step('撤回申请后房主列表同步更新，可以重新申请');

  // ---- 房主同意
  await host.getByText('待处理的申请').waitFor({ timeout: 10_000 });
  await host.getByRole('button', { name: '同意' }).click();
  await guest.getByRole('button', { name: '准备' }).waitFor({ timeout: 10_000 });
  step('房主同意，对手进入棋手席位');

  const button = (page, name) => page.getByRole('button', { name, exact: true });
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

  // ---- 红方：炮二平五 (列7,行7) → (列4,行7)
  await move(red, [7, 7], [4, 7]);
  await black.getByText('第 2 手').waitFor({ timeout: 15_000 });
  await black.getByText('轮到你走').waitFor({ timeout: 10_000 });
  step('红方落子，双方手数一致（第 2 手），轮到黑方');

  // ---- 黑方翻到红方在下，再走马 8 进 7：(列7,行0) → (列6,行2)
  if (await black.getByRole('button', { name: '红方在下' }).count()) {
    await black.getByRole('button', { name: '红方在下' }).click();
  }
  await move(black, [7, 0], [6, 2]);
  await red.getByText('第 3 手').waitFor({ timeout: 15_000 });
  step('黑方落子，红方同步到第 3 手（两端校验值一致，未出现暂停）');
  if (password) {
    await guest.reload();
    await guest.getByText(`回到房间 ${code}`).click();
    await guest.getByText('第 3 手').waitFor();
    await host.getByText('轮到你走').waitFor();
    await move(host, [1, 9], [2, 7]);
    await guest.getByText('第 4 手').waitFor();
    step('刷新后按游戏账号恢复席位和局面');
  }

  await host.screenshot({ path: resolve(outDir, 'rooms-host.png'), fullPage: true });
  await guest.screenshot({ path: resolve(outDir, 'rooms-guest.png'), fullPage: true });

  // ---- 聊天
  await black.getByRole('button', { name: /聊天/ }).click();
  await black.getByLabel('聊天内容').fill('这一手走得漂亮');
  await black.getByRole('button', { name: '发送' }).click();
  await black.mouse.click(10, 10);
  await red.getByRole('button', { name: /聊天/ }).click();
  await red.getByText('这一手走得漂亮').waitFor({ timeout: 10_000 });
  await red.mouse.click(10, 10);
  step('聊天消息在两端可见');

  // ---- 观战：用房间号直达 /rooms/online
  const watcher = await newPage('watcher');
  await watcher.goto(inviteUrl || `${base}/rooms/lan?code=${code}`, { waitUntil: 'domcontentloaded' });
  if (password) {
    await login(watcher, 'viewer');
    await watcher.waitForURL(/\/rooms\/online\?/);
    assert.equal(new URL(watcher.url()).searchParams.get('invite'), new URL(inviteUrl).searchParams.get('invite'));
  }
  await watcher.getByText('已提交申请').waitFor({ timeout: 15000 });
  await host.getByText('待处理的申请').waitFor({ timeout: 10_000 });
  await host.getByRole('button', { name: '同意' }).click();
  await watcher.locator('canvas').first().waitFor({ timeout: 15_000 });
  await watcher.getByText(password ? '第 4 手' : '第 3 手').waitFor({ timeout: 15_000 });
  await watcher.screenshot({ path: resolve(outDir, 'rooms-watcher.png'), fullPage: true });
  step('观战者从邀请进入并同步到当前局面');

  // ---- 认输结算
  await black.getByRole('button', { name: '认输' }).click();
  await black.getByText(/^(胜|负|和棋|对局中断)$/).first().waitFor({ timeout: 15_000 });
  await red.getByText('对局结束').first().waitFor({ timeout: 15_000 });
  await red.getByText('棋谱已存入我的棋谱').waitFor();
  await red.screenshot({ path: resolve(outDir, 'rooms-result.png'), fullPage: true });
  step('认输后双方都收到结算');
  await button(watcher, '返回大厅').click();
  await watcher.getByText('你已离开房间').waitFor();
  await button(red, '再来一局').click();
  await button(red, '等待对手').waitFor();
  await button(black, '再来一局').click();
  await start();
  await guest.getByText('轮到你走').waitFor();
  await host.getByText('等待对手落子').waitFor();
  await move(guest, [7, 7], [4, 7]);
  await host.getByText('第 2 手').waitFor();
  step('观战者退出，双方换边再战，棋盘和回合已重置');
  await button(host, '认输').click();
  await guest.getByText('棋谱已存入我的棋谱').waitFor();
  await button(host, '返回大厅').click();
  for (const page of [host, guest]) {
    await page.getByText('房间已解散').waitFor();
    assert.equal(await page.getByText(/回到房间/).count(), 0);
    assert.equal(await page.getByRole('button', { name: '创建房间' }).isEnabled(), true);
  }
  step('房主解散后双方返回大厅，可重新建房');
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
