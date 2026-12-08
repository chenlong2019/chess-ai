#include "score.hpp"

namespace xiangqi {
namespace {
// Standalone evaluations also provide a full-board reference for the search cache.
struct FullAttackMap {
    int attacks[2][90]{}, cheapest[2][90]{}, moves[90]{}, counts[2][8]{};
    bool screens[2][90]{};
    int cannonTargets[90][4]{};
    int phase=0, placement=0;

    explicit FullAttackMap(const Position& pos) {
        const auto& g=geometry();
        const auto& cells=pos.cells;
        const auto& king=pos.king;
        for(int s=0;s<90;++s) {
            int p=cells[s];
            if(!p) continue;
            int k=kind(p),c=side(p);
            placement+=(c?-1:1)*detail::placementBonus(p,s);
            ++counts[c][k];
            phase+=k==1?2:(k==2||k==6);
            auto mark=[&](int to) {
                ++attacks[c][to];
                auto& v=cheapest[c][to];
                if(!v || value[k]<v) v=value[k];
            };
            if(k==1 || k==6) for(int d=0;d<4;++d) {
                bool screen=false;
                for(int to:g.rays[s][d]) {
                    int target=cells[to];
                    if(k==6 && screen && !target) { screens[c][to]=true; continue; }
                    if(k==1 || screen) mark(to);
                    if(!target) { ++moves[s]; continue; }
                    if(k==6 && !screen) { screen=true; continue; }
                    moves[s]+=side(target)!=c;
                    if(k==6) cannonTargets[s][d]=to+1;
                    break;
                }
            }
            if(k==5 && s%9==king[1-c]%9 && detail::blockers(pos,s,king[1-c])==0) mark(king[1-c]);
            for(auto st:g.steps[p][s]) {
                if(st.block>=0 && cells[st.block]) continue;
                mark(st.to);
                moves[s]+=!cells[st.to] || side(cells[st.to])!=c;
            }
        }
    }
    bool attacked(int c,int s) const { return attacks[c][s]!=0; }
    bool cheaper(int c,int s,int k) const { return cheapest[c][s]<value[k]; }
    int pressure(const Position&,int c,int s) const { return std::min(2,attacks[c][s]); }
    bool screened(int c,int s) const { return screens[c][s]; }
    int mobility(const Position&,int,int s) const { return moves[s]; }
    template<class F> void forCannonTarget(int s,F visit) const {
        for(int to:cannonTargets[s]) if(to) visit(to-1);
    }
    int exposure(const Position& pos) const {
        int total=0;
        for(int s=0;s<90;++s) {
            const int p=pos.cells[s], k=kind(p), c=side(p);
            if(p && k!=5 && attacked(1-c,s))
                total+=(c?1:-1)*detail::exposurePenalty(k,attacked(c,s),cheaper(1-c,s,k));
        }
        return total;
    }
    template<class F> void forActivePiece(const Position& pos,int eg,F visit) const {
        for(int s=0;s<90;++s) {
            const int p=pos.cells[s], k=kind(p);
            if(p && k!=3 && k!=4 && (k!=7 || eg)) visit(s,p);
        }
    }
};
}
int Position::evaluate() const { return detail::scorePosition(*this,FullAttackMap(*this)); }
EvalSample Position::evalSample() const { return detail::samplePosition(*this,FullAttackMap(*this)); }
}
