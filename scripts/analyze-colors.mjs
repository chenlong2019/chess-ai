#!/usr/bin/env node
/**
 * 颜色校准工具：对图片做像素统计，用于把渲染配色对齐参考照片。
 *
 * 用法：
 *   node scripts/analyze-colors.mjs <图片1>[@x,y,w,h] [图片2 ...]
 *   @x,y,w,h 为可选的像素裁剪区域（只统计该区域）
 *
 * 输出：整体平均、红色像素平均（红字）、暗部平均（线条/黑字）、
 * Top8 量化主色（棋盘底/棋子面等大面积色）。
 * 解码复用 Playwright 的 Chromium，无需额外图像库。
 */
import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';

const specs = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
if (specs.length === 0) {
  console.error('用法: node scripts/analyze-colors.mjs <图片1>[@x,y,w,h] [图片2 ...]');
  process.exit(1);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

for (const spec of specs) {
  const [file, cropSpec] = spec.split('@');
  const crop = cropSpec ? cropSpec.split(',').map(Number) : null;
  const mime = /\.(jpe?g|jfif)$/i.test(file)
    ? 'image/jpeg'
    : /\.(png)$/i.test(file)
      ? 'image/png'
      : 'application/octet-stream';
  const b64 = (await readFile(file)).toString('base64');

  const result = await page.evaluate(
    async ({ b64, mime, crop }) => {
      const img = new Image();
      img.src = `data:${mime};base64,${b64}`;
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('image decode failed'));
      });
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const { data: d } = ctx.getImageData(0, 0, w, h);

      const x0 = crop ? crop[0] : 0;
      const y0 = crop ? crop[1] : 0;
      const x1 = crop ? Math.min(w, crop[0] + crop[2]) : w;
      const y1 = crop ? Math.min(h, crop[1] + crop[3]) : h;

      const hist = new Map();
      let redR = 0, redG = 0, redB = 0, redN = 0;
      let darkR = 0, darkG = 0, darkB = 0, darkN = 0;
      let sumR = 0, sumG = 0, sumB = 0, n = 0;

      for (let y = y0; y < y1; y += 3) {
        for (let x = x0; x < x1; x += 3) {
          const i = (y * w + x) * 4;
          const r = d[i], g = d[i + 1], b = d[i + 2];
          sumR += r; sumG += g; sumB += b; n++;
          const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
          hist.set(key, (hist.get(key) ?? 0) + 1);
          // 红字：R 高且明显偏红
          if (r > 130 && r - g > 60 && r - b > 60) { redR += r; redG += g; redB += b; redN++; }
          // 暗部：线条与黑字
          const mx = Math.max(r, g, b);
          if (mx < 90) { darkR += r; darkG += g; darkB += b; darkN++; }
        }
      }

      const top = [...hist.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([k, c]) => {
          const r = ((k >> 8) & 15) * 16 + 8;
          const g = ((k >> 4) & 15) * 16 + 8;
          const b = (k & 15) * 16 + 8;
          return `rgb(${String(r).padStart(3)} ,${String(g).padStart(3)} ,${String(b).padStart(3)} )  share=${((c / n) * 100).toFixed(1)}%`;
        });

      return {
        size: `${w}x${h}`,
        avg: `rgb(${Math.round(sumR / n)},${Math.round(sumG / n)},${Math.round(sumB / n)})`,
        red: redN > 0 ? `rgb(${Math.round(redR / redN)},${Math.round(redG / redN)},${Math.round(redB / redN)})  n=${redN}` : '(无红像素)',
        dark: darkN > 0 ? `rgb(${Math.round(darkR / darkN)},${Math.round(darkG / darkN)},${Math.round(darkB / darkN)})  n=${darkN}` : '(无暗像素)',
        top,
      };
    },
    { b64, mime, crop },
  );

  console.log(`=== ${spec} (${result.size}) ===`);
  console.log(`整体平均 : ${result.avg}`);
  console.log(`红色像素 : ${result.red}`);
  console.log(`暗部像素 : ${result.dark}`);
  console.log('Top8 主色:');
  for (const line of result.top) console.log(`  ${line}`);
  console.log('');
}

await browser.close();
