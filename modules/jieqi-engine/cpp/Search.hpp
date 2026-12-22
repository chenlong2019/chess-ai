#pragma once
#include "Model.hpp"
#include <limits>
#include <utility>

namespace jieqi {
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
