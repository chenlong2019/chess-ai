#pragma once
#include "jieqiv2/search.hpp"
#include "common.hpp"
#include <chrono>
#include <memory>

namespace jq2::detail {
struct Interrupted {};
class Budget {
  using Clock = std::chrono::steady_clock;
  Clock::time_point start = Clock::now();
  const SearchConfig& config;
  SearchStats& stats;

 public:
  Budget(const SearchConfig& c, SearchStats& s) : config(c), stats(s) {}
  double elapsed() const { return std::chrono::duration<double, std::milli>(Clock::now() - start).count(); }
  void poll() {
    if (config.cancelled && config.cancelled()) {
      stats.cancelled = true;
      throw Interrupted{};
    }
    if (config.timeMs == 0 && config.iterations > 0) return;
    if (elapsed() >= config.timeMs - std::min(5.0, config.timeMs * 0.05)) {
      stats.deadline = true;
      throw Interrupted{};
    }
  }
};
struct Evaluator {
  const SearchConfig& config;
  SearchStats& stats;
  Budget& budget;
  struct Tactical;
  std::unique_ptr<Tactical> local;
  Evaluator(const SearchConfig&, SearchStats&, Budget&);
  ~Evaluator();
  // Policy only receives actor-visible positions. No determinization or best line is returned.
  double value(const Observation& o, const BeliefState& b);
  void checkRoot(const Observation&, const BeliefState&, std::vector<ActionStats>&);
};
}  // namespace jq2::detail
