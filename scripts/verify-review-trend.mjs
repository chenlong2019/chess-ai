// Usage: node scripts/verify-review-trend.mjs http://127.0.0.1:8081
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const url = new URL('/records', process.argv[2] ?? 'http://127.0.0.1:8081');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use a local Expo preview');
const record = {format:'xiangqi-record', version:1, initialTurn:'red', turn:'black', cursor:3,
  moves:[['red',7,7,4,7],['black',7,0,6,2],['red',7,9,6,7]],
  variations:[{parent:-1, start:1, moves:[['black',0,3,0,4],['red',1,9,2,7],['black',1,0,2,2],['red',0,6,0,5]]},
    {parent:-1, start:1, moves:[['black',1,0,2,2]]},
    {parent:-1, start:3, study:true, moves:[['black',0,3,0,4]]}],
  reviewPosition:{lineIndex:0,ply:5}};
const browser = await chromium.launch({args:['--enable-unsafe-swiftshader']});
try {
  const page = await browser.newPage({viewport:{width:393,height:852}, hasTouch:true, isMobile:true});
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button',{name,exact:true});
  const text = name => page.getByText(name,{exact:true});
  const switchPage = async name => {
    await button('设置').tap();
    await page.getByRole('radio',{name,exact:true}).tap();
  };
  const done = async () => {
    await text('主线 · 分析完成').waitFor();
    await button('停止分析').waitFor({state:'detached'});
  };
  // Let the app initialize its stores in this isolated browser context.
  await page.goto(url.href,{waitUntil:'networkidle',timeout:90000});
  await button('导入棋谱').waitFor({timeout:90000});
  await page.evaluate(game => new Promise((resolve,reject) => {
    const open = indexedDB.open('xiangqi-records',2);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('records','readwrite');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
      tx.objectStore('records').put({id:'trend',saved:Date.now(),title:'中炮对屏风马',plies:3,body:JSON.stringify(game)});
    };
  }),record);

  const requests = [];
  const take = () => requests.splice(0);
  const plies = () => take().map(request => request.ply);
  const nextRequest = () => page.waitForRequest(req => req.url().endsWith('/api/search') && req.method() === 'POST');
  const firstResult = Promise.withResolvers();
  let delay = 30, failAt = null, score = 10;
  await page.route('**/api/search',async route => {
    const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, OPTIONS',
      'Access-Control-Allow-Headers':'content-type'};
    if (route.request().method() === 'OPTIONS') return route.fulfill({headers});
    const data = route.request().postDataJSON();
    requests.push(data);
    const {ply,turn} = data;
    const value = score + ply;
    await firstResult.promise;
    await new Promise(resolve => setTimeout(resolve,delay));
    if (failAt === ply) return route.fulfill({status:503, headers, json:{error:'测试中断'}});
    await route.fulfill({headers,json:{engine:'chess-cpp',move:['7747','7062','7967','0304','0605'][ply],
      depth:8,score:turn==='red'?value:-value,nodes:250,threads:2,elapsedMs:25}});
  });
  const saved = new URL('/records/trend',url);
  await page.goto(saved.href,{waitUntil:'domcontentloaded'});
  await text('兵9进1 · 5 / 5 手').waitFor();
  await Promise.all([nextRequest(),switchPage('局势图')]);
  // Browse while the first result is still outstanding. Each position should run only once.
  await button('上一步').tap();
  await text('2 / 3 手').waitFor();
  await button('下一步').tap();
  await text('3 / 3 手').waitFor();
  firstResult.resolve();
  await done();
  await text('0.3 秒/步').waitFor();
  assert.deepEqual(requests.map(r=>r.ply),[3,0,1,2],'browsing must not restart the initial analysis');
  for (const {ply,timeMs,board,history} of take()) {
    assert.equal(timeMs,300);
    assert.equal(history.length,ply);
    assert.equal(board[4][0],0,'the alternative pawn move is absent');
    if (ply>=2) assert.equal(board[2][6],9,'the main line horse moved');
  }
  assert.ok(await button('下一步').isDisabled(),'no study continuation at the end of the trend');
  await button('跳转').tap();
  for (const name of ['上变','下变']) assert.equal(await button(name).count(),0);
  await button('开局').tap();
  await button('下一步').tap();
  await text('1 / 3 手').waitFor();
  await button('下一步').tap();
  await text('2 / 3 手').waitFor();
  assert.equal(await text('选择变着').count(),0);
  await button('设置').tap();
  assert.equal(await text('选择线路').count(),0);
  await button('棋谱操作').tap();
  await button('着法列表').tap();
  await button('第 2 手，黑方，马8进7').waitFor();
  await button('关闭').tap();
  assert.deepEqual(plies(),[]);
  console.log('PASS 从已存变着进入局势图，棋盘、跳转、列表与请求全部使用主线');

  score=30;
  await button('单步分析').tap();
  await text('红优 32 分').waitFor();
  await button('上一步').tap();
  await text('红优 11 分').waitFor();
  assert.deepEqual(plies(),[2]);
  delay=140;
  await button('整局重新分析').tap();
  await button('停止分析').waitFor();
  await button('下一步').tap();
  await done();
  assert.deepEqual(plies(),[0,1,2,3],'moving the cursor must not restart a scan');
  delay=400;
  const start = async name => Promise.all([nextRequest(),button(name).tap()]);
  await start('整局重新分析');
  await start('整局重新分析');
  await button('停止分析').tap();
  await page.waitForTimeout(480);
  assert.deepEqual(plies(),[0,0]);
  await text('已分析 0/4 个局面').waitFor();
  await button('每步用时').tap();
  await button('1 秒').tap();
  await text('1 秒/步').waitFor();
  assert.equal(await button('停止分析').count(),0,'changing the budget after stopping must leave analysis paused');
  await start('单步分析');
  await text('已分析 1/4 个局面').waitFor();
  assert.deepEqual(take().map(r=>[r.ply,r.timeMs]),[[2,1000]]);
  await button('每步用时').tap();
  await button('0.3 秒').tap();
  await text('已分析 0/4 个局面').waitFor();
  assert.equal(await button('停止分析').count(),0,'a single step must never turn into an automatic scan');
  await start('整局重新分析');
  delay=40;
  await start('单步分析');
  await text('已分析 1/4 个局面').waitFor();
  await button('上一步').tap();
  await page.waitForTimeout(500);
  await text('暂无评分').waitFor();
  assert.deepEqual(plies(),[0,2],'a manual single refresh supersedes a scan and leaves it paused');
  failAt=2;
  await button('整局重新分析').tap();
  await text('第 2 手 · 测试中断').waitFor();
  failAt=null;
  await button('重试').tap();
  await done();
  assert.deepEqual(plies(),[0,1,2,2,3]);
  console.log('PASS 单步只更新当前评分，整局按序重算，移动游标、取消、重启和失败重试');

  await button('设置').tap();
  await button('每步用时 0.3 秒').tap();
  const input = page.getByRole('textbox',{name:'自定义每步用时（秒）'});
  await input.fill('0.049');
  assert.ok(await button('应用').isDisabled());
  await input.fill('0.625');
  await button('应用').tap();
  await text('0.625 秒/步').waitFor();
  await done();
  assert.deepEqual(take().map(r=>r.timeMs),[625,625,625,625]);
  await button('每步用时').tap();
  await button('0.3 秒').tap();
  await text('0.3 秒/步').waitFor();
  await done();
  assert.deepEqual(plies(),[],'returning to a fully analyzed budget keeps its cached scores');
  await button('每步用时').tap();
  await button('0.5 秒').tap();
  await text('0.5 秒/步').waitFor();
  await done();
  assert.deepEqual(take().map(r=>r.timeMs),[500,500,500,500]);
  await page.goto(saved.href+'?view=trend',{waitUntil:'domcontentloaded'});
  await done();
  await text('0.5 秒/步').waitFor();
  assert.deepEqual(take().map(r=>[r.ply,r.timeMs]),[[3,500],[0,500],[1,500],[2,500]]);
  console.log('PASS 每步用时预设、自定义、非法输入、分时缓存、重新打开与直接进入局势图');

  for (const [width,height] of [[320,568],[568,320],[780,520],[1024,768],[812,1056]]) {
    await page.setViewportSize({width,height});
    await page.waitForTimeout(200);
    for (const label of ['单步分析','整局重新分析','每步用时']) {
      const visible = await button(label).evaluate(element => {
        const {x,y,width,height} = element.getBoundingClientRect();
        return [2,height/2,height-2].every(offset => element.contains(document.elementFromPoint(x+width/2,y+offset)));
      });
      assert.ok(visible,`${width}x${height} ${label} must be fully tappable without scrolling`);
    }
    await button('跳转').tap();
    const menu = await button('开局').boundingBox(), footer = await button('跳转').boundingBox();
    assert.ok(menu.y + menu.height <= footer.y);
    await button('跳转').tap();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS 手机、平板横竖屏分析操作和底栏触控范围');
} finally {
  await browser.close();
}
