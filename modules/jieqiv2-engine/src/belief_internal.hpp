#pragma once
#include "jieqiv2/belief.hpp"
#include "common.hpp"

namespace jq2::detail {
// Only used after validation or by observations freshly produced by the simulated referee.
struct BeliefFactory {
  static BeliefState fromValidated(const Observation&, const Constraints&);
};
inline Hash informationKey(const BeliefState& b) {
  Hash h = b.source();
  combine(h, b.fingerprint());
  return h;
}
inline std::vector<Action> candidateMoves(const jieqi::Position& projected) {
  return jieqi::orderedMoves(projected, 0);
}
}  // namespace jq2::detail
