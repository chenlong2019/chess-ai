#pragma once
#include "jieqiv2/types.hpp"
#include <stdexcept>

namespace jq2::detail {
inline void require(bool ok, const char* msg) {
  if (!ok) throw std::invalid_argument(msg);
}
inline void combine(Hash& hash, Hash value) { hash = Mix(hash ^ (value + 0x9e3779b97f4a7c15ULL)); }
inline jieqi::Piece movement(const RuleConfig& rules, PieceId id, PieceType kind, bool covered) {
  if (covered) kind = Origin(id);
  // In the old geometry the hidden flag only restricts advisors and elephants.
  const bool restricted = covered || (kind == jieqi::Advisor && !rules.unrestrictedAdvisor) ||
                          (kind == jieqi::Elephant && !rules.elephantCanCross);
  return {kind, Red(Side(id)), restricted};
}
inline bool attacked(const jieqi::Board& b, Color victim, int king) {
  if (!OnBoard(king)) return true;
  for (int i = 0; i < Squares; ++i) {
    const auto p = b[i];
    if (i != king && p && p.red != Red(victim) && jieqi::reaches(b, p, i, king)) return true;
  }
  return false;
}
inline jieqi::Position projection(const Observation& o) {
  jieqi::Position pos;
  pos.red = Red(o.turn);
  pos.quiet = o.quiet;
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto& p = o.pieces[i];
    if (p.alive())
      pos.board[p.square] = movement(o.config, i, p.visibleType.value_or(Origin(i)), p.covered());
  }
  pos.check = attacked(pos.board, o.turn, o.pieces[Id(o.turn, 15)].square);
  return pos;
}
inline Hash eventCode(const Event& e) {
  return Hash(e.action.from) | (Hash(e.action.to) << 7) | (Hash(e.mover) << 14) | (Hash(e.captured) << 22) |
         (Hash(e.revealed) << 30) | (Hash(e.capturedHidden) << 31) |
         (Hash(e.check ? 1 + int(*e.check) : 0) << 32);
}
}  // namespace jq2::detail
