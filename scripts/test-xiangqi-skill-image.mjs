import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import pngjs from 'pngjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../skills/xiangqi-engine/scripts/xiangqi.mjs', import.meta.url));
const engine = process.env.CHESS_CPP_EXE || fileURLToPath(new URL(
  '../modules/xiangqi-engine/build/release/chess-cpp' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
const native = {skip: !existsSync(engine) && 'Build chess-cpp to run native search checks'};

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), '象棋 PNG '));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}

async function run(dir, args) {
  const {stdout} = await exec(process.execPath, [cli, ...args], {
    cwd:dir, windowsHide:true, env:{...process.env, TMPDIR:dir, TMP:dir, TEMP:dir},
  });
  return JSON.parse(stdout);
}

async function bitmap(dir, filename, args, option = '--out') {
  const result = await run(dir, [...args, option, filename]);
  assert.equal(result.image, resolve(dir, filename));
  return pngjs.PNG.sync.read(await readFile(result.image));
}

test('PNG for a selected record variation matches direct moves and preserves the input and existing output', async t => {
  const dir = await workspace(t);
  const source = JSON.stringify({format:'xiangqi-record', version:1, initialTurn:'red', turn:'red', cursor:0,
    moves:[['red',7,7,4,7],['black',7,0,6,2]],
    variations:[{parent:-1,start:1,moves:[['black',1,0,2,2]]}]});
  await writeFile(join(dir, '带变化.json'), source);
  const args = ['image','--record','带变化.json','--ply','2'];
  const main = await bitmap(dir,'主线.png',args);
  const branch = await bitmap(dir,'变化 图.png',[...args,'--line','1']);
  const direct = await bitmap(dir,'直接走.png',['show','--moves','炮二平五 马2进3'],'--image');
  assert.ok(branch.data.equals(direct.data));
  assert.ok(!branch.data.equals(main.data));
  const original = await readFile(join(dir,'变化 图.png'));
  await assert.rejects(run(dir, [...args,'--out','变化 图.png']));
  assert.ok(original.equals(await readFile(join(dir,'变化 图.png'))));
  assert.equal(await readFile(join(dir,'带变化.json'),'utf8'), source);
});

test('automatic PNG output stays in the temporary directory and a failed game save leaves no orphan image', async t => {
  const dir = await workspace(t);
  const terminal = ['--fen','4k4/4RR3/9/9/9/9/9/9/9/3K5 b - - 0 1'];
  const plotted = await run(dir, ['show',...terminal,'--image']);
  assert.equal(dirname(plotted.image),dir);
  assert.ok(pngjs.PNG.sync.read(await readFile(plotted.image)).width > 0);
  await writeFile(join(dir,'已有棋谱.json'),'原文');
  await assert.rejects(run(dir,['play',...terminal,'--out','已有棋谱.json','--image','应回滚.png']));
  assert.ok(!existsSync(join(dir,'应回滚.png')));
  assert.equal(await readFile(join(dir,'已有棋谱.json'),'utf8'),'原文');
});

function changedPixelsCenter(a, b) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let xSum = 0, ySum = 0, count = 0;
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    const i = 4*(y*a.width + x);
    if (a.data[i] === b.data[i] && a.data[i+1] === b.data[i+1] && a.data[i+2] === b.data[i+2]) continue;
    xSum += x; ySum += y; count++;
  }
  assert.ok(count > 0, 'the pawn changed squares');
  return {x:xSum/count, y:ySum/count};
}

test('flipping mirrors the position of a red pawn on file A', async t => {
  const dir = await workspace(t);
  const from = '3k5/9/9/9/9/9/P8/9/9/5K3 w - - 0 1';
  const to = '3k5/9/9/9/9/P8/9/9/9/5K3 w - - 0 1';
  const images = await Promise.all([false,true].flatMap(flipped => [from,to].map((fen,index) =>
    bitmap(dir, `${flipped}-${index}.png`, ['image','--fen',fen,...(flipped?['--flipped']:[])]))));
  const upright = changedPixelsCenter(images[0], images[1]);
  const flipped = changedPixelsCenter(images[2], images[3]);
  assert.ok(upright.x < images[0].width/2 && flipped.x > images[2].width/2);
  assert.ok(upright.y > flipped.y);
});

function greenInUpperRight({data, width, height}) {
  let count = 0;
  for (let y = 0; y < height/2; y++) for (let x = Math.floor(width/2); x < width; x++) {
    const i = 4*(y*width+x);
    if (data[i+1] > data[i]+40 && data[i+1] > data[i+2]+25) count++;
  }
  return count;
}

test('analysis paints the specified black reply and play outputs the same position as its saved game', native, async t => {
  const dir = await workspace(t);
  const root = ['--moves','炮二平五'];
  const search = ['--depth','2','--time-ms','1200','--threads','1'];
  const plain = await bitmap(dir, '应着前.png', ['image',...root]);
  const analysis = await run(dir, ['analyze',...root,...search,'--only','马8进7','--image','应着分析.png']);
  assert.equal(analysis.search.candidates[0].iccs, 'H9-G7');
  const diagram = pngjs.PNG.sync.read(await readFile(analysis.image));
  assert.ok(greenInUpperRight(diagram) > greenInUpperRight(plain));

  const reply = await run(dir, ['play',...root,...search,'--image','应着后.png','--out','续弈.json']);
  assert.equal(reply.image, resolve(dir,'应着后.png'));
  assert.equal(reply.after.ply, 2);
  const after = pngjs.PNG.sync.read(await readFile(reply.image));
  const reopened = await bitmap(dir, '重开.png', ['image','--record',reply.record]);
  assert.ok(after.data.equals(reopened.data));
  assert.ok(!after.data.equals(plain.data));
});
