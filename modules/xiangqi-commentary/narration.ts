import { col, color, crossed, glyph, inCheck, kind, legal, other, pieceName, reaches, readGame, row, sideName,
  type Position, type Step } from './position.ts';

const opening = readGame({}).current.cells;

/** Only call after verifying a cannon capture or check along this line. */
function screenBetween(cells: Position['cells'], from: number, to: number) {
  const step = Math.sign(to - from) * (row(from) === row(to) ? 1 : 9);
  for (let at = from + step; at !== to; at += step) if (cells[at]) return cells[at];
}

export function checkDescription({cells, turn}: Position, last?: Step) {
  const king = cells.indexOf(turn === 'red' ? 5 : 12);
  const attackers = cells.flatMap((p, i) => p && color(p) !== turn && reaches(cells, i, king) ? [i] : []);
  if (attackers.length > 1) return '形成双将';
  const at = attackers[0];
  if (at === undefined) return '将军';
  if (kind(cells[at]) === 6) {
    const screen = screenBetween(cells, at, king);
    const bottom = row(at) === row(king) && (row(king) === 0 || row(king) === 9);
    const subject = last?.to === at ? '' : pieceName(cells[at]);
    if (screen) return `${subject}借${pieceName(screen)}作炮架，${bottom ? '从底线' : ''}将军`;
  }
  if (last && at !== last.to) return `借${glyph(cells[at])}闪将`;
  return last && inCheck(last.before.cells, last.before.turn) ? '解将还将' : `${pieceName(cells[at])}将军`;
}

/** Describe the actual board delta. A threatened piece is not necessarily lost. */
function newAttacks(step: Step) {
  const {before, after, from, to} = step;
  const threats: {attacker:number; target:number}[] = [];
  for (const k of [1, 2, 6]) {
    after.cells.forEach((target, victim) => {
      if (kind(target) !== k || color(target) !== after.turn) return;
      const attacker = after.cells.findIndex((p, at) => p && color(p) === before.turn &&
        legal({cells:after.cells, turn:before.turn}, at, victim) && !legal(before, at === to ? from : at, victim));
      if (attacker >= 0) threats.push({attacker, target});
    });
  }
  return threats;
}

// Recheck *after* the capture. A pinned defender or a missing cannon screen can make a guard illusory.
function recaptureAfter(cells: Position['cells'], attacker: number, target: number, defender?: number) {
  const next = cells.slice();
  next[target] = cells[attacker];
  next[attacker] = 0;
  const reply = {cells:next, turn:color(cells[target])};
  if (defender !== undefined) return legal(reply, defender, target) ? cells[defender] : undefined;
  return next.find((p, at) => p && legal(reply, at, target));
}

function protectedTarget({after, to, piece}: Step) {
  const {cells, turn} = after;
  for (const k of [1, 2, 6, 7, 3, 4]) {
    for (let at = 0; at < cells.length; at++) {
      const target = cells[at];
      if (kind(target) !== k || color(target) === turn || !reaches(cells, to, at)) continue;
      for (let enemy = 0; enemy < cells.length; enemy++) {
        if (!legal(after, enemy, at) || !recaptureAfter(cells, enemy, at, to)) continue;
        const name = k === 7 && col(at) === 4 ? '中' + glyph(target) : glyph(target);
        return `护住${name}。${pieceName(cells[enemy])}若吃${glyph(target)}，${pieceName(piece)}可以吃回`;
      }
    }
  }
}

function positional(step: Step) {
  const {after:{cells}, before, piece, from, to} = step;
  const side = before.turn, k = kind(piece);
  if (k === 6 && col(to) === 4 && col(from) !== 4) {
    const pawn = cells.findIndex((p, i) => kind(p) === 7 && color(p) !== side && col(i) === 4 &&
      legal({cells, turn:side}, to, i));
    if (pawn >= 0) {
      const screen = screenBetween(cells, to, pawn);
      if (screen) return `架起中炮，借${pieceName(screen)}作炮架，瞄住${sideName(other(side))}中${glyph(cells[pawn])}`;
    }
    return '把炮调到中路，接下来要看能否找到合适的炮架';
  }
  if (k === 7) {
    if (!crossed(from, side) && crossed(to, side)) return `${glyph(piece)}已过河，接下来也能左右横走`;
    if (col(from) !== col(to)) return `过河${glyph(piece)}横移，改变了对邻路的控制`;
    const horse = cells.findIndex((p, i) => kind(p) === 2 && color(p) === side && Math.abs(i - from) === 9);
    if (horse >= 0 && Math.sign(from - horse) === Math.sign(to - from)) return '让开马腿，给己方的马腾出前进路线';
    if ([0, 9].includes(row(to))) return `${glyph(piece)}走到底线，往后只能横移`;
    return crossed(to, side) ? `过河${glyph(piece)}再向前一步，逼近对方底线` : `向河界推进，过河后${glyph(piece)}才能横走`;
  }
  if (k === 2 && row(from) === (side === 'red' ? 9 : 0) && [1, 7].includes(col(from)) &&
    kind(cells[from + (col(from) === 1 ? -1 : 1)]) === 1 && color(cells[from + (col(from) === 1 ? -1 : 1)]) === side)
    return '跳马离开底线，给角上的车让出横移位置';
  if (k === 3) return col(to) === 4 ? '飞到中路，补强九宫前的防守' : `飞${glyph(piece)}到侧翼，留意${glyph(piece)}眼是否受阻`;
  if (k === 4) return col(to) === 4 ? '补到九宫中心，照应两个底角' : '让出九宫中心，调整防守位置';
  if (k === 5) return `挪${glyph(piece)}，留意九宫里的退路`;
  if (k === 1 && !crossed(from, side) && crossed(to, side)) return '车已过河，进入对方半场';
  if (k === 1 && row(from) === (side === 'red' ? 9 : 0) && row(to) !== row(from)) return '车离开底线，争取横向调动的空间';
  if (k === 6) return '调整炮位，留意这条线上可用的炮架';
  if (k === 1) {
    const cannon = cells.findIndex((p, i) => kind(p) === 6 && color(p) === side && col(i) === col(to) && reaches(cells, to, i));
    if (cannon >= 0) return '车炮连成一线，车可以照应同路的炮';
    return col(from) !== col(to) ? '平车换到另一条直线' : '调整车的位置，留意横向的牵制';
  }
  return '调整马位，接下来要留意马腿是否受阻';
}

