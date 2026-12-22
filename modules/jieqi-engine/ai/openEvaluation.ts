import { FILES, reaches, SQUARES, steps, type Position, type Side } from '../rules.ts';
import { material } from './probability.ts';

// 与 cpp/OpenEvaluation.cpp 共用同一套整数权重。暗子概率仍使用原有子力表。
const values = {
  rook:     { base: 900, mobility: 9, center: 9, advance: 1, crossed: 0, late: 10 },
  horse:    { base: 325, mobility: 9, center: 3, advance: 4, crossed: 15, late: 28 },
  elephant: { base: 160, mobility: 6, center: 3, advance: 2, crossed: 12, late: 0 },
  advisor:  { base: 170, mobility: 7, center: 6, advance: 1, crossed: 5, late: 0 },
  cannon:   { base: 420, mobility: 3, center: 3, advance: -4, crossed: -16, late: -28 },
  pawn:     { base: 65, mobility: 6, center: 0, advance: 5, crossed: 62, late: 30 },
};

/** 仅从全明局面开始的搜索使用。每次搜索独享工作区，叶节点间复用。 */
export function openEvaluator(side: Side, rays: number[][][]) {
  const cost = new Uint8Array(SQUARES), defended = new Uint8Array(SQUARES), occupied = new Uint8Array(SQUARES);
  const kings = [0, 0], points = [0, 0], attackers = [0, 0], largest = [0, 0], second = [0, 0];
  function total(i: number, toMove: boolean) {
    return points[i] + 25 * attackers[i] + 35 * Math.max(0, attackers[i] - 1)
      - (toMove ? 6 * largest[i] + 16 * second[i] : 38 * largest[i]);
  }
  return ({ board, turn, check }: Position & { check: boolean }) => {
    let count = 0;
    for (let i = 0; i < SQUARES; i++) {
      const p = board[i];
      if (!p) continue;
      occupied[count++] = i;
      if (!p.hidden && p.kind === 'king') kings[p.side === side ? 0 : 1] = i;
    }
    cost.fill(10);
    defended.fill(0);
    points.fill(0);
    attackers.fill(0);
    largest.fill(0);
    second.fill(0);
    if (check) points[turn === side ? 1 : 0] = 52;
    for (let n = 0; n < count; n++) {
      const from = occupied[n], p = board[from];
      if (!p || p.hidden) continue;
      const { kind, side: color } = p;
      const us = color === side ? 0 : 1, red = color === 'red';
      const enemy = kings[1 - us], file = enemy % FILES, row = Math.floor(enemy / FILES);
      const center = 4 - Math.abs(from % FILES - 4);
      const rank = Math.floor(from / FILES), advance = red ? 9 - rank : rank;
      let moves = 0, pressure = 0, attacks = false;
      const control = (to: number, canMove: boolean) => {
        const target = board[to];
        if (target) {
          if (target.side === color) defended[to] = 1;
          else cost[to] = Math.min(cost[to], material[kind] / 100);
        }
        if (canMove && target?.side !== color) moves++;
        const f = to % FILES, r = Math.floor(to / FILES);
        if (f < 3 || f > 5) return;
        if (red ? r <= 2 : r >= 7) {
          attacks = true;
          pressure += 5;
          if (Math.abs(file - f) + Math.abs(row - r) === 1) pressure += 5;
        } else if (red ? r >= 7 : r <= 2) pressure += 3;
      };
      if (kind === 'rook' || kind === 'cannon') {
        for (const ray of rays[from]) {
          let screen = false;
          for (const to of ray) {
            if (kind === 'cannon' && !screen) {
              if (board[to]) screen = true;
              else moves++;
              continue;
            }
            // 炮架后的空格属于炮的控制范围，但不能直接落子。
            control(to, kind === 'rook' || !!board[to]);
            if (board[to]) break;
          }
        }
      } else {
        for (const to of steps(p, from)) {
          if ((kind === 'horse' || kind === 'elephant') && !reaches(board, p, from, to)) continue;
          control(to, true);
        }
      }
      if (kind === 'king') {
        points[us] += 8 * center - 12 * advance;
        continue;
      }
      if (attacks) attackers[us]++;
      const v = values[kind];
      points[us] += v.base + moves * v.mobility + center * v.center + advance * v.advance
        + (advance >= 5 ? v.crossed : 0) + (count <= 14 ? v.late : 0) + pressure;
      if (kind === 'pawn') {
        if (advance >= 7) points[us] += 20;
        if (advance === 9) points[us] -= 50;
        if (Math.abs(from % FILES - file) + Math.abs(rank - row) <= 2) points[us] += 28;
      }
    }
    // 一手只能吃一子。先手常能保住损失最大的子，同时被捉的第二子仍有危险。
    for (let n = 0; n < count; n++) {
      const at = occupied[n], p = board[at];
      if (!p || p.hidden || p.kind === 'king' || cost[at] === 10) continue;
      const i = p.side === side ? 0 : 1;
      const loss = Math.max(0, material[p.kind] / 100 - (defended[at] ? cost[at] : 0));
      points[i] -= 6 + 3 * loss;
      if (loss > largest[i]) { second[i] = largest[i]; largest[i] = loss; }
      else if (loss > second[i]) second[i] = loss;
    }
    return total(0, side === turn) - total(1, side !== turn);
  };
}
