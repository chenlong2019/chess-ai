#!/usr/bin/env node
/**
 * Candidate panel integration / performance / memory regression test.
 *
 * Prerequisites:
 *   npm run pikafish:serve
 *   npm run web
 *
 * Run:
 *   node scripts/test-candidate-panel-integration.mjs
 *
 * The script writes machine-readable results to output/candidate-panel-test-results.json
 * and screenshots to output/candidate-panel-*.png. It never changes app source.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright-core';

const webUrl = process.env.CANDIDATE_WEB_URL ?? 'http://localhost:8081';
const engineUrl = process.env.CANDIDATE_PIKAFISH_URL ?? 'http://127.0.0.1:8788';
const outDir = resolve(process.env.CANDIDATE_OUT ?? 'output');
await mkdir(outDir, { recursive: true });

const board = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321';
const baseBody = { board, black: false, threads: 1, banned: [], history: [] };
const results = {
  startedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: (await import('node:os')).cpus().length,
    webUrl,
    engineUrl,
  },
  checks: [],
  metrics: {},
};

function record(name, pass, details = {}) {
  results.checks.push({ name, pass: !!pass, ...details });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${details.note ? ' :: ' + details.note : ''}`);
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
}

async function post(body, signal) {
  const started = performance.now();
  const response = await fetch(engineUrl + '/api/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...baseBody, ...body }),
    signal,
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { error: text }; }
  return { status: response.status, json, elapsedMs: performance.now() - started };
}

async function serviceTests() {
  console.log('\n== service integration / performance ==');
  const healthResponse = await fetch(engineUrl + '/health');
  const health = await healthResponse.json();
  results.metrics.health = health;
  record('service health: three ready pools', healthResponse.ok && health.ready === true &&
    ['play', 'analysis', 'score'].every(name => health.pools?.[name]?.ready === true), health);

  const quick = [];
  for (let i = 0; i < 5; i++) {
    const reply = await post({ hints: true, quick: true, multiPv: 12, timeMs: 300, pool: 'analysis' });
    quick.push({ status: reply.status, elapsedMs: reply.elapsedMs, rows: reply.json.candidates?.length ?? 0,
      depth: reply.json.depth, error: reply.json.error });
  }
  results.metrics.quickScan = quick;
  record('quick scan returns candidates within budget envelope', quick.every(item => item.status === 200 && item.rows > 0 && item.elapsedMs < 1200), {
    note: `p50=${percentile(quick.map(x => x.elapsedMs), 0.5).toFixed(1)}ms p95=${percentile(quick.map(x => x.elapsedMs), 0.95).toFixed(1)}ms`,
  });

  const seed = await post({ hints: true, quick: true, multiPv: 12, timeMs: 300, pool: 'analysis' });
  if (seed.status !== 200 || !seed.json.candidates?.length) throw Error('quick scan did not produce candidates');
  const roundStarted = performance.now();
  const deep = [];
  for (const candidate of seed.json.candidates) {
    const reply = await post({ moves: [candidate.move], timeMs: 300, pool: 'analysis' });
    deep.push({ move: candidate.move, status: reply.status, elapsedMs: reply.elapsedMs,
      depth: reply.json.depth, score: reply.json.score, error: reply.json.error });
  }
  const roundMs = performance.now() - roundStarted;
  results.metrics.fullRound = { candidates: seed.json.candidates.length, elapsedMs: roundMs, deep };
  record('full round deep-searches every quick-scan candidate once', deep.length === seed.json.candidates.length &&
    deep.every(item => item.status === 200 && Number.isFinite(item.score) && item.depth > 0), {
    note: `${deep.length} lines in ${roundMs.toFixed(1)}ms`,
  });
  record('full round completes under 8s', roundMs < 8000, { note: `${roundMs.toFixed(1)}ms` });
  record('single-root deepening stays within budget envelope', deep.every(item => item.elapsedMs < 1200), {
    note: `p50=${percentile(deep.map(x => x.elapsedMs), 0.5).toFixed(1)}ms p95=${percentile(deep.map(x => x.elapsedMs), 0.95).toFixed(1)}ms max=${Math.max(...deep.map(x => x.elapsedMs)).toFixed(1)}ms`,
  });

  const concurrent = await Promise.all([
    post({ timeMs: 600, pool: 'play' }),
    post({ timeMs: 600, pool: 'score' }),
    post({ hints: true, quick: true, multiPv: 12, timeMs: 300, pool: 'analysis' }),
  ]);
  results.metrics.concurrentPools = concurrent.map(item => ({ status: item.status, elapsedMs: item.elapsedMs,
    depth: item.json.depth, rows: item.json.candidates?.length ?? 0, cancelled: !!item.json.cancelled, error: item.json.error }));
  record('play / score / analysis pools run concurrently without cancellation', concurrent.every(item => item.status === 200 && !item.json.cancelled && !item.json.error), {
    note: concurrent.map(item => `${item.status}/${item.json.depth ?? '-'}层`).join(' '),
  });

  const abort = new AbortController();
  const abortStarted = performance.now();
  const pending = post({ moves: ['0908'], timeMs: 2000, pool: 'analysis' }, abort.signal).catch(error => ({ aborted: true, error }));
  await new Promise(resolve => setTimeout(resolve, 120));
  abort.abort();
  const aborted = await pending;
  const abortLatency = performance.now() - abortStarted;
  const afterCancel = await post({ hints: true, quick: true, multiPv: 12, timeMs: 300, pool: 'analysis' });
  results.metrics.cancellation = { abortLatencyMs: abortLatency, aborted: !!aborted.aborted,
    nextStatus: afterCancel.status, nextElapsedMs: afterCancel.elapsedMs, nextRows: afterCancel.json.candidates?.length ?? 0 };
  record('abort drains old search and next position is served cleanly', aborted.aborted === true && afterCancel.status === 200 && afterCancel.json.candidates?.length > 0, {
    note: `abort@${abortLatency.toFixed(1)}ms next=${afterCancel.elapsedMs.toFixed(1)}ms`,
  });

  const invalid = await post({ moves: ['not-a-move'], timeMs: 300, pool: 'analysis' });
  record('invalid root move is rejected', invalid.status === 503 && !!invalid.json.error, { note: invalid.json.error });

  const statuses = [...quick, ...deep, ...concurrent].map(item => item.status);
  record('no HTTP 499 responses', !statuses.includes(499));
}

function installAbortInstrumentation() {
  window.__abortStats = { adds: 0, removes: 0, fires: 0, active: 0, maxActive: 0 };
  const wrappers = new WeakMap();
  const originalAdd = AbortSignal.prototype.addEventListener;
  const originalRemove = AbortSignal.prototype.removeEventListener;
  AbortSignal.prototype.addEventListener = function (type, listener, options) {
    if (type !== 'abort' || typeof listener !== 'function') return originalAdd.call(this, type, listener, options);
    let byListener = wrappers.get(this);
    if (!byListener) { byListener = new Map(); wrappers.set(this, byListener); }
    let wrapped = byListener.get(listener);
    if (!wrapped) {
      wrapped = function (event) {
        const stats = window.__abortStats;
        stats.active = Math.max(0, stats.active - 1);
        stats.fires++;
        byListener.delete(listener);
        return listener.call(this, event);
      };
      byListener.set(listener, wrapped);
    }
    const stats = window.__abortStats;
    stats.adds++;
    stats.active++;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    return originalAdd.call(this, type, wrapped, options);
  };
  AbortSignal.prototype.removeEventListener = function (type, listener, options) {
    if (type !== 'abort' || typeof listener !== 'function') return originalRemove.call(this, type, listener, options);
    const byListener = wrappers.get(this);
    const wrapped = byListener?.get(listener);
    if (wrapped) {
      byListener.delete(listener);
      window.__abortStats.removes++;
      window.__abortStats.active = Math.max(0, window.__abortStats.active - 1);
    }
    return originalRemove.call(this, type, wrapped ?? listener, options);
  };
}

async function readCdpMetrics(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(metrics.map(item => [item.name, item.value]));
}

async function uiTests() {
  console.log('\n== browser UI / performance / memory ==');
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
  });
  try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await context.addInitScript(installAbortInstrumentation);
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const analysisRequests = [];
  const responses = [];
  const isPikafishSearch = url => url.endsWith('/pikafish/api/search') || url.includes(':8788/api/search');
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  page.on('request', request => {
    if (isPikafishSearch(request.url()) && request.method() === 'POST') {
      let body;
      try { body = request.postDataJSON(); } catch { body = {}; }
      analysisRequests.push({ at: performance.now(), body });
    }
  });
  page.on('response', response => {
    if (isPikafishSearch(response.url())) {
      responses.push({ status: response.status, at: performance.now(),
        body: response.json().then(json => json).catch(() => null) });
    }
  });

  await page.goto(webUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.getByText('开始对弈').first().click();
  await page.waitForFunction(() => document.querySelectorAll('canvas').length > 0 && /楚河|漢界|汉界/.test(document.body.innerText), null, { timeout: 120000 });
  await page.getByText('设置', { exact: true }).first().click();
  await page.getByRole('radiogroup', { name: '分析引擎' }).getByRole('radio', { name: 'Pikafish' }).click();
  await page.getByRole('radio', { name: '候选着法面板 开' }).click();
  await page.getByRole('radio', { name: '显示评分 关' }).click();
  await page.getByRole('radio', { name: '红方 玩家' }).click();
  await page.getByRole('radio', { name: '黑方 玩家' }).click();
  await page.getByText('确定', { exact: true }).first().click();

  const panel = page.getByText('红方候选着法', { exact: true }).first().locator('../..');
  await panel.waitFor({ timeout: 30000 });
  const snapshots = [];
  const sampleStart = Date.now();
  while (Date.now() - sampleStart < 8000) {
    snapshots.push(await panel.innerText());
    await page.waitForTimeout(120);
  }
  const uniqueSnapshots = [...new Set(snapshots)].filter(Boolean);
  const quickCount = analysisRequests.filter(item => item.body.quick).length;
  const deepCount = analysisRequests.filter(item => item.body.moves?.length).length;
  record('UI quick scan is followed by incremental single-root searches', quickCount >= 1 && deepCount >= 3, {
    note: `quick=${quickCount} deep=${deepCount}`,
  });
  record('candidate panel refreshes incrementally instead of waiting for the full round', uniqueSnapshots.length >= 4, {
    note: `${uniqueSnapshots.length} unique snapshots`,
  });

  const labels = await page.locator('[aria-label*="，评分"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
  const scores = labels.map(label => {
    const match = label.match(/评分 ([+-]?\d+)/);
    return match ? Number(match[1]) : null;
  }).filter(value => value !== null);
  record('displayed red candidates are sorted high-score first', scores.length >= 2 && scores.every((value, index) => index === 0 || scores[index - 1] >= value), {
    note: scores.join(','),
  });
  await page.screenshot({ path: resolve(outDir, 'candidate-panel-functional.png'), fullPage: true });

  // Switch to AI self-play to force frequent position changes and cancellations.
  await page.getByText('设置', { exact: true }).first().click();
  await page.getByRole('radio', { name: '红方 AI 电脑' }).click();
  await page.getByRole('radio', { name: '黑方 AI 电脑' }).click();
  await page.getByRole('radiogroup', { name: '红方 AI 引擎' }).getByRole('radio', { name: 'Pikafish' }).click();
  await page.getByRole('radiogroup', { name: '黑方 AI 引擎' }).getByRole('radio', { name: 'Pikafish' }).click();
  await page.getByText('确定', { exact: true }).first().click();

  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('HeapProfiler.enable');
  await page.waitForTimeout(5000);
  const baseline = await readCdpMetrics(cdp);
  const baselineAbort = await page.evaluate(() => ({ ...window.__abortStats }));
  const stressStart = performance.now();
  await page.waitForTimeout(20000);
  const stressed = await readCdpMetrics(cdp);
  const stressedAbort = await page.evaluate(() => ({ ...window.__abortStats }));

  const quickByFen = new Map();
  let staleDeepRequests = 0;
  for (const request of analysisRequests) {
    if (request.body.quick) quickByFen.set(request.body.board, request.at);
    else if (request.body.moves?.length) {
      const quickAt = quickByFen.get(request.body.board);
      const newerQuick = [...quickByFen.entries()].some(([fen, at]) => fen !== request.body.board && at > (quickAt ?? Infinity));
      if (newerQuick) staleDeepRequests++;
    }
  }
  record('old position deep searches stop after a newer position appears', staleDeepRequests === 0, {
    note: `stale=${staleDeepRequests}`,
  });

  await page.getByRole('button', { name: '首页', exact: true }).first().click();
  await page.waitForTimeout(2500);
  const unmounted = await readCdpMetrics(cdp);
  const unmountedAbort = await page.evaluate(() => ({ ...window.__abortStats }));
  const heapGrowthMiB = (stressed.JSHeapUsedSize - baseline.JSHeapUsedSize) / 1048576;
  const heapAfterUnmountDeltaMiB = (unmounted.JSHeapUsedSize - baseline.JSHeapUsedSize) / 1048576;
  const nodeGrowthPct = baseline.Nodes > 0 ? (unmounted.Nodes - baseline.Nodes) / baseline.Nodes * 100 : 0;
  results.metrics.browserMemory = {
    baseline, stressed, unmounted,
    abort: { baseline: baselineAbort, stressed: stressedAbort, unmounted: unmountedAbort },
    heapGrowthMiB,
    heapAfterUnmountDeltaMiB,
    nodeGrowthPct,
    stressDurationMs: performance.now() - stressStart,
  };
  record('browser JS heap stays bounded during 20s AI self-play stress', heapGrowthMiB < 15, {
    note: `${heapGrowthMiB.toFixed(2)} MiB`,
  });
  record('unmount releases candidate analysis listeners', unmountedAbort.active <= baselineAbort.active + 5, {
    note: `active ${baselineAbort.active} -> ${unmountedAbort.active}`,
  });
  record('unmount returns DOM node count near baseline', nodeGrowthPct < 25, {
    note: `${baseline.Nodes} -> ${unmounted.Nodes} (${nodeGrowthPct.toFixed(1)}%)`,
  });
  record('browser run has no page errors or console errors', pageErrors.length === 0 && consoleErrors.length === 0, {
    note: `page=${pageErrors.length} console=${consoleErrors.length}`,
  });
  if (consoleErrors.length) results.metrics.consoleErrors = consoleErrors;
  if (pageErrors.length) results.metrics.pageErrors = pageErrors;

  const resolvedResponses = await Promise.all(responses.map(async item => ({ status: item.status, at: item.at, body: await item.body })));
  results.metrics.http = {
    analysisRequests: analysisRequests.length,
    quick: analysisRequests.filter(item => item.body.quick).length,
    deep: analysisRequests.filter(item => item.body.moves?.length).length,
    play: analysisRequests.filter(item => item.body.pool === 'play' || (!item.body.pool && !item.body.quick && !item.body.moves?.length && !item.body.hints)).length,
    score: analysisRequests.filter(item => item.body.pool === 'score').length,
    status499: resolvedResponses.filter(item => item.status === 499).length,
    failedRequests,
  };
  record('browser candidate traffic contains no HTTP 499', results.metrics.http.status499 === 0);
  } finally {
    await browser.close();
  }
}

let failed = false;
try {
  await serviceTests();
  await uiTests();
} catch (error) {
  failed = true;
  record('integration harness completed', false, { note: error.stack ?? String(error) });
} finally {
  results.finishedAt = new Date().toISOString();
  results.passed = results.checks.filter(item => item.pass).length;
  results.failed = results.checks.filter(item => !item.pass).length;
  const output = resolve(outDir, 'candidate-panel-test-results.json');
  await writeFile(output, JSON.stringify(results, null, 2));
  console.log(`\n${results.passed} passed, ${results.failed} failed`);
  console.log(`results: ${output}`);
  if (failed || results.failed) process.exitCode = 1;
}
