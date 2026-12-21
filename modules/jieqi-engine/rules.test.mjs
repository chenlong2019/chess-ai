import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canUndo, capturedPieces, createGame, createPublicGame, endGame, inCheck, jieqiInitialHash, legalTargets, NO_CAPTURE_LIMIT,
  legacyJieqiHash, playMove, publicHash, publicReveals, replayPublicMove, restoreGame, revealsForViewer, saveGame, SQUARES, undoMove,
} from './rules.ts';

// 0.999 保持原序，便于构造两子首步后身份不变的局面。
const ordered = () => createGame(() => 0.999);
function position(red, black, turn = 'red') {
  const board = Array(SQUARES).fill(null);
  for (const [side, men] of [['red', red], ['black', black]]) {
    for (const [at, kind, hidden = false] of men) {
      board[at] = hidden ? { side, origin: kind, hidden } : { side, kind, hidden };
    }
  }
  return { ...ordered(), board, turn, keys: [], check: inCheck(board, turn) };
}
function move(game, from, to) {
  const result = playMove(game, from, to);
  assert.ok(result, `${from} → ${to} (第 ${game.moves.length + 1} 手)`);
  return result.game;
}

test('双方各 15 枚暗子独立洗牌，只有将帅明置，红先，首回合有 44 种走法', () => {
  let calls = 0;
  const game = createGame(() => (++calls <= 14 ? 0 : 0.999));
  const expected = ordered().deal.slice(0, 15).sort();
  assert.deepEqual(game.deal.slice(0, 15).sort(), expected);
  assert.deepEqual(game.deal.slice(15).sort(), expected);
  assert.notDeepEqual(game.deal.slice(0, 15), game.deal.slice(15));
  assert.equal(game.turn, 'red');
  for (const side of ['red', 'black']) {
    assert.equal(game.board.filter(p => p?.side === side && p.hidden).length, 15);
    assert.equal(inCheck(game.board, side), false);
  }
  assert.deepEqual(game.board.flatMap((p, i) => p && !p.hidden ? [i] : []), [4, 85]);
  assert.equal(game.board.flatMap((_, at) => legalTargets(game, at)).length, 44);
  assert.deepEqual(game.board, ordered().board);
  for (const turn of ['red', 'black']) {
    const other = { ...ordered(), turn };
    for (let i = 0; i < SQUARES; i++) assert.deepEqual(legalTargets({ ...game, turn }, i), legalTargets(other, i));
  }
});

test('不可越界、抢走、吃己方或原地揭子，拒绝后原局面不变', () => {
  const game = ordered();
  const snapshot = structuredClone(game);
  for (const [from, to] of [[27, 36], [54, 54], [-1, 0], [81, 90], [81, 81.5], [81, 82], [54, 55], [45, 36]]) {
    assert.equal(playMove(game, from, to), null);
  }
  assert.deepEqual(game, snapshot);
});

test('暗子按原位行棋，落定后按新身份移动，试走不会翻子', () => {
  const game = createGame(() => 0);
  assert.deepEqual(legalTargets(game, 62), [53]);
  assert.deepEqual(legalTargets(game, 84), [76]);
  assert.deepEqual(legalTargets(game, 82), [63, 65]);
  assert.deepEqual(legalTargets(game, 83), [63, 67]);
  assert.equal(game.board[62].hidden, true);
  assert.deepEqual(game.board[62], { side: 'red', origin: 'pawn', hidden: true });
  const first = move(game, 62, 53);
  assert.deepEqual(first.board[53], { side: 'red', kind: 'rook', hidden: false });
  assert.equal(first.moves[0].revealed, 'rook');
  assert.equal(first.moves[0].kind, 'pawn');
  assert.equal(first.turn, 'black');
  assert.equal(first.board[62], null);
  const after = move(move(first, 27, 36), 53, 52);
  assert.equal(after.moves[2].revealed, null);
  assert.equal(after.board[52].kind, 'rook');
});

