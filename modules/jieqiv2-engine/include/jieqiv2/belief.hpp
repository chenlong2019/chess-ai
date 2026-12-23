#pragma once
#include "types.hpp"
#include <memory>

namespace jq2 {
using Distribution = std::array<double, Kinds>;
struct Constraints {
  std::array<Mask, Pieces> allowed;
  Constraints() { allowed.fill(AllKinds); }
};
struct HiddenPieceBelief {
  Mask possible = 0;
  Distribution probabilities{};
  double expected = 0, variance = 0;
};
namespace detail {
struct CountPlan;
struct BeliefFactory;
}  // namespace detail
class BeliefState {
  std::array<Inventory, 2> remaining_{};
  std::array<HiddenPieceBelief, Pieces> pieces_{};
  std::array<std::shared_ptr<const detail::CountPlan>, 2> plans_{};
  Constraints constraints_;
  Hash source_ = 0, fingerprint_ = 0;
  BeliefState() = default;
  friend struct detail::BeliefFactory;
  friend class WorldSampler;

 public:
  const Inventory& remaining(Color c) const { return remaining_[Red(c)]; }
  const HiddenPieceBelief& operator[](PieceId id) const { return pieces_.at(id); }
  const Constraints& constraints() const { return constraints_; }
  Hash source() const { return source_; }
  Hash fingerprint() const { return fingerprint_; }
  double entropy(Color side) const;
};
BeliefState BuildBelief(const Observation&, const Constraints& = {});
BeliefState UpdateBelief(const Observation& before, Action, const Observation& after,
                         const BeliefState& prior);
std::vector<Action> GenerateCandidateActions(const Observation&, const BeliefState&);
// Probability of the first move's geometry, before seeing its revealed face.
Distribution PosteriorForAction(const Observation&, const BeliefState&, Action);
}  // namespace jq2
