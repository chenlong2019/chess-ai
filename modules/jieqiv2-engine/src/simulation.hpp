#pragma once
#include "jieqiv2/sampling.hpp"
#include <stdexcept>

namespace jq2::detail {
// There is deliberately no accessor for the underlying hypothetical deal.
class Simulation {
  FullGameState state;

 public:
  Simulation(const WorldSampler& sampler, Random& rng) : state(sampler.sample(rng)) {}
  Observation view(Color player) const { return BuildObservation(state, player); }
  Color turn() const { return state.turn; }
  TerminalResult apply(Action action) {
    const auto transition = ApplyAction(state, action);
    if (!transition.accepted) throw std::logic_error("Candidate rejected by simulated referee");
    return transition.result;
  }
};
}  // namespace jq2::detail
