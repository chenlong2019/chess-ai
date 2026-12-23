#include "JQ2Core.hpp"
#include "jieqiv2/report.hpp"
#include <locale>
#include <sstream>

// One translation unit for the sibling module keeps CocoaPods sources inside
// this pod and avoids the Search.cpp / search.cpp collision on Apple volumes.
// The shared JQ1 primitives are compiled exactly once by the existing pod.
#include "../../jieqiv2-engine/src/referee.cpp"
#include "../../jieqiv2-engine/src/observation.cpp"
#include "../../jieqiv2-engine/src/belief.cpp"
#include "../../jieqiv2-engine/src/evaluator.cpp"
#include "../../jieqiv2-engine/src/search.cpp"

namespace jieqi {
std::string analyzeV2(const std::string& observation, const std::string& profile, int timeMs,
                      const Cancelled& cancelled) {
  if (timeMs < 1 || timeMs > 1000 || (cancelled && cancelled())) return "null";
  jq2::SearchConfig config;
  jq2::SetProfile(config, profile);
  config.timeMs = timeMs;
  config.cancelled = cancelled;
  const auto view = jq2::ParseObservation(observation);
  const auto result = jq2::GetBestAction(view, jq2::BuildBelief(view), config);
  if (result.stats.cancelled) return "null";
  std::ostringstream out;
  out.imbue(std::locale::classic());
  jq2::WriteReport(out, result, config, true);
  return out.str();
}
}  // namespace jieqi