test('炮隔一子吃暗子，合法落子后记录被吃暗子的实际身份', () => {
  const game = createGame(() => 0);
  assert.deepEqual(game.board[1], { side: 'black', origin: 'horse', hidden: true });
  assert.ok(legalTargets(game, 64).includes(1));
  assert.deepEqual(capturedPieces(game.moves), { red: [], black: [] });
  const { game: after, move: first } = playMove(game, 64, 1);
  assert.equal(first, after.moves[0]);
  assert.deepEqual(first.captured, { side: 'black', kind: 'elephant', wasHidden: true });
  assert.deepEqual(capturedPieces(after.moves), { red: [], black: [first.captured] });
  assert.deepEqual(after.board[19], { side: 'black', origin: 'cannon', hidden: true });
  assert.equal(after.quietPlies, 0);
  assert.equal(after.board.filter(Boolean).length, 31);
  assert.equal(playMove(game, 64, 19), null);
  assert.equal(playMove(game, 64, 10), null);
  const twoScreens = position([[85, 'king'], [64, 'cannon'], [55, 'pawn']], [[3, 'king'], [19, 'cannon'], [1, 'horse']]);
  assert.equal(playMove(twoScreens, 64, 1), null);
  const capture = playMove(twoScreens, 64, 19);
  assert.deepEqual(capture.move.captured, { side: 'black', kind: 'cannon', wasHidden: false });
  assert.deepEqual(capturedPieces(capture.game.moves), { red: [], black: [capture.move.captured] });
});

test('旧存档恢复暗吃，回吃明子按被吃方分别记入，保留同名棋子，重开后清空', () => {
  const saved = JSON.stringify({ deal: ordered().deal, moves: [[64, 1]] });
  const game = restoreGame(saved);
  const horse = { side: 'black', kind: 'horse', wasHidden: true };
  const cannon = { side: 'red', kind: 'cannon', wasHidden: false };
  assert.deepEqual(capturedPieces(game.moves), { red: [], black: [horse] });
  const reply = move(game, 0, 1);
  assert.deepEqual(capturedPieces(reply.moves), { red: [cannon], black: [horse] });
  const next = move(move(reply, 70, 7), 8, 7);
  const expected = { red: [cannon, cannon], black: [horse, horse] };
  assert.deepEqual(capturedPieces(next.moves), expected);
  assert.deepEqual(capturedPieces(restoreGame(saveGame(next)).moves), expected);
  assert.deepEqual(capturedPieces(createGame().moves), { red: [], black: [] });
});

test('同一方的明暗子按被吃顺序显示，每枚只记一次，走空步不新增', () => {
  let game = ordered();
  for (const [from, to] of [[54,45], [27,36], [45,36], [29,38], [64,1]]) game = move(game, from, to);
  const expected = { red: [], black: [
    { side: 'black', kind: 'pawn', wasHidden: false },
    { side: 'black', kind: 'horse', wasHidden: true },
  ] };
  assert.deepEqual(capturedPieces(game.moves), expected);
  assert.deepEqual(capturedPieces(restoreGame(saveGame(game)).moves), expected);
  assert.deepEqual(capturedPieces(endGame(game, 'agreement').moves), expected);
});

test('连续悔棋逐手复原明吃、暗吃和底牌，退到开局后可改走', () => {
  const start = ordered();
  const first = move(start, 64, 1);
  const reply = move(first, 0, 1);
  const snapshot = structuredClone(reply);
  const back = undoMove(reply);
  assert.deepEqual(back, first);
  assert.deepEqual(capturedPieces(back.moves), { red: [], black: [first.moves[0].captured] });
  assert.deepEqual(move(back, 0, 1), reply);
  const opening = undoMove(back);
  assert.deepEqual(opening, start);
  assert.equal(opening.deal, start.deal);
  assert.equal(canUndo(opening), false);
  assert.equal(undoMove(opening), opening);
  assert.deepEqual(move(opening, 54, 45), move(start, 54, 45));
  assert.deepEqual(reply, snapshot);
});

