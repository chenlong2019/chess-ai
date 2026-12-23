#include "jieqiv2/sampling.hpp"
#include "belief_internal.hpp"
#include "observed_position.hpp"
#include <algorithm>
#include <cmath>
#include <limits>
#include <numeric>
#include <utility>

namespace jq2 {
using detail::require;
namespace {
// 3 choices for each non-pawn count and 6 for pawns. A remaining inventory
// uniquely determines the next slot in a fixed ordering. The state space is 1458.
constexpr int Radix[] = {1, 3, 9, 27, 81, 243};
constexpr int States = 1458;
int pack(const Inventory& stock) { return std::inner_product(stock.begin(), stock.end(), Radix, 0); }
int count(const Inventory& stock) { return std::accumulate(stock.begin(), stock.end(), 0); }
Hash factorial(int n) {
  Hash value = 1;
  for (int i = 2; i <= n; ++i) value *= i;
  return value;
}
Hash combinations(const Inventory& stock) {
  Hash value = factorial(count(stock));
  for (int n : stock) value /= factorial(n);
  return value;
}
void moments(HiddenPieceBelief& b) {
  double second = 0;
  for (int k = 0; k < Kinds; ++k) {
    if (b.probabilities[k] > 0) b.possible |= Mask(1u << k);
    const auto v = jieqi::Material[k];
    b.expected += v * b.probabilities[k];
    second += v * v * b.probabilities[k];
  }
  b.variance = std::max(0.0, second - b.expected * b.expected);
}
void checkSource(const Observation& o, const BeliefState& b) {
  ValidateObservation(o);
  require(b.source() == ObservationHash(o), "Belief belongs to a different observation");
}
}  // namespace

// Counts distinguish assignments of kinds, not permutations of identical pieces.
// A plain shuffled bag is exact and cheaper on the normal, unconstrained path.
struct detail::CountPlan {
  std::array<PieceId, 15> ids{};
  std::array<Mask, 15> masks{};
  int n = 0;
  std::array<Hash, States> ways{};
  Hash solve(Inventory& stock, int index, int packed) {
    if (index == n) return 1;
    Hash& value = ways[packed];
    if (value != std::numeric_limits<Hash>::max()) return value;
    value = 0;
    for (int k = 0; k < Kinds; ++k)
      if (stock[k] && (masks[index] & (1 << k))) {
        --stock[k];
        value += solve(stock, index + 1, packed - Radix[k]);
        ++stock[k];
      }
    return value;
  }
  CountPlan(const Observation& o, Color c, const Constraints& limits, Inventory stock,
            std::array<HiddenPieceBelief, Pieces>& out) {
    for (int j = 0; j < 15; ++j) {
      const auto id = Id(c, j);
      if (!o.pieces[id].visibleType) {
        ids[n] = id;
        masks[n++] = limits.allowed[id];
      }
    }
    ways.fill(std::numeric_limits<Hash>::max());
    ways[0] = 1;
    const int start = pack(stock);
    const Hash total = solve(stock, 0, start);
    require(total > 0, "No inventory-compatible hidden assignment");
    std::array<Hash, States> prefixes{};
    prefixes[start] = 1;
    for (int code = start; code > 0; --code)
      if (prefixes[code]) {
        Inventory left{};
        for (int k = 0; k < Kinds; ++k) left[k] = (code / Radix[k]) % (Stock[k] + 1);
        const int j = n - count(left);
        for (int k = 0; k < Kinds; ++k)
          if (left[k] && (masks[j] & (1 << k))) {
            const int child = code - Radix[k];
            if (ways[child] == 0) continue;
            prefixes[child] += prefixes[code];
            out[ids[j]].probabilities[k] += double(prefixes[code] * ways[child]) / total;
          }
      }
  }
  void sample(FullGameState& g, Inventory left, Random& rng) const {
    int code = pack(left);
    for (int j = 0; j < n; ++j) {
      Hash ticket = rng.below(ways[code]);
      for (int k = 0; k < Kinds; ++k)
        if (left[k] && (masks[j] & (1 << k))) {
          const auto weight = ways[code - Radix[k]];
          if (ticket >= weight) {
            ticket -= weight;
            continue;
          }
          g.pieces[ids[j]].type = PieceType(k);
          --left[k];
          code -= Radix[k];
          break;
        }
    }
  }
};

double BeliefState::entropy(Color side) const {
  const auto& left = remaining(side);
  const auto& plan = plans_[Red(side)];
  return std::log2(double(plan ? plan->ways[pack(left)] : combinations(left)));
}
BeliefState BuildBelief(const Observation& o, const Constraints& limits) {
  ValidateObservation(o);
  return detail::BeliefFactory::fromValidated(o, limits);
}
BeliefState detail::BeliefFactory::fromValidated(const Observation& o, const Constraints& limits) {
  BeliefState b;
  b.source_ = ObservationHash(o);
  b.fingerprint_ = Mix(0x4a513242454c4945ULL);
  b.constraints_ = limits;
  for (Color c : {Color::Black, Color::Red}) {
    auto& stock = b.remaining_[Red(c)];
    stock = Stock;
    bool limited = false;
    for (int j = 0; j < 15; ++j) {
      const auto i = Id(c, j);
      const auto seen = o.pieces[i].visibleType;
      const Mask mask = limits.allowed[i];
      require(mask && mask <= AllKinds, "Empty or invalid kind mask");
      if (seen) {
        require((mask & Bit(*seen)) && --stock[*seen] >= 0, "Observed face contradicts inventory constraint");
        b.pieces_[i].probabilities[*seen] = 1;
        b.constraints_.allowed[i] = AllKinds;
      } else if (mask != AllKinds)
        limited = true;
      detail::combine(b.fingerprint_, seen ? 64 + int(*seen) : int(mask));
    }
    detail::combine(b.fingerprint_, pack(stock));
    if (limited) b.plans_[Red(c)] = std::make_shared<detail::CountPlan>(o, c, limits, stock, b.pieces_);
    const int slots = count(stock);
    for (int j = 0; j < 15; ++j) {
      const auto id = Id(c, j);
      auto& slot = b.pieces_[id];
      if (!o.pieces[id].visibleType && !limited) {
        for (int k = 0; k < Kinds; ++k) slot.probabilities[k] = double(stock[k]) / slots;
      }
      moments(slot);
    }
  }
  return b;
}
BeliefState UpdateBelief(const Observation& before, Action a, const Observation& after,
                         const BeliefState& prior) {
  const auto choices = GenerateCandidateActions(before, prior);
  require(std::any_of(choices.begin(), choices.end(), [&](Action m) { return Same(m, a); }),
          "Illegal update action");
  ValidateObservation(after);
  require(before.viewer == after.viewer && before.config.key() == after.config.key() &&
              before.turn == Other(after.turn) && after.moves.size() == before.moves.size() + 1 &&
              Same(a, after.moves.back().action) && OnBoard(a.from) && OnBoard(a.to) &&
              before.board[a.from] == after.moves.back().mover &&
              before.board[a.to] == after.moves.back().captured,
          "Expected one move from the same viewer");
  for (std::size_t i = 0; i < before.moves.size(); ++i)
    require(detail::eventCode(before.moves[i]) == detail::eventCode(after.moves[i]), "Changed move prefix");
  const auto& last = after.moves.back();
  require(last.revealed == before.pieces[last.mover].covered() &&
              last.capturedHidden == (last.captured != None && before.pieces[last.captured].covered()) &&
              after.quiet == (last.captured == None ? before.quiet + 1 : 0),
          "Invalid move effects");
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto& old = before.pieces[i];
    const auto& now = after.pieces[i];
    const int square = i == last.mover ? a.to : i == last.captured ? -1 : old.square;
    require(now.square == square, "Unrelated piece moved");
    if (old.visibleType)
      require(old.visibleType == now.visibleType, "Known face changed");
    else if (i != last.mover && i != last.captured && (old.alive() || !after.result))
      require(!now.visibleType, "Unrelated face revealed");
  }
  return detail::BeliefFactory::fromValidated(after, prior.constraints());
}
std::vector<Action> GenerateCandidateActions(const Observation& o, const BeliefState& b) {
  checkSource(o, b);
  if (o.result) return {};
  return detail::candidateMoves(detail::projection(o));
}
Distribution PosteriorForAction(const Observation& o, const BeliefState& b, Action a) {
  const auto candidates = GenerateCandidateActions(o, b);
  if (std::none_of(candidates.begin(), candidates.end(), [&](Action m) { return Same(m, a); })) return {};
  // Origin moves have likelihood one for every feasible face. Only the reveal
  // provides new identity evidence. Never condition a cannon move on drawing a cannon.
  return b[o.board[a.from]].probabilities;
}

WorldSampler::WorldSampler(const Observation& o, const BeliefState& b) : belief(b) {
  checkSource(o, b);
  base = detail::refereeProjection(o);
}
FullGameState WorldSampler::sample(Random& rng) const {
  FullGameState g = base;
  for (Color c : {Color::Black, Color::Red}) {
    const auto& stock = belief.remaining(c);
    if (const auto& plan = belief.plans_[Red(c)]) {
      plan->sample(g, stock, rng);
      continue;
    }
    std::array<PieceType, 15> pool{};
    int size = 0;
    for (int k = 0; k < Kinds; ++k)
      for (int j = 0; j < stock[k]; ++j) pool[size++] = PieceType(k);
    for (int j = 0; j < 15; ++j) {
      auto& p = g.pieces[Id(c, j)];
      if (p.type != jieqi::Empty) continue;
      const auto at = rng.below(size);
      p.type = pool[at];
      pool[at] = pool[--size];
    }
  }
  g.worldHash = RuleHash(g);
  return g;
}
FullGameState SampleWorld(const Observation& o, const BeliefState& b, Hash seed) {
  Random rng(seed);
  return WorldSampler(o, b).sample(rng);
}
}  // namespace jq2
