#pragma once
#include "Model.hpp"
#include <cmath>
#include <limits>
#include <utility>

namespace jieqi {
// A mate sentinel is suitable for deterministic minimax, but averaging
// 100000 over a single lucky reveal can make even a lost rook look cheap.
// Keep normal positions linear through two rooks. Approach the ceiling
// monotonically. Reserve a pawn below the win base for mate distance.
constexpr int RevealWin = 4 * Material[Rook];
inline double revealValue(double score) {
  const double magnitude = std::abs(score);
  constexpr double linear = 2 * Material[Rook], tail = RevealWin - linear - Material[Pawn];
  if (magnitude <= linear) return score;
  const double excess = magnitude - linear;
  const double scaled = magnitude >= Win - MaxDepth - MaxExtraPlies
      ? RevealWin - (Win - magnitude) : linear + tail * excess / (tail + excess);
  return std::copysign(scaled, score);
}

struct Bag {
  Counts counts;
  int size = 0, total = 0;
  explicit Bag(const Counts& source) : counts(source) {
    for (int i = 0; i < 6; ++i) {
      size += counts[i];
      total += counts[i] * Material[i];
    }
  }
  void remove(Kind k) {
    if (k == Empty) return;
    --counts[k]; --size; total -= Material[k];
  }
  double mean() const { return size ? double(total) / size : 0; }
  double probability(Kind k) const { return k == Empty ? 1 : size ? double(counts[k]) / size : 0; }
  double remaining(Kind k) const {
    if (k == Empty) return mean();
    return size > 1 && counts[k] ? double(total - Material[k]) / (size - 1) : 0;
  }
  template<typename F> void each(bool hidden, F visit) const {
    if (!hidden) { visit(Empty); return; }
    for (int i = 0; i < 6; ++i) if (counts[i]) visit(static_cast<Kind>(i));
  }
};
struct Line {
  Position board;
  Path history;
  std::size_t root, branch;
  double ownMean;
  std::vector<Move> replies;
  std::size_t searched = 0;
  double minimum = std::numeric_limits<double>::infinity();
  // Public second-ply scores seed the move ordering for later iterations.
  std::vector<std::pair<double, Move>> ranked{};
};

void deepen(const Input&, Analysis&, std::vector<Line>&, const Cancelled& expired);
}  // namespace jieqi