test('旧存档续局后可悔棋，暗子重盖后保持真实身份，保存只留下当前路线', () => {
  const start = createGame(() => 0);
  const first = move(start, 62, 53);
  const saved = restoreGame(JSON.stringify({ deal: start.deal, moves: [[62, 53], [27, 36]] }));
  assert.equal(canUndo(saved), true);
  assert.deepEqual(undoMove(saved), first);
  const opening = restoreGame(saveGame(undoMove(undoMove(saved))));
  assert.deepEqual(opening, start);
  assert.deepEqual(opening.board[62], { side: 'red', hidden: true, origin: 'pawn' });
  assert.equal(move(opening, 62, 53).board[53].kind, 'rook');
  const branch = move(opening, 64, 1);
  assert.deepEqual(JSON.parse(saveGame(branch)), { deal: start.deal, moves: [[64, 1]] });
  assert.deepEqual(undoMove(restoreGame(saveGame(branch))), start);
});

test('悔棋恢复重复局面记录和无吃子计数，撤销终局后可以重走', () => {
  let game = move(move(ordered(), 81, 72), 8, 17);
  const cycle = [[72, 81], [17, 8], [81, 72], [8, 17]];
  for (const [from, to] of cycle) game = move(game, from, to);
  assert.equal(game.keys.length, 5);
  for (const [from, to] of [[64, 1], [54, 45]]) {
    const next = move(game, from, to);
    assert.equal(next.keys.length, 1);
    assert.deepEqual(undoMove(next), game);
  }
  for (const [from, to] of cycle) game = move(game, from, to);
  assert.equal(game.result.reason, 'repetition');
  const back = undoMove(restoreGame(saveGame(game)));
  assert.equal(back.result, null);
  assert.deepEqual(move(back, 8, 17), game);
  const nearLimit = { ...ordered(), quietPlies: NO_CAPTURE_LIMIT - 1 };
  assert.deepEqual(undoMove(move(nearLimit, 54, 45)), nearLimit);
});

test('主动认输或双方同意和棋后不能撤销最后一手', () => {
  const first = move(ordered(), 64, 1);
  for (const reason of ['resign', 'agreement']) {
    const finished = endGame(first, reason);
    assert.equal(canUndo(finished), false);
    assert.equal(undoMove(finished), finished);
  }
});

test('明士跨宫过河，明相过河，塞象眼和蹩马腿生效', () => {
  const game = position([[85, 'king'], [41, 'advisor'], [47, 'elephant'], [72, 'horse']], [[3, 'king'], [39, 'pawn'], [63, 'pawn']]);
  assert.deepEqual(legalTargets(game, 41), [31, 33, 49, 51]);
  assert.ok(legalTargets(game, 47).includes(27));
  assert.ok(!legalTargets(game, 47).includes(31));
  assert.ok(!legalTargets(game, 72).includes(55));
  assert.ok(legalTargets(game, 72).includes(65));
  assert.ok(legalTargets(game, 85).includes(84)); // 39 处黑卒隔开将帅
});

test('兵卒按当前所在河岸行棋，不能后退或跨行绕边', () => {
  const game = position([[85, 'king'], [36, 'pawn'], [53, 'pawn']], [[3, 'king'], [44, 'pawn'], [45, 'pawn']]);
  assert.deepEqual(legalTargets(game, 36), [27, 37]);
  assert.deepEqual(legalTargets(game, 53), [44]);
  const black = { ...game, turn: 'black' };
  assert.deepEqual(legalTargets(black, 44), [53]);
  assert.deepEqual(legalTargets(black, 45), [46, 54]);
});

