import assert from 'node:assert/strict';
import test from 'node:test';
import { explainGame, generateCommentary, initialFen, readGame, toFen } from './index.ts';
import { analyzeGame } from './pikafish.mjs';

const opening = ['h2e2', 'h9g7'];
const mateLine = [...opening, 'h0g2', 'i9h9', 'i0h0', 'g6g5', 'h0h4', 'b9c7', 'b0c2', 'b7b3', 'c3c4', 'b3g3', 'd0e1', 'g3g0'];

test('FEN and immutable arrays agree, including a black first move', () => {
  const fen = initialFen.replace(' w ', ' b ');
  const {cells} = readGame(fen).current;
  const board = Object.freeze(Array.from({length:10}, (_, r) => Object.freeze(cells.slice(9*r, 9*r+9))));
  assert.equal(toFen(readGame({board, turn:'black'}).current), fen);
  assert.deepEqual(explainGame({board, turn:'black', moves:['H7-E7']}), explainGame({fen, moves:['h7e7']}));
  assert.match(generateCommentary({board, turn:'black', moves:['H7-E7']}), /黑方炮8平5.*红方中兵/);
  assert.equal(toFen(readGame(initialFen.replaceAll('b','e').replaceAll('n','h')).current), initialFen);
});

test('a diagram does not invent a last move or attribute facts to an engine', () => {
  assert.match(generateCommentary(initialFen), /轮到红方.*跳马/);
  assert.doesNotMatch(generateCommentary(initialFen), /受攻击|危险/);
  const fen = toFen(readGame({moves:opening}).current);
  assert.doesNotMatch(generateCommentary(fen), /炮二平五|马8进7|皮卡鱼|胜率/);
  assert.match(generateCommentary(fen), /轮到红方.*红炮.*中卒.*黑马可以吃回/);
  assert.notEqual(explainGame(fen).finished, true);
});

test('a diagram distinguishes a defended horse from a pinned defender and an unguarded horse', () => {
  const defended = '3k5/9/9/9/9/9/9/9/r1N2R3/4K4 w';
  const pinned = '3k1r3/9/9/9/9/9/9/9/r1N2R3/5K3 w';
  assert.match(generateCommentary(defended), /黑车.*红马.*红车可以吃回/);
  assert.match(generateCommentary(pinned), /黑车.*红马.*没有子能直接吃回/);
  assert.match(generateCommentary(defended.replace('r1N2R3','r1N6')), /没有子能直接吃回/);
});

test('retain the FEN clock and fullmove number, resetting the clock on captures', () => {
  const fen = initialFen.replace('0 1', '16 9');
  const game = readGame({fen, moves:opening});
  assert.equal(toFen(game.origin), fen);
  assert.match(toFen(game.current), / w - - 18 10$/);
  assert.match(toFen(readGame({fen, moves:['h2h9']}).current), / b - - 0 9$/);
  assert.throws(() => readGame(initialFen.replace('0 1', '120 1')), /计数/);
  assert.throws(() => readGame(initialFen + '\nquit'), /计数/);
});

test('invalid setup, side, result and history are rejected before invoking an engine', async () => {
  for (const input of [null, [], {turn:'red'}, {moves:'h2e2'}, {finish:'invalid'}, {fen:null},
    {fen:initialFen, board:[], turn:'red'}, '4k4/9/9/9/9/9/9/9/9/4K4 w', '3k5/9/3R5/9/9/9/9/9/9/4K4 w',
    '3k5/9/9/9/9/9/9/9/9/4K1A2 w', '3k5/9/9/9/9/9/9/9/1B7/4K4 w', '3k5/9/9/9/9/9/1P7/9/9/4K4 w']) {
    assert.throws(() => readGame(input));
    await assert.rejects(analyzeGame(input, {executable:'no-engine-should-be-started'}), error => error.code !== 'ENOENT');
  }
});

test('explain the screen and the actual defender, without exposing the suggestion in the summary', () => {
  const info = explainGame({moves:['h2e2']}, {move:'h9g7', reply:'h0g2', depth:18, cp:-14});
  assert.match(info.summary, /炮二平五.*红兵.*炮架.*中卒/);
  assert.doesNotMatch(info.summary, /马8进7|马二进三/);
  assert.match(info.variation, /马8进7.*护住中卒.*红炮.*黑马.*马二进三/);
  assert.equal(info.evaluation, '局势接近');
});

