#pragma once
#include "bitboard.hpp"
#include "eval_weights.hpp"
#include <array>
#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace xiangqi {
inline constexpr char initial[] = "89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321";
inline constexpr int value[] = {0,900,400,200,150,100000,450,100};
inline int kind(int p) { return p > 7 ? p-7 : p; }
inline int side(int p) { return p > 7; } // 0 red, 1 black
inline bool attackingPiece(int p) {
    const int k=kind(p);
    return k==1 || k==2 || k==6 || k==7;
}
struct Move {
    int from=-1, to=-1;
    bool operator==(Move b) const { return from==b.from && to==b.to; }
    std::string code() const;
};
struct Step { int to, block; };
struct Geometry {
    std::array<std::array<std::vector<Step>,90>,15> steps;
    std::array<std::array<std::vector<int>,4>,90> rays;
    std::uint64_t keys[90][15]{}, turnKey{};
    Geometry();
};
const Geometry& geometry();
struct Position {
    std::array<Bitboard,2> own{};
    std::array<Bitboard,15> pieces{}; // Indexed by the coloured piece code (1..14).
    std::array<std::uint16_t,10> ranks{}; // Occupied files per rank.
    std::array<std::uint16_t,9> files{};  // Occupied ranks per file.
    std::array<std::uint8_t,90> cells{};  // Direct square-to-piece lookup.
    std::array<int,2> king{{-1,-1}};
    int turn=0, base=0, attackingPieces=0; // Rooks, horses, cannons and pawns of both sides.
    std::uint64_t hash=0;
    static Position parse(const std::string& board,int turn);
    int make(Move m);
    void undo(Move m,int captured);
    bool check(int color) const;
    // Geometric defenders after a capture; pinned defenders can count for ordering.
    bool captureTargetDefended(Move m) const;
    std::vector<Move> legal(bool capturesOnly=false) const;
    void legal(std::vector<Move>& out,bool capturesOnly=false) const;
    void legal(std::vector<Move>& out,bool capturesOnly,bool inCheck) const;
    void legalCapturesTo(std::vector<Move>& out,int target) const;
    bool hasLegalCaptureTo(int target,bool inCheck) const;
    bool isLegal(Move move) const;
    bool hasLegalMove() const;
    bool hasLegalMove(bool inCheck) const;
    Move firstLegalMove(bool inCheck) const;
    int evaluate() const; // JS reference and the fixed baseline for v1 weights.
    int searchScore() const; // Calibrated classical score, red perspective.
    EvalSample evalSample() const;
};
// Worker-local evaluation state. Notify after every make and undo on its board.
class AttackState {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    explicit AttackState(const Position&);
    ~AttackState();
    void markChanged(Move);
    int evaluate(const Position&) const;
    int searchScore(const Position&) const;
    EvalSample evalSample(const Position&) const;
};
std::uint64_t perft(Position& p,int depth);
struct QStats {
    int seldepth=0;
    std::uint64_t nodes=0, captureLists=0, captures=0, standPatCuts=0, unusedCaptures=0;
    std::uint64_t captureNs=0, unusedCaptureNs=0, evalCalls=0, evalNs=0, evalHits=0;
    // Below-root move lists, including quiescence. Cutoff counts cover main search only.
    std::uint64_t multiMoveLists=0, sortedLists=0, betaCutoffs=0, firstMoveCutoffs=0;
    std::uint64_t mateDistanceCutoffs=0;
    std::uint64_t ttProbes=0, ttHits=0, ttRuleMisses=0, ttCutoffs=0;
    std::uint64_t seeCalls=0, seeCuts=0, seeNs=0, deltaPrunes=0;
    std::uint64_t nullTries=0, nullCutoffs=0;
    std::uint64_t reverseFutilityPrunes=0, razorTries=0, razorCuts=0, futilityPrunes=0, lmpPrunes=0;
    std::uint64_t singularTries=0, singularExtensions=0;
    std::uint64_t mainExpanded=0, lmrTrials=0, lmrResearches=0, pvsTrials=0, pvsResearches=0;
    std::array<std::uint64_t,65> iterationNodes{}; // Indexed by completed depth (1..64).
    std::uint64_t tempoPenalties=0;
    std::uint64_t rootRechecks=0, rootRecheckNodes=0;
    std::uint64_t exchangeSeeds=0,exchangeMs=0,exchangeLookups=0,exchangeHits=0;
    std::uint64_t legalMoveQueries=0, legalMoveCacheHits=0, legalMoveHistoryChecks=0;
};
inline constexpr int nonCaptureLimit=60;
struct StepRecord { Position before; Move move; };
enum class Repetition { none, draw, redResponsible, blackResponsible };
Repetition adjudicateRepetition(const Position& p,const std::vector<StepRecord>& line);
// A sufficient test for interrupting a sequence of long checks/chases.
bool hasChaseTarget(const Position& p,int attacker);
bool stoppedPressure(const std::vector<StepRecord>& line,std::size_t start,int color);
bool bothStoppedPressure(const std::vector<StepRecord>& line,std::size_t start);
class NnueModel;
struct SearchDiagnostics;
// Owned by one serial game/search session, never by a worker or a shared TT.
// Retain only the last published plan for each side. Reset on a new game.
struct GamePlan {
    struct Turn {
        Position root;
        std::uint64_t mode=0;
        std::vector<std::uint64_t> reversible;
        Move played, reply, continuation;
    };
    std::array<Turn,2> sides{};
};
struct Options {
    int depth=32, milliseconds=5000, threads=1;
    std::vector<Move> banned;
    std::vector<std::uint64_t> history;
    std::vector<StepRecord> reversibleHistory;
    const std::atomic<bool>* cancel=nullptr;
    QStats* stats=nullptr; // Optional single-thread diagnostic output.
    EvalWeights weights{}; // Immutable for the lifetime of one search.
    int quietPlies=0; // Consecutive non-capturing half-moves before this position.
    std::shared_ptr<const NnueModel> nnue;
    bool exchangeProbe=true; // Pre-solve selected five-to-four-piece captures.
    bool rootVerification=false; // Recheck a changed best move in time-limited gameplay searches.
    bool explicitRootVerification=false; // A CLI opt-in overrides the short-budget guard.
    bool adaptiveVerification=false; // Experimental time allocation for classical, single-worker rechecks.
    bool threatOrdering=false; // Use the root move when ranking its tactical replies.
    bool cycleSearch=false; // Narrow searches of verified, reversible checking cycles.
    bool tacticalVerification=false; // Keep critical replies at full depth in close classical rechecks.
    bool aspiration=true; // Retry the root depth with wider windows after a bound failure.
    bool ttIsolation=false; // Candidate rechecks use a salted TT namespace.
    bool forwardPruning=false; // Reverse futility, razoring and late quiet pruning.
    bool singularExtension=false; // Extend a TT move after checking its alternatives.
    bool rootHeuristics=false; // Apply root move penalties and avoidable repetition filters.
    bool fixedDepth=false; // Use depth and cancellation as the limits, ignoring milliseconds.
    SearchDiagnostics* diagnostics=nullptr;
    std::uint64_t nodeLimit=0; // Exact visit budget for single-worker comparisons, including verification.
    bool pvs=true, lmr=true, tt=true, nmp=true;
    bool explicitWeights=false; // A v1 file with zero deltas still selects the v1 baseline.

