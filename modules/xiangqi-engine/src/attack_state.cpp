#include "attack_geometry.hpp"
#include "score.hpp"
#include <type_traits>

namespace xiangqi {
using attack::Squares;
namespace {
int phaseWeight(int p) {
    const int k=kind(p);
    return k==1?2:(k==2 || k==6);
}
}

struct AttackState::Impl {
    // Record touched squares between evaluations. If a move was undone before
    // the next cache miss, the comparison against previous discards it.
    Squares pending;
    std::array<std::uint8_t,90> previous{};
    Squares targets[90], screens[90];
    Squares groups[15], controlled[2], cannonScreen[2];
    Squares cheaperThan[2][8];
    int counts[2][8]{}, phase=0, placement=0;

    void refresh(const Position& pos) {
        const auto& pieces=pos.pieces;
        Squares changed, lines, legs, eyes;
        unsigned dirtyGroups=0;
        bool kingMoved=false;
        while(pending.any()) {
            const int s=pending.pop(), old=previous[s], p=pos.cells[s];
            if(old==p) continue;
            previous[s]=p;
            kingMoved |= kind(old)==5 || kind(p)==5;
            if(old) {
                --counts[side(old)][kind(old)];
                phase-=phaseWeight(old);
                placement-=(side(old)?-1:1)*detail::placementBonus(old,s);
                dirtyGroups |= 1u<<old;
            }
            if(p) {
                ++counts[side(p)][kind(p)];
                phase+=phaseWeight(p);
                placement+=(side(p)?-1:1)*detail::placementBonus(p,s);
                changed.set(s);
            }
            if(!old || !p) {
                const auto& deps=attack::dependencies(s);
                lines |= deps.line;
                legs |= deps.horseLeg;
                eyes |= deps.elephantEye;
            }
        }
        const Squares kings=pieces[5]|pieces[12];
        if(kingMoved) changed |= kings;
        if(pos.king[0]%9==pos.king[1]%9) changed |= lines & kings;
        changed |= lines & (pieces[1]|pieces[8]|pieces[6]|pieces[13]);
        changed |= legs & (pieces[2]|pieces[9]);
        changed |= eyes & (pieces[3]|pieces[10]);
        const Squares occupied=pos.own[0]|pos.own[1];
        while(changed.any()) {
            const int s=changed.pop(), p=pos.cells[s], k=kind(p);
            dirtyGroups |= 1u<<p;
            if(k==1 || k==6) {
                const auto reach=attack::lineReach(s,pos.ranks[s/9],pos.files[s%9]);
                targets[s]=k==1?reach.direct:reach.beyond & occupied;
                if(k==6) screens[s]=reach.beyond & ~occupied;
            } else {
                targets[s]=attack::stepAttacks(pos,s);
                if(k==5) {
                    const int other=pos.king[1-side(p)];
                    if(s%9==other%9 && detail::blockers(pos,s,other)==0) targets[s].set(other);
                }
            }
        }
        for(int c=0;c<2;++c) {
            if(!(dirtyGroups & (0xfeu<<(7*c)))) continue;
            Squares sideMap;
            // Each group adds its coverage after recording the cheaper groups.
            static_assert(value[7]<value[4] && value[4]<value[3] && value[3]<value[2] &&
                          value[2]<value[6] && value[6]<value[1] && value[1]<value[5],
                          "Update the attack-group ordering when material values change");
            mergeGroup<7>(pos,c,dirtyGroups,sideMap);
            mergeGroup<4>(pos,c,dirtyGroups,sideMap);
            mergeGroup<3>(pos,c,dirtyGroups,sideMap);
            mergeGroup<2>(pos,c,dirtyGroups,sideMap);
            mergeGroup<6>(pos,c,dirtyGroups,sideMap);
            mergeGroup<1>(pos,c,dirtyGroups,sideMap);
            mergeGroup<5>(pos,c,dirtyGroups,sideMap);
            controlled[c]=sideMap;
        }
    }

    template<int k> void mergeGroup(const Position& pos,int c,unsigned dirty,Squares& sideMap) {
        const int p=k+7*c;
        if(dirty & (1u<<p)) {
            groups[p]={};
            if constexpr(k==6) cannonScreen[c]={};
            pos.pieces[p].forEach([&](int s) {
                groups[p] |= targets[s];
                if constexpr(k==6) cannonScreen[c] |= screens[s];
            });
        }
        cheaperThan[c][k]=sideMap;
        sideMap |= groups[p];
    }
    bool attacked(int c,int s) const { return controlled[c].has(s); }
    bool screened(int c,int s) const { return cannonScreen[c].has(s); }
    bool cheaper(int c,int s,int k) const { return cheaperThan[c][k].has(s); }
    int pressure(const Position& pos,int c,int s) const {
        if(!attacked(c,s)) return 0;
        int count=0;
        for(int k=1;k<=7;++k) if(groups[k+7*c].has(s)) {
            auto sources=pos.pieces[k+7*c];
            while(sources.any()) if(targets[sources.pop()].has(s) && ++count==2) return 2;
        }
        return count;
    }
    int mobility(const Position& pos,int c,int s) const { return (targets[s] & ~pos.own[c]).count(); }
    template<class F> void forCannonTarget(int s,F visit) const {
        targets[s].forEach(visit);
    }
    int exposure(const Position& pos) const {
        int total=0;
        for(int c=0;c<2;++c) {
            auto threats=pos.own[c] & controlled[1-c] & ~pos.pieces[5+7*c];
            while(threats.any()) {
                const int s=threats.pop(), k=kind(pos.cells[s]);
                total+=(c?1:-1)*detail::exposurePenalty(k,attacked(c,s),cheaper(1-c,s,k));
            }
        }
        return total;
    }
    template<int k,class F> void visitKind(const Position& pos,F& visit) const {
        pos.pieces[k].forEach([&](int s){ visit(s,std::integral_constant<int,k>{}); });
        pos.pieces[k+7].forEach([&](int s){ visit(s,std::integral_constant<int,k+7>{}); });
    }
    template<class F> void forActivePiece(const Position& pos,int eg,F visit) const {
        visitKind<1>(pos,visit);
        visitKind<2>(pos,visit);
        visitKind<5>(pos,visit);
        visitKind<6>(pos,visit);
        if(eg) visitKind<7>(pos,visit);
    }
};

AttackState::AttackState(const Position& pos):impl(std::make_unique<Impl>()) {
    impl->pending=pos.own[0]|pos.own[1];
    impl->refresh(pos);
}
AttackState::~AttackState()=default;
void AttackState::markChanged(Move m) {
    impl->pending.set(m.from);
    impl->pending.set(m.to);
}
int AttackState::evaluate(const Position& pos) const {
    impl->refresh(pos);
    return detail::scorePosition(pos,*impl);
}
EvalSample AttackState::evalSample(const Position& pos) const {
    impl->refresh(pos);
    return detail::samplePosition(pos,*impl);
}
}
