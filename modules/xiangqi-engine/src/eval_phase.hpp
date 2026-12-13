#pragma once
#include "xiangqi.hpp"
#include <algorithm>
#include <cstdlib>

namespace xiangqi {
// Weights for the classical evaluator. Keep them a function of the board so
// the same position reached by transposition always has the same score.
struct EvalPhase {
    static constexpr int full=16;
    int opening, endgame;
    int middlegame() const { return full-opening-endgame; }
    // Middlegame is the baseline. Round the combined adjustment once,
    // symmetrically for swapped colours.
    int adjustment(int early,int late) const {
        const int delta=early*opening+late*endgame;
        return (delta<0?-1:1)*((std::abs(delta)+full/2)/full);
    }
};

inline EvalPhase classicalPhase(const Position& pos,int material,int pawns,int guards) {
    int opening=0;
    if(material>8) {
        int home=0;
        for(int c=0;c<2;++c) for(int x:{1,7}) {
            const int rank=c?0:81, offset=7*c;
            home+=pos.cells[rank+(x==1?0:8)]==1+offset;
            home+=pos.cells[rank+x]==2+offset;
            home+=pos.cells[(c?18:63)+x]==6+offset;
        }
        // Early exchanges cap the opening weight. Without exchanges the
        // last three undeveloped pieces taper the development penalty.
        opening=std::min({EvalPhase::full,2*(material-8),5*home});
    }
    // Below eight units, each missing horse/cannon adds six steps, a rook
    // twelve. Pawns and pairs of guards delay the transition on busy boards.
    const int endgame=std::clamp(6*(8-material)-pawns-(guards+1)/2,0,EvalPhase::full);
    return {opening,endgame};
}

// Diagnostics have no attack map. Search reuses its incremental counts.
inline EvalPhase classicalPhase(const Position& pos) {
    const int guards=(pos.own[0]|pos.own[1]).count()-pos.attackingPieces-2;
    const int pawns=(pos.pieces[7]|pos.pieces[14]).count();
    const int rooks=(pos.pieces[1]|pos.pieces[8]).count();
    return classicalPhase(pos,pos.attackingPieces+rooks-pawns,pawns,guards);
}
}
