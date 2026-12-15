#pragma once
#include "xiangqi.hpp"
#include "search_counters.hpp"

namespace xiangqi {
struct DiagnosticOrderedMove {
    Move move;
    int priority=0, generatedRank=0;
    int score=0, alpha=0, beta=0, reduction=0;
    bool searched=false, completed=false;
    std::uint64_t nodes=0;
};
struct DiagnosticOrdering {
    // One selected main-search node per worker. Unsearched moves have no result.
    std::string board;
    int turn=0, ply=0, depth=0;
    std::vector<DiagnosticOrderedMove> moves;
};
struct DiagnosticRoot {
    Move move;
    int depth=0, attempt=0, rank=0, alpha=0, beta=0, score=0;
    bool completed=false;
    std::uint64_t nodes=0, elapsedUs=0;
};
struct DiagnosticWorker {
    int id=0, seldepth=0;
    std::uint64_t nodes=0, rootCalls=0;
    SearchCounters counters{};
    std::vector<DiagnosticRoot> roots;
    DiagnosticOrdering ordering;
};
enum class Verification { none, shallow, time, budget, completed, partial, timeout, aborted };
struct DiagnosticIteration {
    int depth=0, score=0, publishedDepth=0;
    Move bestMove;
    bool completed=false;
    std::uint64_t nodes=0, nodesDelta=0, elapsedUs=0;
    std::vector<Move> pv;
    int attempts=0, failHigh=0, failLow=0, research=0, fallback=0;
    int initialAlpha=0, initialBeta=0, finalAlpha=0, finalBeta=0;
    std::uint64_t researchNodes=0, researchUs=0;
    int verifyAttempts=0, verifyCompleted=0, verifySkipped=0;
    Verification verification=Verification::none;
    std::uint64_t verifyNodes=0, verifyUs=0, verifyBudgetUs=0;
    std::uint64_t verifyMainUs=0, verifyRemainingUs=0;
    bool verifyExtended=false;
    bool tacticalVerification=false;
    bool verifyTimeout=false, deferred=false, parallelVerification=false, forcingChallenge=false;
    bool pairedEndgame=false, checkingIncumbent=false, rookExchange=false, confirmCheckingLine=false;
    int mainLead=0, captureUpperGap=-1;
    Move previousMove,challenger,protectedReply;
    int oldDepth=0,newDepth=0,previousScore=0,challengerScore=0;
};
struct StrategyReport {
    Move previousPv, focus, taken;
    std::vector<Move> opportunities, retained, lost, atRisk, exchanges, restrictions, advances;
    bool linked=false, ahead=false, pvPriority=false;
};
struct SearchDiagnostics {
    StrategyReport strategy;
    bool deep=false;
    SearchCounters total{};
    std::vector<DiagnosticWorker> workers;
    std::vector<DiagnosticIteration> iterations;
    std::uint64_t rootCalls=0, exchangeSeeds=0, exchangeUs=0;
    // Set when a caller elects to collect this diagnostic again.
    void reset() { const bool mode=deep; *this={}; deep=mode; }
};
}
