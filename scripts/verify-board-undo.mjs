// Usage: node scripts/verify-board-undo.mjs http://127.0.0.1:8081
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { COLS, PADDING_RATIO, PIECE_LABEL, ROWS } from '../src/xiangqi/constants.ts';

const url = new URL('/game', process.argv[2] ?? 'http://127.0.0.1:8081');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use a local Expo preview');
// Rebuild the screenshot with its last move (将5平4), then mirror it for 帅五平四.
const setup = '00a0cb000/0020b0000/0000a0900/e00000000/00700000e/000000900/0000d0000/000e60000/006040000/003054300';

// Simulate the native driver sending its final in-flight frames after the board has rolled back.
// Use the real animation callbacks and keep the override inside this isolated browser page.
function deferCancelledFrames() {
  const { requestAnimationFrame: request, cancelAnimationFrame: cancel } = window;
  const pending = new Map(), cancelled = [];
  window.requestAnimationFrame = callback => {
    const id = request(time => { pending.delete(id); callback(time); });
    pending.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = id => {
    cancel(id);
    if (pending.has(id)) cancelled.push({ callback: pending.get(id), at: Date.now(), frame: performance.now() });
    pending.delete(id);
  };
  return () => {
    window.requestAnimationFrame = request;
    window.cancelAnimationFrame = cancel;
    // RN Web samples Date.now() inside its frame. Preserve the displacement at stop time.
    const now = Date.now;
    try {
      for (const {callback, at, frame} of cancelled) {
        Date.now = () => at;
        callback(frame);
      }
    } finally { Date.now = now; }
  };
}

const browser = await chromium.launch({args:['--enable-unsafe-swiftshader']});
try {
  for (const file of [3, 5]) {
    const page = await browser.newPage({viewport:{width:393,height:852}, hasTouch:true, isMobile:true});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const record = {format:'xiangqi-record',version:1,initialTurn:'black',turn:'red',cursor:1,
      setup:file === 3 ? setup : setup.split('/').map(row => [...row].reverse().join('')).join('/'),
      moves:[['black',4,0,file,0]]};
    await page.addInitScript(body => {
      localStorage.setItem('xiangqi.session.v1', JSON.stringify({id:'undo',body,created:true,
        settings:{red:'human',black:'ai',blackEngine:'cpp',soundEffects:false}}));
    }, JSON.stringify(record));
    // Give the same checking reply regardless of engine strength or server availability.
    await page.route('**/api/search', route => route.fulfill({
      headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type'},
      json:{engine:'chess-cpp',move:`${file}7${file}8`,score:0,depth:1},
    }));
    await page.goto(url.href, {waitUntil:'domcontentloaded',timeout:90000});
    const board = page.locator('canvas').first();
    await board.waitFor({timeout:90000});
    const box = await board.boundingBox();
    const cell = box.width / (COLS - 1 + 2 * PADDING_RATIO);
    const button = name => page.getByRole('button', {name,exact:true});
    for (const flipped of [false, true]) {
      if (flipped) await button('翻转棋盘').tap();
      const point = (col, row) => [box.x + cell * (PADDING_RATIO + (flipped ? COLS-1-col : col)),
        box.y + cell * (PADDING_RATIO + (flipped ? ROWS-1-row : row))];
      const tap = (col, row) => page.touchscreen.tap(...point(col,row));
      const expectPiece = async (label, col, row) => {
        const [x,y] = point(col,row);
        const pieces = await page.getByRole('img',{name:label,exact:true}).all();
        const bounds = await Promise.all(pieces.map(piece => piece.boundingBox()));
        assert.ok(bounds.some(b => b && Math.hypot(b.x+b.width/2-x,b.y+b.height/2-y) < 1),
          `${label} displaced from (${col},${row}), flipped=${flipped}, ${JSON.stringify(bounds)}`);
      };
      for (const immediate of [true, false]) {
        const flush = immediate ? await page.evaluateHandle(deferCancelledFrames) : null;
        await tap(4,9);
        await tap(file,9);
        await page.getByText('红方被将军，请应将').waitFor({timeout:5000});
        if (!immediate) {
          await page.waitForTimeout(300);
          await expectPiece(PIECE_LABEL.red.king,file,9);
          await expectPiece(PIECE_LABEL.black.pawn,file,8);
        }
        await button('悔棋').tap();
        await page.getByText('红方走棋').waitFor({timeout:5000});
        if (flush) {
          await flush.evaluate(release => release());
          await flush.dispose();
        }
        await page.waitForTimeout(300);
        await expectPiece(PIECE_LABEL.red.king,4,9);
        await expectPiece(PIECE_LABEL.black.pawn,file,7);
        assert.ok(await button('悔棋').isDisabled());
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS ${file === 3 ? '帅五平六' : '帅五平四'}，进卒将军，悔棋重走`);
  }
} finally {
  await browser.close();
}
