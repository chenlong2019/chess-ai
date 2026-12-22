// Compare the full-board fast path with king-safety checks on every move.
// Use explicit checks so the test remains active in Release builds.
#include "Model.hpp"
#include <algorithm>
#include <iostream>
#include <random>
#include <stdexcept>

namespace {
using namespace jieqi;
int positions = 0, legal = 0, checked = 0;

std::vector<Move> verify(const Position& pos) {
  ++positions;
  checked += pos.check;
  auto bySquare = [](Move a, Move b) { return a.from == b.from ? a.to < b.to : a.from < b.from; };
  auto same = [](Move a, Move b) { return a.from == b.from && a.to == b.to; };
  auto all = orderedMoves(pos, 0);
  for (bool capturesOnly : {false, true}) {
    auto expected = capturesOnly ? orderedMoves(pos, 0, true) : all;
    auto actual = openMoves(pos, capturesOnly);
    std::sort(expected.begin(), expected.end(), bySquare);
    std::sort(actual.begin(), actual.end(), bySquare);
    if (!std::equal(expected.begin(), expected.end(), actual.begin(), actual.end(), same)) {
      throw std::runtime_error("Legal move mismatch at position " + std::to_string(positions));
    }
  }
  legal += static_cast<int>(all.size());
  return all;
}

Position deal(std::mt19937& rng) {
  Position pos;
  const int black[] = {0, 1, 2, 3, 5, 6, 7, 8, 19, 25, 27, 29, 31, 33, 35};
  for (bool red : {false, true}) {
    pos.board[red ? 85 : 4] = {King, red};
    std::array<Kind, 15> hand{Rook, Horse, Elephant, Advisor, Cannon, Rook, Horse, Elephant,
                              Advisor, Cannon, Pawn, Pawn, Pawn, Pawn, Pawn};
    do { std::shuffle(hand.begin(), hand.end(), rng); } while (hand[12] == Cannon);
    for (std::size_t i = 0; i < hand.size(); ++i) pos.board[red ? 89 - black[i] : black[i]] = {hand[i], red};
  }
  return pos;
}
}  // namespace

int main() {
  // Moving a blocker, adding a screen, or moving the king can expose check.
  for (Kind attacker : {Horse, Elephant, Cannon, Rook, King}) {
    Position pos;
    pos.board[85] = {King, true};
    pos.board[attacker == King ? 4 : 3] = {King, false};
    if (attacker != King) pos.board[attacker == Horse ? 66 : attacker == Elephant ? 65 : 40] = {attacker, false};
    pos.board[attacker == Horse || attacker == Elephant ? 75 : attacker == Cannon ? 74 : 76] = {Rook, true};
    verify(pos);
  }
  std::mt19937 rng(20261222);
  for (int n = 0; n < 256; ++n) {
    auto pos = deal(rng);
    for (int ply = 0; ply < 120; ++ply) {
      const auto moves = verify(pos);
      if (moves.empty()) break;
      const auto m = moves[rng() % moves.size()];
      pos = advance(pos, Path{}, m, Empty, nullptr);
    }
  }
  if (positions < 10000 || checked < 100) throw std::runtime_error("Insufficient position coverage");
  std::cout << positions << " positions, " << checked << " checks, " << legal << " legal moves verified\n";
}