test('a recapture must actually land on the captured square', () => {
  const risk = explainGame({moves:['h2h9']}, {move:'i9h9', depth:16, cp:112});
  assert.match(risk.summary, /红方炮二进七.*吃掉黑马.*吃回红炮/);
  assert.match(risk.variation, /车9平8，回吃红炮/);
  assert.equal(risk.evaluation, '黑方稍优');
  assert.match(generateCommentary({moves:['h2h9','i9h9']}), /黑方车9平8，回吃红炮/);
  assert.doesNotMatch(generateCommentary({moves:['h2h9','b7b0']}), /回吃/);
});

test('a pawn crossing, an opened horse leg and a checking move have different reasons', () => {
  assert.match(generateCommentary({moves:['g3g4','c6c5','g4g5']}), /过河/);
  assert.match(generateCommentary({moves:['h0g2','h9g7','g3g4']}), /让开马腿/);
  const check = explainGame({fen:'3k5/9/4R4/9/9/9/9/9/9/5K3 w - - 0 1', moves:['e7d7']});
  assert.match(check.summary, /将军/);
  assert.equal(check.finished, false);
});

test('score direction follows the player to move, including negative mates', () => {
  const line = {move:'h9g7', depth:20};
  assert.equal(explainGame({moves:['h2e2']}, {...line, cp:-370}).evaluation, '红方优势明显');
  assert.equal(explainGame({moves:['h2e2']}, {...line, matePlies:-4}).evaluation, '红方有杀棋机会');
  assert.equal(explainGame({moves:['h2e2']}, {...line, cp:500, depth:1}).evaluation, '初步判断');
});

test('reject illegal input, ignore invalid, incomplete and wrong-side engine data', () => {
  assert.throws(() => readGame('9/9 w'), /棋盘/);
  assert.throws(() => readGame(initialFen.split(' ')[0]), /行棋方/);
  assert.throws(() => readGame({moves:['h2g9']}), /不合法/);
  assert.throws(() => readGame({moves:['h2e2','h0g2']}), /不合法/);
  assert.throws(() => readGame({moves:['h2e2\nquit']}), /坐标/);
  const line = {move:'h9g7', depth:18, cp:80};
  const game = {moves:['h2e2']};
  for (const patch of [{move:'h0g2'},{move:'a9b4'},{depth:0},{cp:NaN},{matePlies:3}]) {
    assert.deepEqual(explainGame(game, {...line, ...patch}), explainGame(game));
  }
  assert.doesNotMatch(explainGame(game, {...line, reply:'a9b9'}).variation, /可接/);
});

test('distinguish a mating threat, actual mate, stalemate and resignation', async () => {
  const threat = explainGame({moves:mateLine.slice(0, -1)}, {move:'g3g0', depth:18, matePlies:1});
  assert.match(threat.summary, /黑方有一步杀/);
  assert.match(threat.variation, /黑方可走炮7进3.*绝杀/);
  assert.doesNotMatch(threat.text, /杀棋机会/);
  assert.equal(threat.finished, false);
  const mate = await analyzeGame({moves:mateLine}, {executable:'no-engine-should-be-started'});
  assert.match(mate.text, /黑方炮7进3.*借红仕作炮架.*底线.*黑方绝杀获胜/);
  assert.equal(mate.variation, undefined);
  assert.match(generateCommentary('3k5/4R4/9/9/9/9/9/9/9/4K4 b - - 0 1'), /困毙/);
  assert.match(generateCommentary('3k5/9/9/9/9/9/9/9/9/4K4 b - - 0 1'), /和棋/);
  assert.equal(generateCommentary({moves:opening, finish:'red-resigned'}), '红方认输，黑方获胜。');
});

test('the Node adapter reports a missing engine and honors cancellation', async () => {
  await assert.rejects(analyzeGame(initialFen, {executable:'./definitely-not-pikafish'}), /ENOENT/);
  await assert.rejects(analyzeGame(initialFen, {signal:AbortSignal.abort()}), {name:'AbortError'});
});

test('real Pikafish returns a legal recapture, including its score and depth', {skip:!process.env.PIKAFISH_EXE}, async () => {
  const input = {moves:['h2h9']};
  const search = analyzeGame(input);
  input.moves.push('i9h9');
  const info = await search;
  assert.ok(info.depth > 0);
  assert.match(info.text, /皮卡鱼.*车9平8.*回吃红炮/);
  const controller = new AbortController();
  const pending = analyzeGame(initialFen, {signal:controller.signal, timeMs:5000});
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
});