test('将帅限于九宫，不能送将、对面或无视暗子攻击', () => {
  const pin = position([[85, 'king'], [49, 'rook']], [[4, 'king']]);
  assert.equal(playMove(pin, 49, 48), null);
  assert.equal(playMove(pin, 49, 4), null);
  assert.equal(playMove(pin, 49, 40).game.check, true);
  const game = position([[85, 'king'], [54, 'pawn', true]], [[3, 'king'], [4, 'rook', true]]);
  assert.equal(game.check, true);
  assert.deepEqual(legalTargets(game, 54), []);
  assert.deepEqual(legalTargets(game, 85), [86]);
  assert.deepEqual(legalTargets(position([[66, 'king']], [[4, 'king']]), 66), [75]);
});

test('揭开的真实身份决定是否将军，而非尝试移动时的原位身份', () => {
  const game = position([[86, 'king'], [58, 'pawn', true]], [[4, 'king']]);
  const other = game.deal.slice();
  [other[27], other[15]] = [other[15], other[27]];
  assert.equal(move(game, 58, 49).check, false);
  assert.equal(move({ ...game, deal: other }, 58, 49).check, true);
});

test('将死与困毙分别判负，终局锁定，不允许继续走或修改结果', () => {
  const mate = move(position([[85, 'king'], [49, 'pawn'], [10, 'rook'], [18, 'rook']], [[4, 'king']]), 18, 0);
  assert.deepEqual(mate.result, { winner: 'red', reason: 'mate' });
  assert.equal(playMove(mate, 4, 3), null);
  assert.deepEqual(legalTargets(mate, 4), []);
  assert.equal(endGame(mate, 'agreement'), mate);
  const stuck = move(position([[85, 'king'], [49, 'pawn'], [21, 'rook'], [23, 'rook'], [9, 'rook']], [[4, 'king']]), 9, 10);
  assert.deepEqual(stuck.result, { winner: 'red', reason: 'stalemate' });
});

test('三次相同局面判和，单方全程长将判负', () => {
  let repeat = move(move(ordered(), 81, 72), 8, 17);
  let checking = move(position([[86, 'king'], [14, 'rook']], [[4, 'king']]), 14, 13);
  for (let i = 0; i < 2; i++) {
    for (const [from, to] of [[72, 81], [17, 8], [81, 72], [8, 17]]) repeat = move(repeat, from, to);
    for (const [from, to] of [[4, 3], [13, 12], [3, 4], [12, 13]]) checking = move(checking, from, to);
    if (i === 0) assert.ok(!repeat.result && !checking.result);
  }
  assert.deepEqual(repeat.result, { winner: null, reason: 'repetition' });
  assert.deepEqual(checking.result, { winner: 'black', reason: 'perpetual' });
});

test('仅剩将帅、连续 120 手无吃子、双方同意和棋和主动认输', () => {
  const bare = move(position([[85, 'king']], [[3, 'king'], [76, 'pawn']]), 85, 76);
  assert.deepEqual(bare.result, { winner: null, reason: 'bareKings' });
  assert.equal(move({ ...ordered(), quietPlies: NO_CAPTURE_LIMIT - 1 }, 54, 45).result.reason, 'noCapture');
  assert.deepEqual(endGame(ordered(), 'resign').result, { winner: 'black', reason: 'resign' });
  assert.deepEqual(endGame(ordered(), 'agreement').result, { winner: null, reason: 'agreement' });
});

test('本机续局保留洗牌、暗吃和终局，拒绝非法着法或用错牌组的存档', () => {
  const game = move(createGame(() => 0), 64, 1);
  for (const state of [game, endGame(game, 'resign'), endGame(game, 'agreement')]) {
    assert.deepEqual(restoreGame(saveGame(state)), state);
  }
  const saved = JSON.parse(saveGame(game));
  for (const invalid of ['{', '{}', JSON.stringify({ ...saved, moves: [[85, 4]] }), JSON.stringify({ ...saved, deal: Array(30).fill('pawn') })]) {
    assert.equal(restoreGame(invalid), null);
  }
});

