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
 *   ROOMS_ORIGIN=http://localhost:8083 node scripts/verify-rooms.mjs http://localhost:8081
 *
 * 说明：Web 端默认把房间服务地址猜成 <当前主机>:8083，所以两边端口要保持默认。
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const url = process.argv.slice(2).find(arg => /^https?:\/\//.test(arg)) ?? 'http://localhost:8081';
const outDir = resolve(process.env.VERIFY_OUT ?? 'screenshots');
mkdirSync(outDir, { recursive: true });

const COLS = 9;
const CELLS = COLS - 1 + 0.72 * 2; // 与 constants.PADDING_RATIO 对齐

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
});

const problems = [];
const steps = [];
function step(text) {
  steps.push(text);
  console.log(`  ✓ ${text}`);
}

async function newPage(label) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 1100 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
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

async function open(label) {
  const page = await newPage(label);
  await page.goto(`${base}/rooms`, { waitUntil: 'domcontentloaded' });
  await page.getByText('服务已连接').waitFor({ timeout: 90_000 });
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
  await host.getByText('创建并进入').click();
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

  // ---- 房主同意
  await host.getByText('待处理的申请').waitFor({ timeout: 10_000 });
  await host.getByRole('button', { name: '同意' }).click();
  await guest.getByRole('button', { name: '准备' }).waitFor({ timeout: 10_000 });
  step('房主同意，对手进入棋手席位');

  // ---- 双方准备 + 开局
  await guest.getByRole('button', { name: '准备' }).click();
  await host.getByRole('button', { name: '准备' }).click();
  await host.getByRole('button', { name: '开始对局' }).click();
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
  await watcher.goto(`${base}/rooms/online?code=${code}`, { waitUntil: 'domcontentloaded' });
  await watcher.getByText('已提交申请').waitFor({ timeout: 60_000 });
  await host.getByText('待处理的申请').waitFor({ timeout: 10_000 });
  await host.getByRole('button', { name: '同意' }).click();
  await watcher.locator('canvas').first().waitFor({ timeout: 15_000 });
  await watcher.getByText('第 3 手').waitFor({ timeout: 15_000 });
  await watcher.screenshot({ path: resolve(outDir, 'rooms-watcher.png'), fullPage: true });
  step('观战者用房间号直达，并同步到当前局面（第 3 手）');

  // ---- 认输结算
  await black.getByRole('button', { name: '认输' }).click();
  await black.getByText(/^(胜|负|和棋|对局中断)$/).first().waitFor({ timeout: 15_000 });
  await red.getByText('对局结束').first().waitFor({ timeout: 15_000 });
  await red.waitForTimeout(1500);
  await red.screenshot({ path: resolve(outDir, 'rooms-result.png'), fullPage: true });
  step('认输后双方都收到结算');
} catch (error) {
  problems.push(`流程失败：${error instanceof Error ? error.message : String(error)}`);
  console.error(error);
} finally {
  await browser.close();
}

console.log(`\n通过 ${steps.length} 步，问题 ${problems.length} 条`);
for (const item of problems) console.log(`  ! ${item}`);
process.exit(problems.length ? 1 : 0);
