import {randomUUID} from 'node:crypto';
import {open, unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {inspectPosition, lastPlayedMove, loadPosition, playMove, toGameRecord} from './position.mjs';
import {analyzePosition} from './search.mjs';

const help = `中国象棋 C++ 引擎
  show      查看局面、行棋方和终局裁决
  image     输出当前局面的 PNG；--out FILE 指定图片路径
  legal     列出合法着法（中文、ICCS）
  analyze   搜索推荐着，或用 --only 分析指定着法
  play      走出引擎的一手，返回可供下一轮使用的 record 路径

起局默认标准开局，也可用 --fen "FEN" 或 --record FILE（ICCS PGN / 项目 JSON）。
--line N  0 为主线，1 为第一条变着；--ply N 为从起局算起已走的半回合数。
--moves "炮二平五 马8进7"  在该位置顺序试走，可混用 ICCS，例如 H2-E2。
搜索选项：--time-ms 5000  --depth 32  --threads 1  --nnue FILE
analyze：--top N 或 --only "炮二平五"
play：--out FILE 保存到指定新文件，默认写入系统临时目录。
show、analyze、play 加 --image 同时生成 PNG，可用 --image FILE 指定文件。
图片默认红方在下；--flipped 改为黑方在下。分析图显示本次搜索的候选着。
`;

function integer(value, label, min) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min) {
    throw Error(`${label} 需要不小于 ${min} 的整数`);
  }
  return Number(value);
}

function summary(position) {
  const {fen, turn, ply, check, terminal, historyScope, quietPlies} = position;
  return {fen, turn, ply, check, terminal, historyScope, quietPlies};
}

const glyphs = '·俥傌相仕帥炮兵車馬象士將砲卒';
function describeMove(before, next) {
  const [, , file, rank] = [...next.move.code].map(Number);
  const piece = before.board[rank][file];
  return {...next.move, captured:piece ? glyphs[piece] : null};
}

function boardRows(board) {
  return ['   A B C D E F G H I', ...board.map((row, i) => (9-i)+'  '+row.map(p=>glyphs[p]).join(' '))];
}

function outputPath(output, extension) {
  return output ? resolve(output) : join(tmpdir(), 'xiangqi-' + randomUUID() + extension);
}

async function writeNew(path, body) {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(body);
    await file.close();
  } catch (error) {
    await file.close().catch(() => {});
    await unlink(path);
    throw error;
  }
}

async function withOutputs(result, state, position, {image, flipped, record, candidates = []}) {
  const files = [];
  if (image) {
    // Text commands can run without loading CanvasKit, fonts or image assets.
    const {renderBoardPng} = await import('./board-image.mjs');
    const png = await renderBoardPng({...position, lastMove:lastPlayedMove(state), candidates, flipped});
    files.push([image, png]);
  }
  if (record) files.push([record, JSON.stringify(toGameRecord(state)) + '\n']);
  const created = [];
  try {
    for (const [path, body] of files) {
      await writeNew(path, body);
      created.push(path);
    }
  } catch (error) {
    // When both files were requested, a failed second write rolls back the first.
    await Promise.all(created.map(path => unlink(path)));
    throw error;
  }
  return {...result, ...(record && {record}), ...(image && {image})};
}

async function run([command, ...args]) {
  if (!command || ['help', '--help', '-h'].includes(command) || args.includes('--help')) return help;
  if (!['show', 'image', 'legal', 'analyze', 'play'].includes(command)) throw Error('未知命令；运行 --help 查看用法');
  const shared = ['fen', 'record', 'line', 'ply', 'moves'];
  const searching = command === 'analyze' || command === 'play';
  if (searching) shared.push('time-ms', 'depth', 'threads', 'nnue');
  if (command === 'analyze') shared.push('only', 'top');
  if (command === 'play' || command === 'image') shared.push('out');
  if (['show', 'analyze', 'play'].includes(command)) shared.push('image');
  const options = Object.fromEntries(shared.map(key => [key, {type:'string'}]));
  if (command !== 'legal') options.flipped = {type:'boolean'};
  const normalized = args.map((token, i) => token === '--image' && (!args[i+1] || args[i+1].startsWith('--')) ? '--image=auto' : token);
  const {values} = parseArgs({args:normalized, options});
  const imageFile = command === 'image' ? values.out ?? 'auto' : values.image;
  const image = imageFile === undefined ? undefined : outputPath(imageFile === 'auto' ? undefined : imageFile, '.png');
  if (image && extname(image).toLowerCase() !== '.png') throw Error('请将图片保存为 .png 文件');
  if (values.flipped && !image) throw Error('--flipped 需要输出图片');
  if (values.fen !== undefined && values.record !== undefined) throw Error('--fen 和 --record 只能选一个');
  if (values.record === undefined && (values.line !== undefined || values.ply !== undefined)) throw Error('--line 和 --ply 需要棋谱 --record');
  let state = await loadPosition({fen:values.fen, record:values.record,
    line:integer(values.line, '--line', 0), ply:integer(values.ply, '--ply', 0)});
  const tokens = (values.moves ?? '').split(/[\s,，]+/u).filter(Boolean);
  const played = [];
  for (const input of tokens) {
    const next = playMove(state, input);
    played.push(describeMove(state, next));
    state = next.state;
  }
  const position = inspectPosition(state);
  const view = summary(position);
  const outputs = {image, flipped:values.flipped??false};
  if (command === 'image') return withOutputs({position:view}, state, position, outputs);
  if (command === 'show') return withOutputs({position:view, board:boardRows(position.board), played}, state, position, outputs);
  if (command === 'legal') return {position:view, legal:position.legal};
  const only = values.only === undefined ? undefined : playMove(state, values.only).move.code;
  const search = await analyzePosition(position, {timeMs:integer(values['time-ms'], '--time-ms', 1),
    depth:integer(values.depth, '--depth', 1), threads:integer(values.threads, '--threads', 1),
    top:integer(values.top, '--top', 1), only, nnue:values.nnue});
  if (command === 'analyze') return withOutputs({position:view, search}, state, position, {...outputs, candidates:search.candidates});
  const best = search.candidates[0];
  if (!best && !position.terminal) throw Error('引擎未返回可走着法，本轮未落子');
  const next = best ? playMove(state, best.code) : null;
  const after = next ? inspectPosition(next.state) : position;
  const result = {before:view, played, engineMove:next ? describeMove(state,next) : null, after:summary(after), search};
  return withOutputs(result, next?.state ?? state, after, {...outputs, record:outputPath(values.out, '.json')});
}

try {
  const result = await run(process.argv.slice(2));
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.code === 'EEXIST' ? '目标文件已存在，请为这一步另选新文件' : error.message);
  process.exitCode = 1;
}
