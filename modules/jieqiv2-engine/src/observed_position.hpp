#pragma once
#include "jieqiv2/referee.hpp"

namespace jq2::detail {
// Used by observation validation and the sampler only. Unknowns remain Empty
// until sampling. King safety and repetition do not depend on those faces.
FullGameState refereeProjection(const Observation&);
}  // namespace jq2::detail