test('实战八手将死，揭炮将军、暗仕应将、续局和末手暗吃', () => {
  const deal = [
    'rook', 'horse', 'pawn', 'advisor', 'pawn', 'rook', 'pawn', 'horse', 'elephant', 'elephant', 'advisor', 'cannon', 'cannon', 'pawn', 'pawn',
    'rook', 'cannon', 'advisor', 'elephant', 'rook', 'advisor', 'horse', 'elephant', 'pawn', 'pawn', 'horse', 'cannon', 'pawn', 'pawn', 'pawn',
  ];
  let game = restoreGame(JSON.stringify({ deal, moves: [] }));
  game = move(move(game, 70, 7), 31, 40);
  assert.equal(game.check, true);
  assert.equal(game.moves[1].revealed, 'cannon');
  assert.equal(playMove(game, 54, 45), null);
  const checked = game;
  game = move(game, 84, 76);
  assert.equal(game.check, false);
  assert.deepEqual(undoMove(game), checked);
  assert.equal(playMove(undoMove(game), 54, 45), null);
  assert.equal(game.moves[2].revealed, 'elephant');
  game = restoreGame(saveGame(game));
  for (const [from, to] of [[40, 44], [7, 8], [44, 89], [64, 1]]) game = move(game, from, to);
  const final = move(game, 89, 87);
  assert.deepEqual(final.moves.at(-1).captured, { side: 'red', kind: 'advisor', wasHidden: true });
  const captures = capturedPieces(final.moves);
  assert.deepEqual(captures.red.map(piece => piece.kind), ['elephant', 'advisor']);
  assert.deepEqual(captures.black.map(piece => piece.kind), ['pawn', 'horse', 'horse']);
  assert.deepEqual(final.result, { winner: 'black', reason: 'mate' });
  assert.deepEqual(restoreGame(saveGame(final)), final);
  assert.equal(canUndo(final), true);
  assert.deepEqual(undoMove(final), game);
  assert.deepEqual(move(undoMove(final), 89, 87), final);
  const publicGame = final.moves.reduce((game, m) => replayPublicMove(game, m.from, m.to, publicReveals(m)), createPublicGame());
  const { deal: privateDeal, ...visible } = final;
  assert.deepEqual(privateDeal, deal);
  assert.deepEqual(publicGame, visible);
  assert.equal(replayPublicMove(publicGame, 85, 76, { moving: null, captured: null }), null);
});

test('仅凭公开着法重放多局揭棋，局面、吃子、终局及同步校验值与裁判一致', () => {
  let seed = 20261221;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const seen = new Set();
  for (let n = 0; n < 6; n++) {
    let actual = createGame(random);
    let visible = createPublicGame();
    const views = new Map(['red', 'black', null].map(side => [side, createPublicGame()]));
    let hash = jieqiInitialHash;
    assert.equal(publicHash(actual), hash);
    for (let step = 0; step < 90 && !actual.result; step++) {
      const candidates = actual.board.flatMap((_, from) => legalTargets(actual, from).map(to => [from, to]));
      const [from, to] = candidates[Math.floor(random() * candidates.length)];
      actual = move(actual, from, to);
      const last = actual.moves.at(-1);
      const reveals = publicReveals(last);
      assert.deepEqual(Object.keys(reveals).sort(), ['captured', 'moving']);
      if (last.captured) seen.add(last.captured.wasHidden ? 'hidden' : 'visible');
      visible = replayPublicMove(visible, from, to, reveals);
      assert.ok(visible);
      assert.equal('deal' in visible, false);
      assert.deepEqual(visible.board, actual.board);
      assert.deepEqual(visible.moves.at(-1), last);
      assert.deepEqual(visible.result, actual.result);
      assert.equal(publicHash(visible, hash), publicHash(actual, hash));
      for (const [side, previous] of views) {
        const next = replayPublicMove(previous, from, to, revealsForViewer(reveals, side === last.side));
        assert.ok(next);
        assert.deepEqual(next.board, actual.board);
        assert.deepEqual(next.result, actual.result);
        assert.equal(publicHash(next, hash), publicHash(actual, hash));
        const masked = last.captured?.wasHidden && side !== last.side;
        assert.equal(next.moves.at(-1).captured?.kind, masked ? 'hidden' : last.captured?.kind);
        views.set(side, next);
      }
      hash = publicHash(visible, hash);
    }
  }
  assert.equal(seen.size, 2);
});

