#pragma once
#include "belief.hpp"
#include "referee.hpp"

namespace jq2 {
// The generated state is synthetic. Only simulation, the referee and tests consume it.
class WorldSampler {
  BeliefState belief;
  FullGameState base;

 public:
  WorldSampler(const Observation&, const BeliefState&);
  FullGameState sample(Random&) const;
};
FullGameState SampleWorld(const Observation&, const BeliefState&, Hash seed);
}  // namespace jq2
