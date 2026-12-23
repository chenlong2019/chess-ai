#pragma once
#include "belief.hpp"
#include <functional>

namespace jq2 {
enum class Policy { Basic, Tactical };
struct SearchConfig {
  int timeMs = 1000;
  // iterations > 0 with timeMs == 0 uses an exact iteration budget. Two zeroes
  // request the immediate, observation-only legal fallback.
  int iterations = 0;
  Hash seed = 0x6a09e667f3bcc909ULL;
  Policy policy = Policy::Tactical;
  double exploration = 0.30;
  double risk = 0.0;
  double priorWeight = 8;
  int maxTreeDepth = 16;
  int maxNodes = 4096;
  int localDepth = 1, quiescence = 2;
  std::function<bool()> cancelled;
};
struct ActionStats {
  Action move;
  int visits = 0;
  double valueSum = 0, squareSum = 0;
  int priority = 0, observableFeature = 0;
  bool provenWin = false, provenLoss = false;
  double priorValue = 0;
  double mateRisk = 0;  // probability of an immediate visible mating reply
  double mean() const { return visits ? valueSum / visits : 0; }
  double deviation() const;
};
struct SearchStats {
  int simulations = 0, samples = 0, nodes = 0, branches = 0, treeHits = 0, maxDepth = 0;
  int threatProbes = 0, priorDepth = 0;
  std::uint64_t priorNodes = 0;
  std::uint64_t localNodes = 0, quietNodes = 0, localHits = 0, cutoffs = 0;
  double elapsedMs = 0;
  bool deadline = false, cancelled = false;
};
struct SearchResult {
  Action best;
  std::vector<ActionStats> candidates;
  SearchStats stats;
  Hash rootKey = 0;
};
Hash InformationKey(const Observation&, const BeliefState&);
SearchResult GetBestAction(const Observation&, const BeliefState&, const SearchConfig& = {});
}  // namespace jq2
