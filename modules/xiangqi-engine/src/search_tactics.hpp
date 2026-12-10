#pragma once
#include "xiangqi.hpp"
#include <algorithm>

namespace xiangqi::detail {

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
// Apply this only after the whole root iteration has finished within its window.
inline bool shouldPublishIteration(const Options& options,const Result& completed,
                                   const Result& iteration,bool leaderConfirmed) {
    return !options.rootVerification || leaderConfirmed || iteration.depth==options.depth ||
        completed.depth==0 || iteration.best==completed.best;
}

// Both positions are distinct coordinates on one rank or file.
inline unsigned occupiedBetween(unsigned occupancy,int a,int b) {
    return occupancy & ((1u<<std::max(a,b))-(1u<<(std::min(a,b)+1)));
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
inline bool newlyAttacksLooseRook(const Position& pos,Move move) {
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
        if(!pos.captureTargetDefended({move.from,target})) return true;
    }
    return false;
}

}