test('拒绝缺失、伪造或超出牌组数量的公开身份，拒绝非法位置', () => {
  const start = createPublicGame();
  const rook = { moving: 'rook', captured: null };
  for (const invalid of [null, {}, { moving: null, captured: null }, rook, { ...rook, captured: 'king' }, { moving: 'king', captured: 'pawn' }]) {
    assert.equal(replayPublicMove(start, 64, 1, invalid), null);
  }
  for (const [from, to] of [[-1, 1], [54, 90], [54, 45.5], [54, 54], [54, 45]]) {
    assert.equal(replayPublicMove(start, from, to, { moving: 'pawn', captured: 'horse' }), null);
  }
  let game = start;
  for (const [from, to] of [[54, 45], [27, 36], [56, 47], [29, 38]]) {
    game = replayPublicMove(game, from, to, rook);
    assert.ok(game);
  }
  assert.equal(replayPublicMove(game, 58, 49, rook), null);
  assert.equal(replayPublicMove(game, 45, 36, rook), null);
  assert.ok(replayPublicMove(game, 45, 36, { moving: null, captured: null }));
  assert.deepEqual(start, createPublicGame());
});

test('暗吃棋种只对吃子方公开，双方游标不包含私有棋种', () => {
  const actual = move(ordered(), 64, 1);
  const reveals = publicReveals(actual.moves[0]);
  assert.notEqual(reveals.captured, 'hidden');
  assert.deepEqual(revealsForViewer(reveals, true), reveals);
  assert.deepEqual(revealsForViewer(reveals, false), { moving: reveals.moving, captured: 'hidden' });
  const red = replayPublicMove(createPublicGame(), 64, 1, revealsForViewer(reveals, true));
  const black = replayPublicMove(createPublicGame(), 64, 1, revealsForViewer(reveals, false));
  assert.ok(red && black);
  assert.equal(publicHash(red), publicHash(black));
  assert.equal(red.moves[0].captured.kind, 'horse');
  assert.deepEqual(black.moves[0].captured, { wasHidden: true, side: 'black', kind: 'hidden' });
  const other = replayPublicMove(createPublicGame(), 64, 1, { ...reveals, captured: 'pawn' });
  assert.equal(publicHash(red, jieqiInitialHash), publicHash(other, jieqiInitialHash));
  assert.equal(legacyJieqiHash(black, jieqiInitialHash, reveals), '7a57d2f2');
});

test('遮挡标记只可用于未翻开的被吃棋子', () => {
  const start = createPublicGame();
  const masked = { moving: 'cannon', captured: 'hidden' };
  assert.equal(replayPublicMove(start, 64, 1, { ...masked, moving: 'hidden' }), null);
  assert.equal(replayPublicMove(start, 54, 45, masked), null);
  assert.equal(replayPublicMove(start, 64, 1, revealsForViewer({ ...masked, captured: 'king' }, false)), null);
  const game = replayPublicMove(start, 64, 1, masked);
  assert.ok(game);
  assert.equal(replayPublicMove(game, 0, 1, masked), null);
  const reply = replayPublicMove(game, 0, 1, { moving: 'rook', captured: null });
  assert.deepEqual(reply.moves[1].captured, { side: 'red', kind: 'cannon', wasHidden: false });
});
