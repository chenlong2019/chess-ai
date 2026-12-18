// Usage: node scripts/verify-board-score.mjs http://127.0.0.1:8081
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { COLS, PADDING_RATIO } from '../src/xiangqi/constants.ts';

const url = new URL('/game', process.argv[2] ?? 'http://127.0.0.1:8081');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use a local Expo preview');
// After 仕六进五, Black mates with 炮7进3. Rotate and swap sides for the opposite result.
const opening = '7747 7062 7967 8070 8979 6364 7975 1022 1927 1216 2625 1666'.split(' ');
const browser = await chromium.launch({args:['--enable-unsafe-swiftshader']});
try {
  for (const human of ['red','black']) {
    const ai = human === 'red' ? 'black' : 'red';
    const winner = ai === 'black' ? '黑方' : '红方', loser = ai === 'black' ? '红方' : '黑方';
    const coords = code => Array.from(code, (digit,i) => human === 'red' ? Number(digit) : (i%2 ? 9 : 8)-Number(digit));
    const moves = opening.map((code,i) => [i%2 ? ai : human, ...coords(code)]);
    const body = JSON.stringify({format:'xiangqi-record',version:1,initialTurn:human,turn:human,cursor:moves.length,moves});
    const page = await browser.newPage({viewport:{width:393,height:852},hasTouch:true,isMobile:true});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(session => localStorage.setItem('xiangqi.session.v1', JSON.stringify(session)), {
      id:'mate', created:true, body, settings:{[human]:'human',[ai]:'ai',[ai+'Engine']:'pikafish',
        analysisEngine:'pikafish',showScore:true,candidatePanel:true,soundEffects:false},
    });
    // Deliver the independent score first, then release the AI move, without a live service.
    const score = Promise.withResolvers(), play = Promise.withResolvers();
    await page.route('**/api/search', async route => {
      const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type'};
      const request = route.request();
      if (request.method()==='OPTIONS') return route.fulfill({headers});
      const {pool, black} = request.postDataJSON();
      const mating = black === (ai === 'black');
      if (mating && pool !== 'analysis') await (pool === 'score' ? score : play).promise;
      const line = mating ? {move:coords('6669').join(''),score:100000,matePlies:1,depth:245}
        : {move:coords('3948').join(''),score:38,depth:16};
      await route.fulfill({headers,json:{...line,threads:1,elapsedMs:20,candidates:[]}});
    });
    await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:90000});
    const board = page.locator('canvas').first();
    await board.waitFor({timeout:90000});
    const button = name => page.getByRole('button',{name,exact:true});
    const text = name => page.getByText(name,{exact:true});
    const signed = human === 'red' ? '+38' : '-38';
    const initial = text(`Pikafish 评估 评分 ${signed} 深度 16 层`);
    await initial.waitFor();
    const {x,y,width} = await board.boundingBox();
    const cell = width/(COLS-1+2*PADDING_RATIO);
    const [fx,fy,tx,ty] = coords('3948');
    for (const [col,row] of [[fx,fy],[tx,ty]]) {
      await page.touchscreen.tap(x+cell*(col+PADDING_RATIO),y+cell*(row+PADDING_RATIO));
    }
    await text(winner+'思考中…').waitFor();
    await text(`Pikafish 上次评估 评分 ${signed} 深度 16 层`).waitFor({timeout:3000});
    score.resolve();
    await text(`Pikafish 评估 评分 ${winner}有杀棋 深度 245 层`).waitFor();
    await text(winner+'候选着法').waitFor();
    play.resolve();
    await text(`${winner}胜 · ${loser}被绝杀`).waitFor();
    await text('第 14 手').waitFor();
    const noAnalysis = async () => assert.doesNotMatch(await page.locator('body').innerText(), /有杀棋|评估|评分|深度|候选着法/);
    await noAnalysis();
    await button('悔棋').tap();
    await text('第 12 手').waitFor();
    await initial.waitFor();
    await text(loser+'候选着法').waitFor();
    // A resignation ends the game without changing the board or side to move.
    await button('菜单').tap();
    await button('认输').tap();
    await button('确认认输').tap();
    await text(`${winner}胜 · ${loser}认输`).waitFor();
    await noAnalysis();
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(`PASS ${winner}绝杀、换手评分视角、悔棋恢复评分及认输清除分析`);
  }
} finally {
  await browser.close();
}
