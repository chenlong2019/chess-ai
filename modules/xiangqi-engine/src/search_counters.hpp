#pragma once
#include <array>
#include <cstdint>

namespace xiangqi {
// Worker-local totals. Child-search costs are inclusive; nested mechanisms can overlap.
// Rank buckets use one-based search order: 1, 2-4, 5-8, 9-16 and 17+.
// Deep pruning buckets: remaining depth 0, 1, 2, 3, 4+; score gap upper bounds
// (exclusive) 128, 256, 384, 512, 768, 1024, then 1024+.
#define XQ_DIAGNOSTIC_TOTALS(F) \
    F(mainNodes) F(qNodes) F(pvNodes) F(nonPvNodes) F(expandedMain) F(generatedMainMoves) \
    F(stagedMoves) F(stagedFallbacks) F(searchedMainMoves) F(cutoffs) F(firstMoveCutoffs) F(cutoffRankSum) \
    F(ttProbes) F(ttKeyMatches) F(ttRuleKeyMatches) F(ttCutoffs) F(ttLowerCutoffs) F(ttDepthInsufficient) \
    F(ttBoundRejected) F(ttMoveAvailable) F(ttMoveUsedForOrdering) F(ttMoveAbsentFromGenerated) \
    F(ttMoveSearches) F(ttMoveCutoffs) F(ttStores) F(ttReplacements) \
    F(killerSearches) F(killerCutoffs) F(quietSearches) F(quietCutoffs) \
    F(lmrEligible) F(lmrApplied) F(lmrResearch) F(lmrResearchAboveAlpha) F(lmrResearchFailLow) \
    F(lmrResearchFailHigh) F(lmrProbeNodes) F(lmrResearchNodes) F(lmrOriginalDepthSum) \
    F(lmrReducedDepthSum) F(lmrMoveRankSum) F(lmrLocalBest) F(lmrToPvsResearch) F(lmrToPvsResearchNodes) \
    F(pvsEligible) F(pvsZeroWindowSearch) F(pvsResearch) F(pvsResearchFailHigh) \
    F(pvsResearchFailLow) F(pvsResearchInWindow) F(pvsProbeNodes) F(pvsResearchNodes) F(firstMoveNodes) \
    F(pvsWithTtFirst) F(pvsResearchWithTtFirst) \
    F(nmpEligible) F(nmpAttempts) F(nmpFailHigh) F(nmpCutoffs) F(nmpNodes) F(nmpChildDepthSum) \
    F(futilityEligible) F(futilityPrunes) F(reverseFutilityChecks) F(reverseFutilityPrunes) \
    F(razorChecks) F(razorAttempts) F(razorCuts) F(razorNodes) F(lateMovePrunes) \
    F(seeCalls) F(seePositive) F(seeNegative) F(seeCuts) F(seeRecursionNodes) F(deltaPrunes) \
    F(pawnReplyProtections) F(cannonReplyProtections) F(rookFollowupProtections) F(forcedEscapeExtensions) F(rookGuardExtensions) \
    F(returnChecks) F(closedCheckLoops) F(rootCheckPenalties) F(narrowedCheckLoops) F(closedCheckLoopNodes) \
    F(deferredLoopChecks) F(ignoredLoopHints) \
    F(forcingCheckPriorities) F(materialThreatPriorities) F(counterReplyProtections) F(postExchangeProtections) \
    F(singularChecks) F(singularVerifications) F(singularExtensions) F(singularVerificationNodes) \
    F(singularExtendedMoveNodes) F(exchangeLookups) F(exchangeHits) \
    F(ttProbeNs) F(orderingNs) F(generationNs) F(evalNs) F(seeNs) F(nmpNs) F(lmrResearchNs) F(pvsResearchNs) F(qsearchNs)
#define XQ_DIAGNOSTIC_ARRAYS(F) \
    F(mainDepth,65) F(cutoffByRank,5) F(lmrByReduction,4) F(lmrByRank,5) F(lmrRetryByRank,5) \
    F(lmrRetryNodesByRank,5) F(pvsRetryByRank,5) F(historySearches,3) F(historyCutoffs,3) \
    F(futilityPruneDepth,5) F(futilityPruneAlphaGap,7) F(reverseFutilityPruneDepth,5) F(reverseFutilityPruneBetaGap,7) \
    F(razorAttemptDepth,5) F(razorAttemptAlphaGap,7) F(razorCutDepth,5) F(razorCutAlphaGap,7)
struct SearchCounters {
#define XQ_SCALAR(name) std::uint64_t name=0;
    XQ_DIAGNOSTIC_TOTALS(XQ_SCALAR)
#undef XQ_SCALAR
#define XQ_ARRAY(name,count) std::array<std::uint64_t,count> name{};
    XQ_DIAGNOSTIC_ARRAYS(XQ_ARRAY)
#undef XQ_ARRAY
    template<class F> void visitFields(F&& fn) const {
#define XQ_VISIT_SCALAR(name) fn(#name,name);
#define XQ_VISIT_ARRAY(name,count) fn(#name,name);
        XQ_DIAGNOSTIC_TOTALS(XQ_VISIT_SCALAR)
        XQ_DIAGNOSTIC_ARRAYS(XQ_VISIT_ARRAY)
#undef XQ_VISIT_SCALAR
#undef XQ_VISIT_ARRAY
    }
    SearchCounters& operator+=(const SearchCounters& rhs) {
#define XQ_ADD(name) name+=rhs.name;
        XQ_DIAGNOSTIC_TOTALS(XQ_ADD)
#undef XQ_ADD
#define XQ_ADD_ARRAY(name,count) for(std::size_t i=0;i<count;++i) name[i]+=rhs.name[i];
        XQ_DIAGNOSTIC_ARRAYS(XQ_ADD_ARRAY)
#undef XQ_ADD_ARRAY
        return *this;
    }
};
#undef XQ_DIAGNOSTIC_TOTALS
#undef XQ_DIAGNOSTIC_ARRAYS
}
