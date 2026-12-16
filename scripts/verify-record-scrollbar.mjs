// Usage: node scripts/verify-record-scrollbar.mjs http://127.0.0.1:8081
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const url = new URL('/records', process.argv[2] ?? 'http://127.0.0.1:8081');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use a local Expo preview');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport: {width: 393, height: 852}, isMobile: true, hasTouch: true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bar = page.getByTestId('record-scrollbar');
  const tab = name => page.getByRole('tab', {name, exact: true});
  const bounds = () => Promise.all([tab('我的棋谱'), tab('棋谱')].map(item => item.boundingBox()));
  await page.goto(url.href, {waitUntil: 'domcontentloaded', timeout: 90000});
  await page.getByText(/还没有棋谱/).waitFor({timeout: 90000});
  assert.equal(await bar.count(), 0);

  // This isolated context has its own empty library. Only the list summaries are needed.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('xiangqi-records');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['folders', 'summaries'], 'readwrite');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.objectStore('folders').put({id: 'folder', name: '测试目录'});
      for (let i = 1; i <= 650; i++) {
        const title = `第 ${i} 局` + (i > 70 ? ' · 全国象棋个人锦标赛 · 中炮进三兵对屏风马' : '');
        tx.objectStore('summaries').put({id: String(i), folderId: '', title, plies: 5,
          saved: 1000 - i, result: i === 1 ? '和棋' : '胜利'});
      }
    };
  }));
  await page.reload({waitUntil: 'domcontentloaded'});
  await page.getByText('测试目录', {exact: true}).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="record-scrollbar"]')?.previousElementSibling.scrollHeight > 65000);
  const pinned = await bounds();
  const track = await bar.boundingBox();
  assert.ok(track.y >= pinned[0].y + pinned[0].height && track.y + track.height <= pinned[1].y);
  const x = track.x + track.width / 2;
  const bottom = track.y + track.height - 2;
  // On touch screens a tap near the right edge must not open an adjacent record.
  await page.touchscreen.tap(x, bottom);
  await page.waitForFunction(() => {
    const list = document.querySelector('[data-testid="record-scrollbar"]')?.previousElementSibling;
    return list?.innerText.includes('第 650 局') && Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) <= 1;
  });
  assert.equal(new URL(page.url()).pathname, '/records');
  assert.deepEqual(await bounds(), pinned);
  assert.ok(await page.getByRole('button', {name: '删除', exact: true}).count() < 300, 'still virtualized');

  await page.mouse.move(x, bottom - 10);
  await page.mouse.down();
  await page.mouse.move(x - 24, track.y, {steps: 12});
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[data-testid="record-scrollbar"]')?.previousElementSibling.scrollTop === 0);
  await page.getByRole('radio', {name: '和棋'}).tap();
  await bar.waitFor({state: 'detached'});
  await page.getByText('第 1 局', {exact: true}).waitFor();
  assert.deepEqual(errors, []);
  console.log('Record scrollbar passed: edge tap, 650 mixed-height rows, drag, fixed tabs, empty and filtered lists.');
} finally {
  await browser.close();
}
