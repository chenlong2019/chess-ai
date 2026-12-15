#pragma once
#include "attack_geometry.hpp"
#include "search_diagnostics.hpp"
#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <optional>

namespace xiangqi::detail {

inline constexpr int pairedRootDepth=7, pairedEndgameDepth=9;
inline constexpr int closeRootMargin=value[7]/4;

// A reversible check costs time on the board. Keep drawn and proven results
// unchanged, and never turn an advantage into a draw or an evaluation into mate.
struct CheckDiscount {
    int cost, mateThreshold;

    int score(int raw) const {
        if(!raw || std::abs(raw)>=mateThreshold) return raw;
        return std::max(raw-cost,raw>0?1:1-mateThreshold);
    }

    // First raw score for which score(raw) >= bound. Both plateaus (the
    // smallest win and the worst non-mate score) start at their own bound.
    int threshold(int bound) const {
        if(bound==1 || bound==1-mateThreshold || std::abs(bound)>=mateThreshold) return bound;
        return std::min(bound+cost,bound>0?mateThreshold:0);
    }
};

// All comparisons on a move draw from one balance. A late comparison can
// borrow against a fixed reserve. A negative balance records that borrowing.
struct VerificationBudget {
    using Duration=std::chrono::steady_clock::duration;
    using Ms=std::chrono::milliseconds;

    static bool measure(const Options& options,bool learned) {
        return options.adaptiveVerification && options.rootVerification && !options.fixedDepth &&
            options.threads==1 && !learned && !options.nnue;
    }

    Duration window(Ms moveTime,Duration timeLeft,Duration work,DiagnosticIteration& row) {
        constexpr Ms normalMax{150},forcingMax{600};
        if(!balance) balance=std::min(row.forcingChallenge?forcingMax:normalMax,moveTime*15/100);
        const auto regular=row.forcingChallenge?*balance:std::min<Duration>(*balance,normalMax);
        auto available=regular;
        // Work includes every aspiration retry, excluding any earlier pair.
        // Zero means the current iteration is ineligible for the experiment.
        if(work>Duration::zero() && timeLeft<=2*work && *balance>=Duration::zero()) {
            available+=std::min(Ms{300},moveTime/4);
            row.verifyExtended=regular<timeLeft && available>regular;
        }
        return std::min(timeLeft,available);
    }
    void charge(Duration spent) { *balance-=spent; }
private:
    std::optional<Duration> balance;
};

// Only called for a completed pair. A clear main-search lead corroborated
// by a smaller independent win does not require a third search.
inline bool needsRootConfirmation(int mainLead,int verifiedLead,bool lowBudget=false,bool forcing=false) {
    if(verifiedLead<=0 || std::max(mainLead,verifiedLead)>=closeRootMargin) return false;
    // Another pair at this cost would not fit. An immediate threat can
    // break a narrow tie in confidence, never a tie in the actual scores.
    if(!lowBudget || 2*mainLead<closeRootMargin) return true;
    return !forcing && 2*verifiedLead<closeRootMargin;
}

// For a completed pair, judge two corroborating leads independently of
// elapsed time. Parallel probes can finish in less than half the allowance
// even if the next iteration will not fit. Require stronger main support
// after depth seven, or a well-supported offer to exchange rooks.
inline bool supportedPairedWin(const DiagnosticIteration& row) {
    if(row.verification!=Verification::completed || row.checkingIncumbent) return false;
    const int lead=row.challengerScore-row.previousScore;
    if(row.depth==pairedRootDepth)
        return 4*row.mainLead>=closeRootMargin && 4*lead>=3*closeRootMargin;
    if(!row.pairedEndgame || row.depth<=pairedRootDepth || row.depth>pairedEndgameDepth) return false;
    if(2*row.mainLead>=closeRootMargin && 4*lead>=3*closeRootMargin) return true;
    return row.rookExchange && 4*row.mainLead>=3*closeRootMargin && lead>0 &&
           row.mainLead+lead>=closeRootMargin;
}

// In a sparse ending, a threat against a loose piece can look better
// than continuing a check for a single iteration. Require a second win
// for a non-capturing, non-checking switch below half a pawn.
inline bool confirmEndgameCheck(const Position& root,const DiagnosticIteration& row) {
    if(!row.checkingIncumbent || row.depth<=pairedRootDepth || row.depth>pairedEndgameDepth ||
       row.verification!=Verification::completed || row.challengerScore<=row.previousScore ||
       std::max(row.mainLead,row.challengerScore-row.previousScore)>=2*closeRootMargin ||
       root.cells[row.challenger.to]) return false;
    auto next=root;
    next.make(row.challenger);
    return !next.check(next.turn);
}

enum class RootBound { exact, upper, lower };
struct RootCandidate {
    Result result;
    RootBound bound=RootBound::upper;
};
inline RootBound rootBound(int score,int alpha,int beta) {
    if(score<=alpha) return RootBound::upper;
    if(score>=beta) return RootBound::lower;
    return RootBound::exact;
}
inline Result bestCompletedRoot(const std::vector<RootCandidate>& candidates,int depth) {
    RootCandidate best;
    for(const auto& candidate:candidates) {
        if(candidate.result.depth!=depth) continue; // A fail-high can leave other slots unsearched.
        // A worker may have searched against another candidate's exact score.
        // A fail-low tied with that score cannot establish an equally good move.
        const bool exactTie=candidate.result.score==best.result.score &&
            candidate.bound==RootBound::exact && best.bound!=RootBound::exact;
        if(!best.result.depth || candidate.result.score>best.result.score || exactTie) best=candidate;
    }
    return best.result;
}
// Only nominate the previous capture for an independent comparison. Its
// fail-low is an upper bound, never evidence that it beats the incumbent.
inline int captureUpperGap(const std::vector<RootCandidate>& candidates,Move displaced,const Result& leader) {
    for(const auto& c:candidates) {
        if(c.result.depth!=leader.depth || !(c.result.best==displaced) || c.bound!=RootBound::upper) continue;
        const int gap=leader.score-c.result.score;
        return gap>=0 && gap<=closeRootMargin?gap:-1;
    }
    return -1;
}
// A narrow win can require another consecutive, complete comparison. A
// repeated main-search move alone never establishes a verified change.
struct RootPublication {
    Result completed;

