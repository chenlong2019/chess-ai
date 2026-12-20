import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const out = fileURLToPath(new URL('../output/playwright/documents/', import.meta.url));
const docs = JSON.parse(await readFile(new URL('../src/documents/generated/library.json', import.meta.url), 'utf8'));
const integration = process.argv.includes('--integration');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
const shot = (page, name) => page.screenshot({ path: `${out}/${name}.png`, animations: 'disabled' });

async function checkWidth(page) {
  const overflow = await page.evaluate(() => {
    const nodes = document.querySelectorAll('[data-testid="docs-center"], [data-testid="docs-reader"], [data-testid="docs-content"], [data-testid="docs-list"], .ac-root');
    return [document.documentElement, ...nodes].map(el => el.scrollWidth - el.clientWidth);
  });
  assert.ok(overflow.every(n => n <= 1), `Unexpected horizontal overflow at ${page.url()}: ${overflow}`);
}

test('public document library, chapter links, favorites and account boundaries', { timeout: 240000 }, async t => {
  await mkdir(out, { recursive: true });
  let base = process.argv.find(arg => arg.startsWith('http://')) ?? 'http://127.0.0.1:8081';
  let password;
  if (integration) {
    process.chdir(fileURLToPath(new URL('../../chess-admin/', import.meta.url)));
    const { preview } = await import('../../chess-admin/test/preview.mjs');
    const { adminCli } = await import('../../chess-admin/test/admin-helpers.mjs');
    ({ origin: base, password } = await preview(t));
    await adminCli('grant-admin', 'alice');
  }
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
  const browser = await chromium.launch({ headless: true });
  const errors = [], api = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, permissions: ['clipboard-write', 'clipboard-read'] });
  const page = await context.newPage();
  page.setDefaultTimeout(integration ? 9000 : 45000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error' && !/favicon/i.test(msg.text())) errors.push(msg.text()); });
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) api.push(req.url()); });
  const list = page.getByTestId('docs-list');
  const content = page.getByTestId('docs-content');
  const search = page.getByTestId('docs-search');
  async function visit(path) { await page.goto(new URL(path, base).href); }
  async function ready() { await list.waitFor(); }
  async function read(id) {
    await page.getByTestId(`doc-${id}`).click();
    await content.waitFor();
    await page.waitForURL(url => url.pathname === `/docs/${id}`);
    await checkWidth(page);
  }
  try {
    await visit('/docs');
    await ready();
    assert.equal(await list.getByRole('link').count(), docs.length);
    await checkWidth(page);
    await shot(page, 'library');
    await button(page, '我的收藏').click();
    await page.getByText('暂无收藏').waitFor();
    await button(page, '查看全部文档').click();
    await tab(page, '系统架构').click();
    assert.equal(await list.getByRole('link').count(), 3);
    await read('scheduler');
    await page.getByTestId('chapter-10').click();
    await content.getByText('10.1 任务管理 API').waitFor();
    await button(page, '下一章').click();
    await content.getByText('11. NestJS 模块设计').waitFor();
    await button(page, '上一章').click();
    await content.getByText('10.1 任务管理 API').waitFor();
    await button(page, '收藏：通用计算任务调度平台总体架构设计').click();
    await button(page, '返回').click();
    await ready();
    assert.equal(await list.getByRole('link').count(), 3, 'preserve the category when returning');
    await page.reload();
    await button(page, '取消收藏：通用计算任务调度平台总体架构设计').waitFor();
    await button(page, '我的收藏').click();
    assert.equal(await list.getByRole('link').count(), 1);
    await button(page, '取消收藏：通用计算任务调度平台总体架构设计').click();
    await button(page, '查看全部文档').click();
    await search.fill('不存在的检索词---');
    await page.getByText('没有找到相关文档').waitFor();
    await button(page, '清空搜索').click();
    await tab(page, 'API 参考').click();
    await search.fill('/api/v1/tasks/{taskId}/attempts');
    await list.getByText('命中第 6 章').waitFor();
    await read('api-scheduler');
    await content.getByRole('heading', { name: '读取尝试历史' }).waitFor();
    await button(page, '复制接口地址').click();
    await content.getByText('已复制').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'GET /api/v1/tasks/{taskId}/attempts');
    await shot(page, 'api');
    await page.reload();
    await content.getByRole('heading', { name: '读取尝试历史' }).waitFor();
    await page.getByTestId('chapter-21').click();
    await content.getByText('模型 · TaskDefinition').waitFor();
    await button(page, '复制代码').click();
    await content.getByText('已复制').waitFor();
    assert.ok(JSON.parse(await page.evaluate(() => navigator.clipboard.readText())).properties.taskType);
    await visit('/docs/missing');
    await button(page, '返回文档中心').click();
    await ready();
    await page.setViewportSize({ width: 375, height: 756 });
    await page.getByText('收藏 0', { exact: true }).waitFor();
    await page.getByRole('link', { name: '接口文档与在线调试' }).waitFor();
    await checkWidth(page);
    assert.ok((await list.boundingBox()).width >= 370, 'phone list takes the full viewport');
    await shot(page, 'mobile-library');
    await read('scheduler');
    await button(page, '打开目录').click();
    await page.getByTestId('chapter-2').waitFor();
    await shot(page, 'mobile-chapters');
    await page.getByTestId('chapter-2').click();
    await content.getByText('2.1 三层逻辑架构').waitFor();
    await checkWidth(page);
    await shot(page, 'mobile-code');
    await visit('/docs/multiplayer');
    await content.waitFor();
    const figure = content.getByTestId('image-room-entry.png');
    await figure.locator('img').evaluate(img => img.decode());
    const before = await figure.boundingBox();
    assert.ok(before.width > 300 && before.width < 375 && Math.abs(before.height / before.width - 1320 / 2020) < 0.01);
    await button(page, '放大查看').first().click();
    await button(page, '适应页面').waitFor();
    assert.ok((await figure.boundingBox()).width > before.width * 2);
    await checkWidth(page);
    await button(page, '适应页面').click();
    assert.equal((await figure.boundingBox()).height, before.height);
    await button(page, '回到顶部').click();
    await shot(page, 'mobile-design');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 320, height: 640 });
    await visit('/docs/api-rooms?section=999');
    await content.getByText('API 契约').waitFor();
    await checkWidth(page);
    await shot(page, 'narrow-table-dark');
    await visit('/docs/server');
    await content.getByRole('link', { name: '后台 V1 开发与迁移方案' }).click();
    await page.waitForURL('**/docs/migration');
    await content.getByText('1. 交付顺序').waitFor();
    assert.deepEqual(api, [], 'reading as a guest must never need the API');
    assert.equal(context.pages().length, 1);
    console.log('Verified public access, filters, search, favorites, chapters, clipboard, related documents and narrow layouts.');
    if (integration) {
      await page.emulateMedia({ colorScheme: 'light' });
      await visit('/profile');
      await page.waitForURL('**/login?**');
      await button(page, '文档中心').click();
      await ready();
      await button(page, '返回').click();
      await page.locator('input[name=username]').fill('bob');
      await page.locator('input[name=password]').fill(password);
      await button(page, '登录').click();
      await page.waitForURL('**/profile');
      await button(page, '文档中心').click();
      await ready();
      await visit('/admin');
      await button(page, '登录后台').waitFor();
      await button(page, '文档中心').click();
      await ready();
      await button(page, '返回').click();
      await page.getByLabel('账号', { exact: true }).fill('alice');
      await page.getByLabel('密码', { exact: true }).fill(password);
      await button(page, '登录后台').click();
      await page.getByRole('navigation', { name: '后台导航' }).waitFor();
      await checkWidth(page);
      await shot(page, 'admin');
      await button(page, '文档中心').click();
      await ready();
      await button(page, '返回').click();
      await button(page, '退出登录').click();
      await button(page, '登录后台').waitFor();
      await visit('/docs/console');
      await content.waitFor();
      await visit('/admin');
      await button(page, '登录后台').waitFor();
      assert.equal(await page.getByRole('navigation', { name: '后台导航' }).count(), 0);
      console.log('Verified game login, profile, admin login, authenticated console and logout with disposable accounts.');
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    process.exitCode = 1;
    console.error('Failure at', page.url(), errors.slice(0, 3));
    await shot(page, 'failure');
    throw error;
  } finally { await browser.close(); }
});
