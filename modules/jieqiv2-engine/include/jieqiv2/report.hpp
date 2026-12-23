#pragma once
#include "search.hpp"
#include <iomanip>
#include <ostream>
#include <stdexcept>
#include <string_view>

namespace jq2 {
// Both the CLI and the app use these presets. Leave the time budget, RNG and
// cancellation function intact when selecting the evaluation policy.
inline void SetProfile(SearchConfig& c, std::string_view name) {
  if (name != "basic" && name != "static" && name != "tactical")
    throw std::invalid_argument("Unknown JQ2 profile");
  c.policy = name == "basic" ? Policy::Basic : Policy::Tactical;
  c.localDepth = name == "static" ? 0 : SearchConfig{}.localDepth;
  c.quiescence = name == "static" ? 0 : SearchConfig{}.quiescence;
}
inline const char* ProfileName(const SearchConfig& c) {
  if (c.policy == Policy::Basic) return "basic";
  return c.localDepth || c.quiescence ? "tactical" : "static";
}
inline void WriteMove(std::ostream& out, Action m) {
  if (m)
    out << "{\"from\":" << m.from << ",\"to\":" << m.to << "}";
  else
    out << "null";
}
inline void WriteReport(std::ostream& out, const SearchResult& r, const SearchConfig& config, bool detailed) {
  const auto& s = r.stats;
  out << std::setprecision(12) << std::boolalpha << "{\"engine\":\"jieqiv2\",\"version\":\"1.0.1\",\"profile\":\""
      << ProfileName(config) << "\",\"best\":";
  WriteMove(out, r.best);
  out << ",\"simulations\":" << s.simulations << ",\"samples\":" << s.samples << ",\"nodes\":" << s.nodes
      << ",\"branches\":" << s.branches << ",\"treeHits\":" << s.treeHits << ",\"depth\":" << s.maxDepth
      << ",\"elapsedMs\":" << s.elapsedMs << ",\"priorDepth\":" << s.priorDepth
      << ",\"priorNodes\":" << s.priorNodes << ",\"threatProbes\":" << s.threatProbes
      << ",\"localNodes\":" << s.localNodes << ",\"quietNodes\":" << s.quietNodes
      << ",\"localHits\":" << s.localHits << ",\"cutoffs\":" << s.cutoffs << ",\"deadline\":" << s.deadline
      << ",\"cancelled\":" << s.cancelled;
  if (detailed) {
    out << ",\"candidates\":[";
    for (const auto& c : r.candidates) {
      if (&c != &r.candidates.front()) out << ',';
      out << "{\"from\":" << c.move.from << ",\"to\":" << c.move.to << ",\"visits\":" << c.visits
          << ",\"mean\":" << c.mean() << ",\"deviation\":" << c.deviation()
          << ",\"provenWin\":" << c.provenWin << ",\"provenLoss\":" << c.provenLoss
          << ",\"mateRisk\":" << c.mateRisk << ",\"prior\":" << c.priorValue << '}';
    }
    out << ']';
  }
  out << '}';
}
}  // namespace jq2
