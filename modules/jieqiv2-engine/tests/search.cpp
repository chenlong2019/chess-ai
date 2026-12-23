#include "test.hpp"
#include "jieqiv2/search.hpp"
#include <cmath>
#include <numeric>
#include <type_traits>
namespace test {
static_assert(std::is_same_v<decltype(&GetBestAction),
                             SearchResult (*)(const Observation&, const BeliefState&, const SearchConfig&)>);
static_assert(!std::is_convertible_v<FullGameState, Observation>);
static SearchResult analyze(const FullGameState& g, SearchConfig c) {
  const auto o = BuildObservation(g, g.turn);
  auto r = GetBestAction(o, BuildBelief(o), c);
  if (g.result) {
    CHECK(!r.best && r.candidates.empty());
    return r;
  }
  CHECK(ValidateTrueAction(g, r.best));
  CHECK(r.candidates.size() == GenerateLegalActionsForWorld(g).size());
  int visits = 0;
  for (const auto& a : r.candidates) {
    CHECK(ValidateTrueAction(g, a.move));
    CHECK(std::abs(a.mean()) <= 1.00000001 && std::isfinite(a.deviation()));
    visits += a.visits;
  }
  CHECK(visits == r.stats.simulations && r.stats.nodes <= c.maxNodes);
  return r;
}
static void sameSearch(const SearchResult& a, const SearchResult& b) {
  CHECK(a.rootKey == b.rootKey && Same(a.best, b.best));
  CHECK(a.stats.simulations == b.stats.simulations && a.stats.nodes == b.stats.nodes);
  CHECK(a.candidates.size() == b.candidates.size());
  for (std::size_t i = 0; i < a.candidates.size(); ++i) {
    const auto& x = a.candidates[i];
    const auto& y = b.candidates[i];
    CHECK(Same(x.move, y.move) && x.visits == y.visits && x.valueSum == y.valueSum &&
          x.squareSum == y.squareSum);
  }
}
void search() {
  const auto start = CreateInitialState({}, 1);
  SearchConfig c;
  CHECK(c.timeMs == 1000);
  c.timeMs = 0;
  c.iterations = 600;
  for (const auto policy : {Policy::Basic, Policy::Tactical}) {
    c.policy = policy;
    const auto a = analyze(start, c);
    CHECK(a.stats.simulations == 600 && a.stats.samples == 600 && a.stats.treeHits > 0 &&
          a.stats.maxDepth >= 2);
    CHECK(a.candidates.size() == 44 && a.candidates.back().visits > 0);
    sameSearch(a, analyze(CreateInitialState({}, 708), c));
    if (policy == Policy::Tactical) {
      CHECK(a.stats.priorDepth == 2 && a.stats.priorNodes > 0);
      CHECK(a.stats.threatProbes > 44 && a.stats.localNodes > 0);
    } else
      CHECK(!a.stats.priorDepth && !a.stats.threatProbes && !a.stats.localNodes);
    std::cout << "600 iterations, nodes " << a.stats.nodes << ", depth " << a.stats.maxDepth << ", "
              << a.stats.elapsedMs << " ms\n";
    auto d = ordered();
    auto game = CreateFromDeal({}, d);
    std::swap(d[0], d[1]);
    auto other = CreateFromDeal({}, d);
    move(game, {64, 1});
    move(other, {64, 1});
    sameSearch(analyze(game, c), analyze(other, c));
    const auto o = BuildObservation(game, R);
    rejects([&] { GetBestAction(o, BuildBelief(o), c); });
    auto win = position({{31, 85}, {15, 4}, {26, 49}, {16, 10}, {23, 18}});
    const auto r = analyze(win, c);
    move(win, r.best);
    CHECK(win.result.winner == R && r.candidates[0].provenWin);
    analyze(win, c);
    auto unique = position({{31, 85}, {15, 3}, {0, 4}});
    CHECK(Same(analyze(unique, c).best, {85, 86}));
  }
  auto limited = BuildObservation(start, R);
  Constraints knowledge;
  knowledge.allowed[1] = Bit(jieqi::Rook);
  auto posterior = BuildBelief(limited, knowledge);
  auto conditional = GetBestAction(limited, posterior, c);
  CHECK(!conditional.stats.priorDepth && ValidateTrueAction(start, conditional.best));
  CHECK(conditional.rootKey != InformationKey(limited, BuildBelief(limited)));
  sameSearch(conditional, GetBestAction(limited, posterior, c));
  c.maxNodes = 1;
  CHECK(analyze(start, c).stats.nodes == 1);
  c.maxNodes = 4096;
  c.iterations = 0;
  auto empty = analyze(start, c);
  CHECK(empty.stats.simulations == 0 && empty.stats.deadline);
  c.timeMs = 35;
  auto timed = analyze(start, c);
  CHECK(timed.stats.deadline && timed.stats.simulations > 0 && timed.stats.elapsedMs < 350);
  int calls = 0;
  c.timeMs = 1000;
  c.cancelled = [&]() { return ++calls > 4; };
  const auto preflight = analyze(start, c);
  CHECK(preflight.stats.cancelled && !preflight.stats.deadline && preflight.stats.simulations == 0);
  c.priorWeight = 0;  // Exercise cancellation after the root checks, in a partial rollout.
  calls = 0;
  c.cancelled = [&]() { return ++calls > 75; };
  auto cancelled = analyze(start, c);
  CHECK(cancelled.stats.cancelled && !cancelled.stats.deadline && cancelled.stats.simulations > 0);
  c.cancelled = []() { return true; };
  CHECK(analyze(start, c).stats.simulations == 0);
  c.iterations = -1;
  rejects([&] { analyze(start, c); });
}
}  // namespace test