    GamePlan* plan=nullptr; // Optional, caller-owned. The caller serializes searches on it.
    bool opportunities=true, conversion=true, carryPv=true; // Classical gameplay only.
    Move endgameHint; // Advisory root ordering only, never a score or an allowed-move filter.
    bool freshTable=false; // Isolate blind tests from earlier searches in a resident engine.

    void setGameplayPreset(bool enabled) {
        rootVerification=enabled;
        forwardPruning=enabled;
        singularExtension=enabled;
        rootHeuristics=enabled;
    }
};
// Below this whole-move budget an isolated root recheck costs a large share
// of the main iterative search. Gameplay presets opt out of rechecks here;
// an explicit --root-verification 1 still keeps the old behaviour for tests.
inline constexpr int verificationMinBudgetMs=1000;
struct Result { Move best; int score=0, depth=0; std::uint64_t nodes=0; int seldepth=0, workers=0; bool proven=false; };
Result search(const Position& p,Options options);
// Replay actual game moves and derive history-dependent bans for the next turn.
std::vector<Move> repetitionBans(const Position& p,const std::vector<StepRecord>& line);
std::vector<Move> avoidableRepeatingChecks(const Position& p,const std::vector<StepRecord>& line);
// A search preference only. The returned check is still legal.
struct CheckingCycle { Move check; bool resumed=false; };
CheckingCycle checkingCycle(const Position& root,const std::vector<StepRecord>& line);
bool bookMoveAllowed(Position p,Move move,const std::vector<StepRecord>& history);
std::vector<Move> avoidableRepeatedTempoMoves(const Position& p,const std::vector<StepRecord>& line);
Options replay(Position& position,const std::vector<Move>& moves,Options options={});
}

