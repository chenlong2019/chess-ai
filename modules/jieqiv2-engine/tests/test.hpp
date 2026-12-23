#pragma once
#include "jieqiv2/referee.hpp"
#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <utility>

#define CHECK(expr)                                                                                         \
  do {                                                                                                      \
    if (!(expr))                                                                                            \
      throw std::runtime_error(std::string(__FILE__) + ":" + std::to_string(__LINE__) + " failed: " #expr); \
  } while (0)
namespace test {
using namespace jq2;
constexpr Color R = Color::Red, B = Color::Black;
inline Deal ordered() {
  Deal d;
  for (int i = 0; i < 30; ++i) d[i] = Roles[i % 15];
  return d;
}
inline FullGameState position(std::initializer_list<std::pair<PieceId, int>> slots, Color side = R) {
  auto g = CreateFromDeal({}, ordered());
  for (auto& p : g.pieces) {
    p.revealed = true;
    p.square = -1;
  }
  for (auto [id, square] : slots) g.pieces[id].square = square;
  g.turn = side;
  InitializePosition(g);
  return g;
}
inline void move(FullGameState& g, Action a) { CHECK(ApplyAction(g, a).accepted); }
inline std::string view(const FullGameState& g, Color side) {
  return SerializeObservation(BuildObservation(g, side));
}
template <class F>
void rejects(F f) {
  try {
    f();
  } catch (const std::invalid_argument&) {
    return;
  }
  throw std::runtime_error("Invalid input was accepted");
}
void probability();
void search();
void rules();
void information();
}  // namespace test
