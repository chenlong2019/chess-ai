#include "score.hpp"

namespace xiangqi {
namespace {
// Standalone evaluations also provide a full-board reference for the search cache.
struct FullAttackMap {
    // Low seven bits identify the attacking kinds. The high bit means that
    // at least two pieces attack the square, even if they are of the same kind.
    std::uint8_t attacks[2][90]{}, moves[90]{}, cannonTargets[90][4]{};
    bool screens[2][90]{};
    int counts[2][8]{}, placement=0;

    explicit FullAttackMap(const Position& pos) {
        const auto& g=geometry();
        const auto& cells=pos.cells;
        const auto& king=pos.king;
        (pos.own[0]|pos.own[1]).forEach([&](int s) {
            int p=cells[s];
            int k=kind(p),c=side(p);
            placement+=detail::signedPlacement(p,s);
            ++counts[c][k];
            const auto kindBit=1u<<(k-1);
            auto mark=[&](int to) {
                auto& mask=attacks[c][to];
                mask |= kindBit | (unsigned(mask!=0)<<7);
            };
            if(k==1) {
                int mobile=0;
                for(const auto& ray:g.rays[s]) for(int to:ray) {
                    mark(to);
                    const int target=cells[to];
                    if(target) {
                        mobile+=side(target)!=c;
                        break;
                    }
                    ++mobile;
                }
                moves[s]=mobile;
                return;
            }
            if(k==6) {
                for(int d=0;d<4;++d) {
                    bool screen=false;
                    for(int to:g.rays[s][d]) {
                        if(!screen) { screen=cells[to]!=0; continue; }
                        if(!cells[to]) { screens[c][to]=true; continue; }
                        mark(to);
                        cannonTargets[s][d]=to+1;
                        break;
                    }
                }
                return;
            }
            if(k==5 && s%9==king[1-c]%9 && detail::blockers(pos,s,king[1-c])==0) mark(king[1-c]);
            for(auto st:g.steps[p][s]) {
                if(st.block>=0 && cells[st.block]) continue;
                mark(st.to);
                if(k==2) moves[s]+=!cells[st.to] || side(cells[st.to])!=c;
            }
        });
    }
    bool attacked(int c,int s) const { return attacks[c][s]!=0; }
    bool cheaper(int c,int s,int k) const {
        static constexpr auto cheaperKinds=[] {
            std::array<unsigned,8> masks{};
            for(int victim=1;victim<=7;++victim) for(int attacker=1;attacker<=7;++attacker)
                if(value[attacker]<value[victim]) masks[victim] |= 1u<<(attacker-1);
            return masks;
        }();
        return (attacks[c][s]&cheaperKinds[k])!=0;
    }
    bool linked(const Position& pos,int from,int to) const {
        const int piece=pos.cells[from];
        if(kind(piece)==1) return detail::blockers(pos,from,to)==0;
        for(auto step:geometry().steps[piece][from])
            if(step.to==to && !pos.cells[step.block]) return true;
        return false;
    }
    int enemyPalaceControl(int c) const {
        int covered=0;
        for(int row=c?7:0;row<(c?10:3);++row) for(int x=3;x<=5;++x)
            covered+=attacked(c,row*9+x);
        return covered;
    }
    int pressure(const Position&,int c,int s) const { return (attacks[c][s]!=0)+(attacks[c][s]>>7); }
    bool screened(int c,int s) const { return screens[c][s]; }
    int kingExitBonus(const Position& pos,int c,int s,int eg) const {
        int unsafe=0,free=0;
        for(auto step:geometry().steps[5+7*c][s]) {
            if(attacked(1-c,step.to) || screened(1-c,step.to)) ++unsafe;
            else if(!pos.cells[step.to]) ++free;
        }
        return -5*unsafe+(eg*free+4)/8;
    }
    int mobility(const Position&,int,int s) const { return moves[s]; }
    int endgameHorse(const Position& pos,int c,int s,int eg) const {
        const int king=pos.king[1-c];
        int bonus=0;
        for(auto step:geometry().steps[2][s]) {
            if(pos.cells[step.block]) continue;
            const int x=step.to%9,y=step.to/9;
            if(std::abs(x-king%9)+std::abs(y-king/9)<=1 && x>=3 && x<=5 && (c?y>=7:y<=2))
                bonus+=eg;
            if(!pos.cells[step.to] && !attacked(1-c,step.to)) bonus+=2;
        }
        return bonus;
    }
    template<class F> void forCannonThreat(const Position& pos,int enemy,int s,F visit) const {
        for(int target:cannonTargets[s]) if(target) {
            const int p=pos.cells[target-1], k=kind(p);
            if(side(p)==enemy && (k==1 || k==2 || k==6)) visit(target-1,k==1);
        }
    }
    int exposure(const Position& pos) const {
        int total=0;
        (pos.own[0]|pos.own[1]).forEach([&](int s) {
            const int p=pos.cells[s], k=kind(p), c=side(p);
            if(k!=5 && attacked(1-c,s))
                total+=(c?1:-1)*detail::exposurePenalty(k,attacked(c,s),cheaper(1-c,s,k));
        });
        return total;
    }
    template<class F> void forActivePiece(const Position& pos,int eg,F visit) const {
        auto active=pos.pieces[1]|pos.pieces[8]|pos.pieces[2]|pos.pieces[9]|
                    pos.pieces[5]|pos.pieces[12]|pos.pieces[6]|pos.pieces[13];
        if(eg) active|=pos.pieces[7]|pos.pieces[14];
        active.forEach([&](int s) { visit(s,pos.cells[s]); });
    }
};
}
int Position::evaluate() const { return detail::scorePosition(*this,FullAttackMap(*this)); }
int Position::searchScore() const { return detail::scorePosition<false,true>(*this,FullAttackMap(*this)); }
EvalSample Position::evalSample() const { return detail::samplePosition(*this,FullAttackMap(*this)); }
}