export function explainStep(step: Step, previous?: Step) {
  const {before, after, piece, to, captured} = step;
  const wasChecked = inCheck(before.cells, before.turn);
  const check = inCheck(after.cells, after.turn);
  const recapture = captured && previous?.captured && previous.to === to;
  const capture = captured ? `${recapture ? '回吃' : '吃掉'}${pieceName(captured)}` : '';
  if (check) return `${capture ? capture + '，' : ''}${checkDescription(after, step)}，${sideName(after.turn)}要先应将`;
  if (wasChecked) return capture ? `${capture}，化解了将军` : kind(piece) === 5 ? `移${glyph(piece)}避开了这次将军` : '化解了这次将军';
  const attacks = newAttacks(step);
  if (attacks.length) {
    const {attacker, target} = attacks[0];
    const second = attacks.find(a => a.attacker === attacker && a.target !== target);
    const lead = attacker !== to ? `让${pieceName(after.cells[attacker])}` : '';
    const threat = second ? `同时攻到${pieceName(target)}和${pieceName(second.target)}` : `盯上了${pieceName(target)}`;
    return (capture ? capture + '，又' : '') + lead + threat;
  }
  if (capture) return capture;
  const guarded = protectedTarget(step);
  if (guarded) return guarded;
  const escaped = before.cells.findIndex((p, i) => p && color(p) === after.turn &&
    legal({cells:before.cells, turn:after.turn}, i, step.from) && !legal(after, i, to));
  if (escaped >= 0) return `避开了${pieceName(before.cells[escaped])}的攻击`;
  return positional(step);
}

export function positionText({cells, turn}: Position) {
  const active = `轮到${sideName(turn)}`;
  if (opening.every((p, at) => cells[at] === p))
    return `${active}。双方的车都被身旁的马挡着，跳马可以给车让出横移的空间`;
  if (inCheck(cells, turn)) return `${checkDescription({cells, turn})}，${sideName(turn)}需要先解围`;
  let guarded: string | undefined;
  for (const k of [1, 2, 6]) {
    for (const [at, victim] of cells.entries()) {
      if (kind(victim) !== k || color(victim) !== turn) continue;
      for (const [from, attacker] of cells.entries()) {
        if (!attacker || !legal({cells, turn:other(turn)}, from, at)) continue;
        const guard = recaptureAfter(cells, from, at);
        if (!guard) return `${active}。${pieceName(attacker)}盯住了${pieceName(victim)}，一旦被吃，眼下没有子能直接吃回`;
        guarded ??= `${active}。${pieceName(attacker)}虽能吃${pieceName(victim)}，但${pieceName(guard)}可以吃回`;
      }
    }
  }
  for (const [from, cannon] of cells.entries()) {
    if (kind(cannon) !== 6 || col(from) !== 4) continue;
    const pawn = cells.findIndex((p, at) => kind(p) === 7 && col(at) === 4 && legal({cells, turn:color(cannon)}, from, at));
    if (pawn < 0) continue;
    const guard = recaptureAfter(cells, from, pawn);
    const attack = `${pieceName(cannon)}瞄住${sideName(color(cells[pawn]))}中${glyph(cells[pawn])}`;
    return `${active}。${attack}` + (guard ? `，若吃${glyph(cells[pawn])}，${pieceName(guard)}可以吃回` : '，中路需要留意');
  }
  if (guarded) return guarded;
  const full = cells.filter(Boolean).length === 32;
  const forces = (side: Position['turn']) => [1, 2, 6].map(k => {
    const pieces = cells.filter(p => color(p) === side && kind(p) === k);
    return pieces.length ? (pieces.length > 1 ? '双' : '') + glyph(pieces[0]) : '';
  }).join('');
  const red = forces('red'), black = forces('black');
  if (full) return `双方子力齐全，轮到${sideName(turn)}走棋`;
  if (red === black && red) return `双方都还有${red}，轮到${sideName(turn)}走棋`;
  return `红方${red ? '有' + red : '已无车马炮'}，黑方${black ? '有' + black : '已无车马炮'}。轮到${sideName(turn)}走棋`;
}
