#pragma once
#include <array>
#include <cmath>
#include <cstddef>

namespace xiangqi {
// These are deltas on top of the original static evaluation. The order is the
// model v1 schema used by the CLI and the offline trainer.
enum EvalFeature {
    rookMobility, horseMobility, cannonRookTarget, cannonMinorTarget, exposedRook,
    exposedMinor, highPawn, lowPawn, protectedPawn, kingSupport, evalFeatureCount
};
inline constexpr std::array<const char*,evalFeatureCount> evalFeatureNames{
    "rook_mobility","horse_mobility","cannon_rook_target","cannon_minor_target",
    "exposed_rook","exposed_minor","high_pawn","low_pawn","protected_pawn","king_support"
};
using EvalWeights=std::array<double,evalFeatureCount>;
inline constexpr double maxEvalWeight=64;
struct EvalSample {
    int base=0;
    std::array<int,evalFeatureCount> features{};
    int weighted(const EvalWeights& weights) const {
        double delta=0;
        for(std::size_t i=0;i<weights.size();++i) delta+=features[i]*weights[i];
        return base+static_cast<int>(std::floor(delta+.5));
    }
};
}
