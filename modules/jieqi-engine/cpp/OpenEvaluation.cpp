#include "Model.hpp"
#include <algorithm>
#include <cmath>

namespace jieqi {
namespace {
// Only for positions already face up when the search starts. The reveal
// distributions and the hidden-piece evaluator retain their original scale.
struct Value {
  int base, mobility, center, advance, crossed, late;
};
constexpr Value values[] = {
  {900, 9, 9,  1,   0,  10},  // rook
  {325, 9, 3,  4,  15,  28},  // horse
  {160, 6, 3,  2,  12,   0},  // elephant
  {170, 7, 6,  1,   5,   0},  // advisor
  {420, 3, 3, -4, -16, -28},  // cannon
  { 65, 6, 0,  5,  62,  30},  // pawn
};

struct SideScore {
  int points = 0, attackers = 0, largest = 0, second = 0;
  void threaten(int loss) {
    // Only one man can be taken per move. The player to move can often
    // save one, but is still vulnerable to a fork.
    points -= 6 + 3 * loss;
    if (loss > largest) { second = largest; largest = loss; }
    else if (loss > second) second = loss;
  }
  int total(bool toMove) const {
    return points + 25 * attackers + 35 * std::max(0, attackers - 1)
        - (toMove ? 6 * largest + 16 * second : 38 * largest);
  }
};
}  // namespace

int evaluateOpen(const Position& pos, bool red, int ply) {
  if (pos.result == Draw) return 0;
  if (pos.result != Playing) return (pos.result == RedWins) == red ? Win - ply : ply - Win;
  const auto& b = pos.board;
  int king[2]{}, occupied[Squares], count = 0;
  for (int i = 0; i < Squares; ++i) {
    if (!b[i]) continue;
    occupied[count++] = i;
    if (b[i].kind == King) king[b[i].red] = i;
  }
  SideScore sides[2];
  if (pos.check) sides[!pos.red].points += 52;
  // Track the cheapest geometric attacker (in hundreds), or 10 for none.
  std::array<unsigned char, Squares> cost;
  cost.fill(10);
  std::array<bool, Squares> defended{};
  for (int n = 0; n < count; ++n) {
    const int from = occupied[n];
    const Piece p = b[from];
    const int enemy = king[!p.red], file = enemy % Files, row = enemy / Files;
    const int center = 4 - std::abs(from % Files - 4);
    const int advance = p.red ? 9 - from / Files : from / Files;
    auto& side = sides[p.red];
    int moves = 0, pressure = 0;
    bool attacks = false;
    auto control = [&](int to, bool canMove) {
      const Piece target = b[to];
      if (target) {
        if (target.red == p.red) defended[to] = true;
        else cost[to] = std::min<int>(cost[to], Material[p.kind] / 100);
      }
      if (canMove && (!target || target.red != p.red)) ++moves;
      const int f = to % Files, r = to / Files;
      if (f < 3 || f > 5) return;
      if (p.red ? r <= 2 : r >= 7) {
        attacks = true;
        pressure += 5;
        if (std::abs(file - f) + std::abs(row - r) == 1) pressure += 5;
      } else if (p.red ? r >= 7 : r <= 2) pressure += 3;
    };
    if (p.kind == Rook || p.kind == Cannon) {
      for (int delta : {-Files, Files, -1, 1}) {
        bool screen = false;
        for (int to = from + delta; to >= 0 && to < Squares; to += delta) {
          if (std::abs(delta) == 1 && to / Files != from / Files) break;
          if (p.kind == Cannon && !screen) {
            if (b[to]) screen = true;
            else ++moves;
            continue;
          }
          // A cannon controls squares past the screen but cannot move
          // there without a target.
          control(to, p.kind == Rook || bool(b[to]));
          if (b[to]) break;
        }
      }
    } else {
      for (int to : steps(p, from)) {
        if ((p.kind == Horse || p.kind == Elephant) && !reaches(b, p, from, to)) continue;
        control(to, true);
      }
    }
    if (p.kind == King) {
      side.points += 8 * center - 12 * advance;
      continue;
    }
    side.attackers += attacks;
    const auto& v = values[p.kind];
    side.points += v.base + moves * v.mobility + center * v.center + advance * v.advance
        + (advance >= 5 ? v.crossed : 0) + (count <= 14 ? v.late : 0) + pressure;
    if (p.kind == Pawn) {
      if (advance >= 7) side.points += 20;
      if (advance == 9) side.points -= 50;
      if (std::abs(from % Files - file) + std::abs(from / Files - row) <= 2) side.points += 28;
    }
  }
  for (int n = 0; n < count; ++n) {
    const int at = occupied[n];
    const auto p = b[at];
    if (p.kind == King || cost[at] == 10) continue;
    const int loss = Material[p.kind] / 100 - (defended[at] ? cost[at] : 0);
    sides[p.red].threaten(std::max(0, loss));
  }
  return sides[red].total(red == pos.red) - sides[!red].total(red != pos.red);
}
}  // namespace jieqi
