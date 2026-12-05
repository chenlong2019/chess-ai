#!/usr/bin/env node
/**
 * 并排对比图：把参考照片与渲染截图左右拼接，方便目视比对配色。
 * 用法：node scripts/compare-sides.mjs <图片A> <图片B> [输出路径]
 */
import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';

const [a, b, out = 'screenshots/compare.png'] = process.argv.slice(2);
if (!a || !b) {
  console.error('用法: node scripts/compare-sides.mjs <图片A> <图片B> [输出路径]');
  process.exit(1);
}

const toDataUrl = async (file) => {
  const mime = /\.(jpe?g|jfif)$/i.test(file) ? 'image/jpeg' : 'image/png';
  return `data:${mime};base64,${(await readFile(file)).toString('base64')}`;
};

const html = `<!DOCTYPE html><html><body style="margin:0;background:#666;display:flex;align-items:flex-start;gap:10px;padding:10px;box-sizing:border-box">
<img src="${await toDataUrl(a)}" style="height:720px" alt="A">
<img src="${await toDataUrl(b)}" style="height:720px" alt="B">
</body></html>`;

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1480, height: 780 } });
await page.setContent(html);
await page.waitForTimeout(600);
await page.screenshot({ path: out, fullPage: true });
await browser.close();
console.log(`已保存对比图: ${out}`);