    void publish(const Options& options,const Result& iteration,bool proven,bool mayDefer,
                 DiagnosticIteration& row) {
        const bool verified=row.verification==Verification::completed;
        const bool repeated=pendingDepth==iteration.depth-1 && pendingLeader==iteration.best;
        // A quiet alternative can miss the continuation of a checking line.
        // Budget pressure alone must not waive the extra confirmation here.
        const bool lowBudget=row.verifyBudgetUs && 2*row.verifyUs>=row.verifyBudgetUs &&
            (!row.checkingIncumbent || row.forcingChallenge);
        const bool supported=options.threads==2 && row.parallelVerification && supportedPairedWin(row);
        row.deferred=verified && !supported && mayDefer && options.threads>1 && iteration.depth<options.depth &&
            !repeated && (row.confirmCheckingLine || needsRootConfirmation(row.mainLead,
                row.challengerScore-row.previousScore,lowBudget,row.forcingChallenge));
        pendingDepth=row.deferred?iteration.depth:0;
        if(row.deferred) {
            pendingLeader=iteration.best;
            return;
        }
        // Reaching the target depth waives only the extra wait above. Budget,
        // time and interruption cannot substitute for a finished pair.
        if(options.rootVerification && completed.depth && !(iteration.best==completed.best) &&
           !proven && !verified && row.verification!=Verification::shallow) return;
        completed=iteration;
        completed.proven=proven;
    }
private:
    Move pendingLeader;
    int pendingDepth=0;
};

// Both positions are distinct coordinates on one rank or file.
inline unsigned occupiedBetween(unsigned occupancy,int a,int b) {
    return occupancy & ((1u<<std::max(a,b))-(1u<<(std::min(a,b)+1)));
}

// Before a legal quiet reply. A home-side cannon under rook attack may
// counterattack along its own rook's line. Moving off that line or shuffling
// an already advanced cannon does not justify searching every escape in full.
inline bool rookBackedCannonReply(const Position& pos,Move move) {
    const int from=move.from, file=from%9, rank=from/9, us=7*pos.turn;
    if(pos.cells[from]!=6+us || pos.cells[move.to] || (pos.turn?rank>=5:rank<5)) return false;
    const auto direct=attack::lineReach(from,pos.ranks[rank],pos.files[file]).direct;
    if(!(direct & pos.pieces[1+7*(1-pos.turn)]).any()) return false;
    // Legality guarantees a clear path to the destination. Once the cannon
    // vacates its square the same rook must still cover it, on either side.
    auto support=direct & pos.pieces[1+us];
    while(support.any()) {
        const int rook=support.pop();
        if(move.to/9==rank ? rook/9==rank : rook%9==file) return true;
    }
    return false;
}

// After a non-capturing move, with the other side now to play.
inline bool crossedPawn(const Position& pos,int square,int mover) {
    return pos.cells[square]==7+7*mover && (mover?square/9>=5:square/9<=4);
}

inline bool adjacentEnemyRook(const Position& pos) {
    const int king=pos.king[pos.turn];
    auto rooks=pos.pieces[1+7*(1-pos.turn)];
    while(rooks.any()) {
        const int rook=rooks.pop();
        if(std::abs(king/9-rook/9)+std::abs(king%9-rook%9)==1) return true;
    }
    return false;
}

inline bool onlyKingEscape(const Position& pos,const std::vector<Move>& legal) {
    return legal.size()==1 && legal.front().from==pos.king[pos.turn] && !pos.cells[legal.front().to];
}

// After a quiet reply. A pawn attacking a major piece or a minor attacking a
// rook can force a response even if the target is defended. For other targets
// require a loose piece. Confirm the attacker can legally take its target.
inline bool threatensMaterial(const Position& pos,Move move) {
    const int k=kind(pos.cells[move.to]);
    if(k!=1 && k!=2 && k!=6 && k!=7) return false;
    Bitboard attacks;
    if(k==1 || k==6) {
        const auto reach=attack::lineReach(move.to,pos.ranks[move.to/9],pos.files[move.to%9]);
        attacks=k==1?reach.direct:reach.beyond;
    } else attacks=attack::stepAttacks(pos,move.to);
    const auto* enemy=pos.pieces.data()+7*pos.turn;
    auto targets=attacks & (enemy[1]|enemy[2]|enemy[6]);
    if(!targets.any()) return false;
    Position attacker=pos;
    attacker.turn^=1;
    attacker.hash^=geometry().turnKey;
    while(targets.any()) {
        const int target=targets.pop();
        // Sliding along an existing line does not create a new threat.
        if((k==1 || k==6) && (target/9==move.from/9 || target%9==move.from%9)) continue;
        const Move take{move.to,target};
        if(!attacker.isLegal(take)) continue;
        if(k==7 || (k!=1 && enemy[1].has(target)) || !attacker.captureTargetDefended(take)) return true;
    }
    return false;
}

enum class QuietThreat { none, check, material };
// Called only for a generated quiet move near the root. Repetition bans can
// further restrict the evasion list. Do not promote an exposed attacker.
inline QuietThreat quietThreat(const Position& pos,Move move,std::vector<Move>& evasions) {
    Position next=pos;
    next.make(move);
    if(next.check(next.turn)) {
        next.legal(evasions,false,true);
        return evasions.size()<=1?QuietThreat::check:QuietThreat::none;
    }
    return threatensMaterial(next,move) && !next.hasLegalCaptureTo(move.to,false)
        ?QuietThreat::material:QuietThreat::none;
}

// After the checking rook moves again, look for a threat to a horse or cannon.
inline bool rookTargetsMinor(const Position& pos,int square) {
    const auto reach=attack::lineReach(square,pos.ranks[square/9],pos.files[square%9]);
    const int offset=7*pos.turn;
    return (reach.direct & (pos.pieces[2+offset]|pos.pieces[6+offset])).any();
}

// Only for a legal root candidate. A rook must create a *new* attack on
// an undefended minor. Shuffling along the same line does not qualify.
inline bool forcingRootMove(const Position& root,Move move) {
    if(root.cells[move.to]) return true;
    Position after=root;
    after.make(move);
    if(after.check(after.turn)) return true;
    if(kind(root.cells[move.from])!=1) return false;
    const int offset=7*after.turn;
    const auto reach=attack::lineReach(move.to,after.ranks[move.to/9],after.files[move.to%9]);
    auto targets=reach.direct & (after.pieces[2+offset]|after.pieces[6+offset]);
    while(targets.any()) {
        const int target=targets.pop();
        if(target/9==move.from/9 || target%9==move.from%9) continue;
        // After the hypothetical capture the intermediate square is empty.
        if(!root.captureTargetDefended({move.from,target})) return true;
    }
    return false;
}

// Before a legal rook move. The rook occupies its general's open file,
// threatening an advisor that the opposing general cannot recapture on.
inline bool generalSupportsRookThreat(const Position& pos,Move move) {
    if(kind(pos.cells[move.from])!=1 || pos.cells[move.to]) return false;
    const int file=move.to%9,rank=move.to/9,king=pos.king[pos.turn];
    if(move.from%9==file || file!=king%9 || occupiedBetween(pos.files[file],king/9,rank)) return false;
    auto guards=pos.pieces[4+7*(1-pos.turn)];
    while(guards.any()) {
        const int guard=guards.pop();
        if(guard%9==file && !occupiedBetween(pos.files[file],rank,guard/9)) return true;
    }
    return false;
}

// Before a legal move: a general can pin an enemy piece to its file without giving check.
inline bool createsFlyingGeneralPin(const Position& pos,Move move) {
    if(move.from!=pos.king[pos.turn] || pos.cells[move.to]) return false;
    const int file=move.to%9, enemy=1-pos.turn, other=pos.king[enemy];
    if(move.from%9==file || other%9!=file) return false;
    const int rank=move.to/9, otherRank=other/9;
    const unsigned blockers=occupiedBetween(pos.files[file],rank,otherRank);
    if(!blockers || (blockers&(blockers-1))) return false;
    const int blockerRank=Bitboard{blockers}.pop();
    const int piece=pos.cells[blockerRank*9+file];
    // Before crossing the river a pawn cannot leave its file in any case.
    return side(piece)==enemy && (kind(piece)!=7 || (enemy ? blockerRank>=5 : blockerRank<=4));
}

// Called before a legal move. The rook must open a new line to an undefended enemy rook.
// For an exchange offer, also require a legal capture and a legal recapture.
inline bool newlyAttacksLooseRook(const Position& pos,Move move,bool requireExchange=false) {
    if(kind(pos.cells[move.from])!=1 || pos.cells[move.to]) return false;
    auto targets=pos.pieces[1+7*(1-pos.turn)];
    while(targets.any()) {
        const int target=targets.pop();
        const bool sameRank=target/9==move.to/9;
        if(!sameRank && target%9!=move.to%9) continue;
        if(sameRank ? move.from/9==move.to/9 : move.from%9==move.to%9) continue;
        const unsigned blockers=sameRank
            ? occupiedBetween(pos.ranks[target/9],move.to%9,target%9)
            : occupiedBetween(pos.files[target%9],move.to/9,target/9);
        if(blockers) continue;
        // After the hypothetical capture the intermediate square is empty again.
        // Its occupancy is equivalent to going from the original square to target.
        if(pos.captureTargetDefended({move.from,target})) continue;
        if(!requireExchange) return true;
        Position next=pos;
        next.make(move);
        const Move take{target,move.to};
        if(next.check(next.turn) || !next.isLegal(take)) continue;
        next.make(take);
        if(next.hasLegalCaptureTo(move.to,next.check(next.turn))) return true;
    }
    return false;
}

inline bool endgameRookExchange(const Position& root,Move move) {
    return root.attackingPieces<=6 && newlyAttacksLooseRook(root,move,true);
}

}
