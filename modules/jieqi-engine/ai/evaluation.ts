import { FILES, movingKind, reaches, SQUARES, steps, type Position, type Side } from '../rules.ts';
import { material } from './probability.ts';

export const WIN = 100_000;
const mobility = { rook: 4, horse: 7, elephant: 6, advisor: 5, cannon: 4, pawn: 5, king: 0 };

const rays = Array.from({ length: SQUARES }, (_, from) => [-FILES, FILES, -1, 1].map(delta => {
  const ray: number[] = [];
  for (let to = from + delta; to >= 0 && to < SQUARES; to += delta) {
    if (Math.abs(delta) === 1 && Math.floor(to / FILES) !== Math.floor(from / FILES)) break;
    ray.push(to);
  }
  return ray;
}));

/** 以行棋方为正。暗子价值保留线性系数，可以分别代入两方对未知棋子的估计。 */
export type Features = { fixed: number; own: number; enemy: number };
export function value(features: Features, ownMean: number, enemyMean: number) {
  return features.fixed + features.own * ownMean - features.enemy * enemyMean;
}

export function evaluator(side: Side) {
  const attacks = new Uint8Array(SQUARES);
  return (position: Position & { check: boolean }, ply: number): Features => {
    const { board, turn, result, check } = position;
    if (result) return {
      fixed: result.winner === null ? 0 : (result.winner === side ? 1 : -1) * (WIN - ply), own: 0, enemy: 0,
    };
    let fixed = check ? (turn === side ? -52 : 52) : 0;
    let own = 0, enemy = 0;
    attacks.fill(0);
    for (let from = 0; from < SQUARES; ++from) {
      const piece = board[from];
      if (!piece) continue;
      const kind = movingKind(piece), bit = piece.side === side ? 1 : 2;
      let moves = 0;
      if (kind === 'rook' || kind === 'cannon') {
        for (const ray of rays[from]) {
          let screen = false;
          for (const to of ray) {
            const target = board[to];
            if (!target) { if (!screen) moves++; continue; }
            if (kind === 'cannon' && !screen) { screen = true; continue; }
            attacks[to] |= bit;
            if (target.side !== piece.side) moves++;
            break;
          }
        }
      } else {
        for (const to of steps(piece, from)) {
          if ((kind === 'horse' || kind === 'elephant') && !reaches(board, piece, from, to)) continue;
          if (board[to]) attacks[to] |= bit;
          if (board[to]?.side !== piece.side) moves++;
        }
      }
      const center = 4 - Math.abs(from % FILES - 4);
      const row = Math.floor(from / FILES), advance = piece.side === 'red' ? 9 - row : row;
      let bonus = piece.hidden ? moves : moves * mobility[kind] + center * 3;
      if (!piece.hidden && kind === 'pawn') bonus += advance * 5 + (advance >= 5 ? 48 : 0);
      if (kind === 'king') bonus = center * 8 - advance * 12;
      fixed += bit === 1 ? bonus : -bonus;
    }
    for (let at = 0; at < SQUARES; at++) {
      const piece = board[at];
      if (!piece || (!piece.hidden && piece.kind === 'king')) continue;
      const mine = piece.side === side;
      const attacked = attacks[at] & (mine ? 2 : 1), covered = attacks[at] & (mine ? 1 : 2);
      // 下一手就能被吃的无根子折价最大，轮到自己时有机会撤退或补根。
      const discount = !attacked ? 0 : piece.side === turn ? (covered ? 2 : 7) : (covered ? 15 : 72);
      const factor = (100 - discount) / 100;
      if (piece.hidden) {
        if (mine) own += factor;
        else enemy += factor;
      } else fixed += (mine ? 1 : -1) * material[piece.kind] * factor;
    }
    return { fixed, own, enemy };
  };
}
