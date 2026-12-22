#include "Model.hpp"
#include <cmath>

namespace jieqi {
Features evaluate(const Position& pos, bool red, int ply) {
  if (pos.result == Draw) return {};
  if (pos.result != Playing) return {(pos.result == RedWins) == red ? Win - double(ply) : double(ply) - Win};
  constexpr int mobility[] = {4, 7, 6, 5, 4, 5, 0};
  const auto& board = pos.board;
  Features score;
  if (pos.check) score.fixed = pos.red == red ? -52 : 52;
  std::array<unsigned char, Squares> attacks{};
  for (int from = 0; from < Squares; ++from) {
    const auto piece = board[from];
    if (!piece) continue;
    const unsigned char bit = piece.red == red ? 1 : 2;
    int moves = 0;
    if (piece.kind == Rook || piece.kind == Cannon) {
      for (int delta : {-Files, Files, -1, 1}) {
        bool screen = false;
        for (int to = from + delta; to >= 0 && to < Squares; to += delta) {
          if (std::abs(delta) == 1 && to / Files != from / Files) break;
          const auto target = board[to];
          if (!target) { if (!screen) ++moves; continue; }
          if (piece.kind == Cannon && !screen) { screen = true; continue; }
          attacks[to] |= bit;
          if (target.red != piece.red) ++moves;
          break;
        }
      }
    } else {
      for (int to : steps(piece, from)) {
        if ((piece.kind == Horse || piece.kind == Elephant) && !reaches(board, piece, from, to)) continue;
        if (board[to]) attacks[to] |= bit;
        if (!board[to] || board[to].red != piece.red) ++moves;
      }
    }
    const int center = 4 - std::abs(from % Files - 4);
    const int rank = from / Files, advance = piece.red ? 9 - rank : rank;
    int bonus = piece.hidden ? moves : moves * mobility[piece.kind] + center * 3;
    if (!piece.hidden && piece.kind == Pawn) bonus += advance * 5 + (advance >= 5 ? 48 : 0);
    if (piece.kind == King) bonus = center * 8 - advance * 12;
    score.fixed += bit == 1 ? bonus : -bonus;
  }
  for (int at = 0; at < Squares; ++at) {
    const auto piece = board[at];
    if (!piece || piece.kind == King) continue;
    const bool mine = piece.red == red;
    const bool attacked = attacks[at] & (mine ? 2 : 1), covered = attacks[at] & (mine ? 1 : 2);
    const int discount = !attacked ? 0 : piece.red == pos.red ? (covered ? 2 : 7) : (covered ? 15 : 72);
    const double factor = (100 - discount) / 100.0;
    if (piece.hidden) (mine ? score.own : score.enemy) += factor;
    else score.fixed += (mine ? 1 : -1) * Material[piece.kind] * factor;
  }
  return score;
}
}  // namespace jieqi
