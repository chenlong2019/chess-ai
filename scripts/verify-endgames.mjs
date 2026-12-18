// Run against a local Expo preview. Each run uses a new browser context.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createLibrary } from '../src/xiangqi/endgame/library.ts';
import pack from '../src/xiangqi/endgame/positions.json' with {type:'json'};
import { PADDING_RATIO } from '../src/xiangqi/constants.ts';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:8081');
assert.ok(['127.0.0.1','localhost','[::1]'].includes(base.hostname),'Use a local preview');
const out = resolve(process.env.VERIFY_OUT ?? resolve(tmpdir(),'chess-endgame-ui'));
mkdirSync(out,{recursive:true});
const library = createLibrary(pack);
const key='xiangqi.endgames.v1.'+pack.sha256;
const browser=await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
page.setDefaultTimeout(8000);
const errors=[], searches=[];
page.on('pageerror',error=>errors.push(error.message));
page.on('console',msg=>{if (msg.type()==='error') errors.push(msg.text());});
page.on('request',req=>{
  if (req.url().endsWith('/api/search') && req.method()==='POST') searches.push(req.postDataJSON());
});
const button=name=>page.getByRole('button',{name,exact:typeof name==='string'});
const click=name=>button(name).click();
const visible=(text,timeout=8000)=>page.getByText(text,{exact:typeof text==='string'}).filter({visible:true}).first().waitFor({timeout});
const shot=async name=>{
  // Wait for the native-web sheet and screen transition to finish before capture.
  await page.waitForTimeout(320);
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow');
  await page.screenshot({path:resolve(out,name+'.png')});
};
const notebook=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
const game=()=>page.evaluate(()=>{const g=JSON.parse(localStorage.getItem('xiangqi.session.v1'));return {...g,body:JSON.parse(g.body)};});
const board=page.getByTestId('endgame-board').filter({visible:true});
const ready=()=>board.locator('canvas').first().waitFor({timeout:30000});
async function move(code,black=false) {
  await ready();
  const {width}=await board.boundingBox();
  const cell=width/(8+2*PADDING_RATIO);
  for (const i of [0,2]) {
    const x=(black?8-Number(code[i]):Number(code[i]))+PADDING_RATIO;
    const y=(black?9-Number(code[i+1]):Number(code[i+1]))+PADDING_RATIO;
    await board.tap({position:{x:cell*x,y:cell*y}});
  }
}
async function openProblem(n) {
  const field=page.getByRole('textbox',{name:'搜索残局'});
  await field.fill(String(n));
  await click(new RegExp(`^第 ${n} 局 ·`));
  await ready();
}
async function restartGame(label) {
  await click('AI 实战'); await click(label); await click('开始新局');
  await button('返回残局练习').waitFor();
}
async function verifySample(pattern) {
  await visible('第 1 手');
  // A cached answer can arrive before the previous sheet has finished closing.
  await button('AI 执红先走').waitFor({state:'hidden'});
  await click('设置');
  await visible(pattern);
  await click('取消');
  await page.getByText('对局设置',{exact:true}).waitFor({state:'hidden'});
}
const report=async()=>{await visible('测试报告',25000);return (await notebook()).lastTest;};
try {
  await page.addInitScript(()=>{
    if (!localStorage.getItem('xiangqi.preferences')) localStorage.setItem('xiangqi.preferences',
      JSON.stringify({moveTimeMs:200,showScore:true,soundEffects:false}));
  });
  await page.goto(base.href,{waitUntil:'domcontentloaded',timeout:90000});
  await button('残局库').waitFor({timeout:90000});
  await click('残局库'); await visible('全部 569 题'); await shot('library');
  await click('精确题'); await visible(new RegExp(`精确题 ${library.verified.length} 题`));
  await click('分类'); await click('马兵'); await visible(/马兵类/); await click('清除筛选');
  await openProblem(42); await shot('practice'); await click('收藏');
  await move('5736'); await visible(/马4进6 · 胜转和/); await button('移出复习').waitFor();
  await click('重新练习'); await move('5776'); await visible(/马4进2 · 保住胜势/); await button('加入复习').waitFor();
  await shot('feedback');
  await click('重新练习'); await move('5745'); await click('按谱续练'); await visible(/已走 2 手/);
  await move('4553'); await visible(/已走 4 手/); await click('看原谱');
  await button(/^棋盘走法 2/).waitFor(); await visible(/精确残局表 · 红方保胜/); await shot('branches');
  await click(/^棋盘走法 2/); await visible(/第 5 \/ 12 手/); await click('从这里实战'); await click('我执黑先走');
  await button('返回残局练习').waitFor();
  const prefix=await game();
  assert.equal(prefix.body.turn,'black'); assert.equal(prefix.settings.flipped,true);
  assert.deepEqual(prefix.body.moves.map(m=>m.slice(1).join('')),['5745','6482','4553','8260','5361']);
  assert.deepEqual(prefix.body.annotations,{}); assert.ok(!prefix.body.variations && !prefix.body.result);
  await click('返回残局练习'); await click('重练'); await click('AI 实战'); await click('AI 执红先走');
  await visible('开始新对局？'); await click('取消'); assert.equal((await game()).id,prefix.id);
  await restartGame('AI 执红先走'); await visible('第 1 手');
  await visible(/在线精确残局表.*保胜.*至吃子或终局 15 手/);
  const direct=(await game()).body.moves;
  assert.equal(direct.length,1);
  assert.equal(library.byKey.get('42').proof.moves[direct[0].slice(1).join('')],1); assert.equal(searches.length,0);
  await shot('local-play'); await click('返回残局练习'); await click('返回题库');
  await page.waitForURL('**/endgames'); await visible('原题已练 1 / 569');
  await page.reload(); await visible('原题已练 1 / 569',30000);
  await click('精确题'); await visible(`精确题已练 1 / ${library.verified.length}`);
  await click('分类'); await click('防守'); await visible(/防守类/);
  await click('全部'); await visible('全部 569 题');
  await click('收藏'); await visible('收藏 1 题');
  await click('清除筛选');
  await openProblem(281);
  const estimates=page.getByText(/教师估分|教师两次均报|教师估计/);
  const requestsBefore=searches.length;
  assert.equal(await estimates.count(),0);
  await move('1545'); await visible(/教师估分（红方视角）.*cp。正分利红，仅供参考/);
  await visible(/至少能守和/); await visible(/能否取胜还未确定/); await shot('teacher-estimate');
  const prev=(await notebook()).progress[library.byKey.get('281').id];
  assert.equal(prev.last.verdict,'unknown'); assert.ok(!prev.review);
  await click('重新练习'); await move('1555'); await visible(/至少能守和/);
  assert.equal(await estimates.count(),0);
  await click('重新练习'); await move('1535'); await visible(/走后必败/); await visible(/另有走法至少能守和/);
  assert.equal(await estimates.count(),0);assert.equal(searches.length,requestsBefore);
  await click('返回题库'); await click('清除筛选');
  // This former estimate is now backed by a verified win strategy. Once
  // certified, no teacher label should survive, even on the original line.
  await openProblem(88);
  await move('7253'); await visible(/保住胜势/); await shot('certified-win');
  assert.equal(await estimates.count(),0);
  await click('重新练习'); await move('4131'); await visible(/胜转和/);
  assert.equal(await estimates.count(),0);assert.equal(searches.length,requestsBefore);
  await click('返回题库'); await click('清除筛选');
  if (process.argv.includes('--cpp')) {
    await openProblem(4); await restartGame('AI 执红先走'); await verifySample(/C\+\+ · 残局库排序/);
    assert.equal(searches.at(-1).endgameHint,2812);
    await click('返回残局练习'); await click('返回题库'); await click('清除筛选');
    await page.goto(new URL('/preferences',base).href);
    const toggle=page.getByRole('switch',{name:'精确残局表与谱着'});
    assert.ok(await toggle.isChecked()); await toggle.click();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('xiangqi.preferences')).localEndgame===false);
    await page.goto(new URL('/endgames/practice?p=42',base).href); await ready();
    const count=searches.length;
    await restartGame('AI 执红先走'); await verifySample(/1\. 红 .*C\+\+.*预算/);
    assert.equal(searches.length,count+1); assert.equal(searches.at(-1).endgameHint,undefined); assert.equal(searches.at(-1).tablebase,undefined);
    assert.equal((await game()).settings.localEndgame,false);
    await page.goto(new URL('/preferences',base).href);
    assert.equal(await toggle.isChecked(),false); await toggle.click();
    await page.getByRole('radio',{name:'红方 JS 引擎'}).click();
    await page.waitForFunction(()=>{const prefs=JSON.parse(localStorage.getItem('xiangqi.preferences'));
      return prefs.localEndgame===true && prefs.redEngine==='js';});
    await page.goto(new URL('/endgames/practice?p=42',base).href); await ready();
    await restartGame('AI 执红先走'); await verifySample(/1\. 红 .*JS.*预算/);
    assert.equal(searches.length,count+1);
    await page.goto(new URL('/endgames',base).href); await visible('全部 569 题');
    console.log('The saved off switch and explicit JS engine both bypass local study moves');
  }
  console.log('Practice, progress, original variations, match history and local AI verified');
  await click('棋力测试'); await click('5 题'); await click('JS'); await shot('test');
  const before=(await notebook()).progress;
  await click('开始测试'); const js=await report();
  assert.equal(js.player,'js'); assert.equal(js.answers.length,5);
  assert.ok(js.answers.every(a=>a.code && ['kept','dropped'].includes(a.verdict)));
  assert.equal(js.answers.filter(a=>a.expected===0).length,1);
  assert.equal(new Set(js.answers.map(a=>library.byId.get(a.id).symmetryKey)).size,5);
  assert.deepEqual((await notebook()).progress,before);
  await shot('report'); await click(/^1\. /); await ready(); await click('返回'); await visible('测试报告'); await click('完成');
  if (process.argv.includes('--cpp')) {
    const start=searches.length;
    await click('C++'); await click('同题重测'); const cpp=await report();
    assert.equal(cpp.player,'cpp'); assert.deepEqual(cpp.answers.map(a=>a.id),js.answers.map(a=>a.id));
    const sent=searches.slice(start);
    assert.equal(sent.length,5);
    assert.ok(sent.every(a=>a.blindTest && !a.book && !a.cloudBook && a.endgameHint===undefined && !a.tablebase && a.threads===1));
    assert.deepEqual((await notebook()).progress,before);
    await visible('同题对比'); await visible('JS 200 毫秒 → C++ 200 毫秒');
    await visible('两次都作答 5 题，其中 5 题可对比胜和。'); await shot('comparison');
    await click('完成');
  }
  await click('自己'); await click('同题重测');
  const first=library.byId.get(js.answers[0].id);
  await ready(); await page.waitForTimeout(180);
  await move(first.proof.best,first.study.turn==='black');
  for(let i=2;i<=5;i++){await visible(`第 ${i} / 5 题`);await click('跳过本题');}
  const human=await report();
  assert.equal(human.player,'human');assert.equal(human.answers[0].verdict,'kept');
  assert.ok(human.answers[0].elapsedMs>=100,'player clock runs while the board is visible');
  assert.equal(human.answers.filter(a=>a.verdict==='skipped').length,4);
  await click('完成'); await click('JS'); await click('5 秒'); await click('开始测试');
  await visible('引擎测试'); await click('停止测试'); await visible('上次测试');
  assert.deepEqual((await notebook()).lastTest,human);
  await page.reload(); await button('查看报告').waitFor({timeout:30000}); await click('查看报告'); await visible(/跳过 4 题/);
  await visible('两次都作答 1 题，其中 1 题可对比胜和。');
  await click('完成'); await click('返回'); await visible('全部 569 题');
  console.log('Blind testing, identical retests, cancellation and report restore verified');
  if (process.env.CBL_ENDGAME_FILE) {
    await click('原谱评注'); const picker=page.waitForEvent('filechooser');
    await click('选择 CBL 文件'); await (await picker).setFiles(process.env.CBL_ENDGAME_FILE);
    await visible(/已匹配 570 篇棋谱/,15000); await click('关闭');
    await page.reload(); await button('原谱评注').waitFor({timeout:30000});
    await openProblem(1); await click('看原谱'); await visible(/【棋库章节】前言/);
    await click('返回'); await page.waitForURL('**/endgames'); await button('原谱评注').waitFor();
    console.log('Local CBL annotations verified after reload');
    const saved=await notebook();
    await page.goto(new URL('/records',base).href); await visible(/还没有棋谱/);
    for(const status of ['已导入 572 局，保留 4 段章节说明','已导入 0 局，已有 572 局，保留 4 段章节说明']) {
      const choice=page.waitForEvent('filechooser'); await click('导入棋谱');
      await (await choice).setFiles(process.env.CBL_ENDGAME_FILE); await click('导入'); await visible(status,15000);
    }
    assert.deepEqual(await notebook(),saved);
    console.log('The personal library imports all 572 games once and leaves the endgame notebook intact');
  }
  await page.goto(new URL('/endgames/practice?p=1.-1.1&filter=verified',base).href);
  await ready();await visible('黑先守和');await page.emulateMedia({colorScheme:'dark'});
  for(const [width,height] of [[320,568],[844,390],[1024,768]]) {
    await page.setViewportSize({width,height}); await page.waitForTimeout(300);
    await ready(); await shot(`dark-${width}`);
    for(const target of [board,button('看原谱'),button('AI 实战'),button('下一题')]) {
      const box=await target.boundingBox();
      assert.ok(box && box.x>=-1 && box.y>=-1 && box.x+box.width<=width+1 && box.y+box.height<=height+1,
        `${width}×${height} ${JSON.stringify(box)}`);
    }
  }
  await move('4150',true); await visible(/守住和棋/); await click('下一题'); await ready();
  assert.notEqual(new URL(page.url()).searchParams.get('p'),'1.-1.1');
  if (!process.argv.includes('--cpp')) assert.equal(searches.length,0);
  assert.deepEqual(errors,[]);
  console.log('Black to move, small phone, landscape and tablet verified. Screenshots:',out);
} catch (e) {
  console.error(page.url(),errors, (await page.locator('body').innerText()).slice(0,850));
  await page.screenshot({path:resolve(out,'error.png')});
  throw e;
} finally { await browser.close(); }
