#!/usr/bin/env node
/**
 * 用 Playwright 对 Web 预览做真实渲染验证（不是只验打包链路）。
 *
 * 检查项：HTTP 状态、console/pageerror/失败请求、canvas 是否创建、
 * 棋子文字是否渲染、页面是否出现 Expo 错误框；并输出截图供人工复核。
 *
 * 用法：
 *   npm run verify:render
 *   node scripts/verify-render.mjs http://localhost:8081/game http://192.168.140.28:8081/game
 *   VERIFY_OUT=./shots node scripts/verify-render.mjs
 *
 * 浏览器：复用本机 ms-playwright 缓存的 chromium-1248（playwright-core 1.64.1）。
 * 换机器时先执行 `npx playwright install chromium`。
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const urls = process.argv.slice(2).filter((arg) => /^https?:\/\//.test(arg));
if (urls.length === 0) urls.push('http://localhost:8081/game');

const outDir = resolve(process.env.VERIFY_OUT ?? 'screenshots');
mkdirSync(outDir, { recursive: true });

// 同时兼容简体与繁体棋子字（项目当前用简体：车/马/将/帅）
const PIECE_CHARS = /^[车車俥马馬傌炮砲象相士仕将將帅帥兵卒]$/u;

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-dev-shm-usage'],
});

const reports = [];

for (const [index, url] of urls.entries()) {
  const tag = `${index + 1}`;
  const logs = [];
  const page = await browser.newPage({
    viewport: { width: 960, height: 1040 },
    deviceScaleFactor: 1,
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      logs.push(`[console.${msg.type()}] ${msg.text()}`);
    }
  });
  page.on('pageerror', (error) => logs.push(`[pageerror] ${error.message}`));
  page.on('requestfailed', (req) =>
    logs.push(`[requestfailed] ${req.url()} :: ${req.failure()?.errorText ?? ''}`),
  );
  page.on('response', (res) => {
    if (res.status() >= 400) logs.push(`[http ${res.status()}] ${res.url()}`);
  });

  let status = null;
  let gotoError = null;
  let canvasCount = 0;
  let canvases = [];
  let pieceTextCount = 0;
  let riverTextFound = false;
  let bodyText = '';
  let screenshotBytes = 0;
  const screenshotPath = resolve(outDir, `board-${tag}.png`);

  try {
    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 90_000,
    });
    status = response?.status() ?? null;

    // 等 React 树挂载：canvas 出现 + 棋子文字层渲染完成（比固定 sleep 可靠）
    await page.waitForFunction(
      () =>
        document.querySelectorAll('canvas').length > 0 &&
        /楚河|漢界|汉界/u.test(document.body.innerText ?? ''),
      null,
      { timeout: 90_000 },
    );
    await page.evaluate(async () => {
      await Promise.all(Array.from(document.images, image=>image.decode()));
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });

    const snapshot = await page.evaluate((pieceReSource) => {
      const re = new RegExp(pieceReSource, 'u');
      const nodes = [...document.querySelectorAll('body *')];
      const pieces = nodes.filter(
        (el) => re.test(el.getAttribute('aria-label') ?? ''),
      ).length;
      const text = document.body.innerText ?? '';
      return {
        canvases: [...document.querySelectorAll('canvas')].map((c) => ({
          width: c.width,
          height: c.height,
          cssWidth: c.clientWidth,
          cssHeight: c.clientHeight,
        })),
        pieces,
        river: /楚河|漢界|汉界/.test(text),
        bodyText: text.slice(0, 600),
        scripts: [...document.scripts].map((s) => s.src).filter(Boolean),
      };
    }, PIECE_CHARS.source);

    canvases = snapshot.canvases;
    canvasCount = canvases.length;
    pieceTextCount = snapshot.pieces;
    riverTextFound = snapshot.river;
    bodyText = snapshot.bodyText;

    const buffer = await page.screenshot({ path: screenshotPath, fullPage: true });
    screenshotBytes = buffer.length;
  } catch (error) {
    gotoError = error instanceof Error ? error.message : String(error);
    // 失败时也截一张，便于看出是白屏还是错误框
    try {
      const buffer = await page.screenshot({ path: screenshotPath, fullPage: true });
      screenshotBytes = buffer.length;
      bodyText = (await page.locator('body').innerText().catch(() => '')) ?? '';
    } catch {
      /* ignore */
    }
  }

  const errors = logs.filter((line) =>
    /pageerror|requestfailed|\[http [45]|\[console\.error\]/.test(line),
  );
  const ok =
    status === 200 &&
    !gotoError &&
    canvasCount > 0 &&
    pieceTextCount >= 32 &&
    riverTextFound &&
    errors.length === 0;

  reports.push({
    url,
    ok,
    status,
    gotoError,
    canvasCount,
    canvases,
    pieceTextCount,
    riverTextFound,
    screenshot: screenshotPath,
    screenshotBytes,
    errors,
    warnings: logs.filter((line) => line.startsWith('[console.warning]')),
    bodyTextPreview: bodyText.slice(0, 300),
  });

  console.log(
    `[${tag}/${urls.length}] ${url} -> ${ok ? 'PASS' : 'FAIL'} ` +
      `(status=${status} canvas=${canvasCount} pieces=${pieceTextCount} river=${riverTextFound} errors=${errors.length})`,
  );
  await page.close();
}

await browser.close();

const reportPath = resolve(outDir, 'verify-report.json');
writeFileSync(reportPath, JSON.stringify(reports, null, 2), 'utf8');
console.log(`\n报告: ${reportPath}`);
if (reports.some((r) => !r.ok)) {
  console.error('\n存在失败项，详情见报告 JSON 的 errors 字段');
  process.exitCode = 1;
}
