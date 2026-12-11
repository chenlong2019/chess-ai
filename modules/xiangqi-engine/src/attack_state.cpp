#include "attack_geometry.hpp"
#include "score.hpp"
#include <type_traits>
#ifdef XIANGQI_PROFILE_PIECES
#include "piece_profile.hpp"
#endif

namespace xiangqi {
using attack::Squares;
namespace {
struct PieceChange {
    unsigned group;
    int phase;
};
constexpr auto changeByPiece=[] {
    std::array<PieceChange,15> table{};
    for(int color=0;color<2;++color) for(int k=1;k<=7;++k) {
        const int p=7*color+k;
        table[p]={1u<<p,k==1?2:(k==2 || k==6)};
    }
    return table;
}();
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
            const auto& before=changeByPiece[old];
            const auto& after=changeByPiece[p];
            dirtyGroups |= before.group | after.group;
            phase+=after.phase-before.phase;
            placement+=detail::signedPlacement(p,s)-detail::signedPlacement(old,s);
            kingMoved |= old==5 || old==12 || p==5 || p==12;
            if(old) --counts[side(old)][kind(old)];
            if(p) {
                ++counts[side(p)][kind(p)];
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
        const Squares rooks=pieces[1]|pieces[8], cannons=pieces[6]|pieces[13];
        const Squares sliding=changed|lines;
        (sliding&rooks).forEach([&](int s) {
            dirtyGroups|=1u<<pos.cells[s];
            targets[s]=attack::lineReach(s,pos.ranks[s/9],pos.files[s%9]).direct;
        });
        const auto occupied=pos.own[0]|pos.own[1];
        (sliding&cannons).forEach([&](int s) {
            dirtyGroups|=1u<<pos.cells[s];
            const auto beyond=attack::lineReach(s,pos.ranks[s/9],pos.files[s%9]).beyond;
            targets[s]=beyond&occupied;
            screens[s]=beyond&~occupied;
        });
        changed=changed&~(rooks|cannons);
        if(kingMoved) changed |= kings;
        if(pos.king[0]%9==pos.king[1]%9) changed |= lines & kings;
        changed |= legs & (pieces[2]|pieces[9]);
        changed |= eyes & (pieces[3]|pieces[10]);
        changed.forEach([&](int s) {
            const int p=pos.cells[s];
            dirtyGroups|=1u<<p;
            targets[s]=attack::stepAttacks(pos,s);
            if(kind(p)==5) {
                const int other=pos.king[1-side(p)];
                if(s%9==other%9 && detail::blockers(pos,s,other)==0) targets[s].set(other);
            }
        });
        Squares{dirtyGroups}.forEach([&](int p) {
            Squares merged;
            if(kind(p)==6) {
                Squares screen;
                pos.pieces[p].forEach([&](int s) { merged|=targets[s]; screen|=screens[s]; });
                cannonScreen[side(p)]=screen;
            } else {
                pos.pieces[p].forEach([&](int s) { merged|=targets[s]; });
            }
            groups[p]=merged;
        });
        for(int c=0;c<2;++c) {
            if(!(dirtyGroups & (0xfeu<<(7*c)))) continue;
            // Accumulate coverage in material-value order. Nothing is cheaper than a pawn.
            static_assert(value[7]<value[4] && value[4]<value[3] && value[3]<value[2] &&
                          value[2]<value[6] && value[6]<value[1] && value[1]<value[5],
                          "Update the attack-group ordering when material values change");
            const auto* group=groups+7*c;
            auto& less=cheaperThan[c];
            less[4]=group[7];
            less[3]=less[4]|group[4];
            less[2]=less[3]|group[3];
            less[6]=less[2]|group[2];
            less[1]=less[6]|group[6];
            less[5]=less[1]|group[1];
            controlled[c]=less[5]|group[5];
        }
    }
    bool attacked(int c,int s) const { return controlled[c].has(s); }
    bool screened(int c,int s) const { return cannonScreen[c].has(s); }
    int kingExitBonus(const Position& pos,int c,int s,int eg) const {
        // Each palace fits in one word. A flying-general target is in the other.
        const Squares exits=c?Squares{targets[s].lo,0}:Squares{0,targets[s].hi};
        const Squares unsafe=exits & (controlled[1-c]|cannonScreen[1-c]);
        const Squares free=exits & ~(unsafe|pos.own[0]|pos.own[1]);
        return -5*unsafe.count()+(eg*free.count()+4)/8;
    }
    bool cheaper(int c,int s,int k) const { return cheaperThan[c][k].has(s); }
    bool linked(const Position&,int from,int to) const { return targets[from].has(to); }
    int enemyPalaceControl(int c) const {
        // The black palace starts at square 3 in lo, the red at square 66 in hi.
        constexpr std::uint64_t rows=7u | (7u<<9) | (7u<<18);
        constexpr Squares enemyPalace[]={{rows<<3,0},{0,rows<<2}};
        return (controlled[c]&enemyPalace[c]).count();
    }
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
    int endgameHorse(const Position& pos,int c,int s,int eg) const {
        const int enemy=1-c, king=pos.king[enemy];
        const Squares safe=targets[s] & ~(pos.own[c]|pos.own[enemy]|controlled[enemy]);
        const Squares nearExits=targets[s] & attack::stepAttacks(pos,king);
        // No two destinations of one horse are 64 squares apart, so folding
        // the two words together preserves the population count of any subset.
        const int safeMoves=Squares{safe.lo|safe.hi,0}.count();
        const int palaceMoves=Squares{nearExits.lo|nearExits.hi,0}.count()+targets[s].has(king);
        return 2*safeMoves+eg*palaceMoves;
    }
    template<class F> void forCannonThreat(const Position& pos,int enemy,int s,F visit) const {
        const auto* pieces=pos.pieces.data()+7*enemy;
        (targets[s] & (pieces[1]|pieces[2]|pieces[6])).forEach([&](int to) {
            visit(to,pos.cells[to]==1+7*enemy);
        });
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
#ifdef XIANGQI_PROFILE_PIECES
        piece_profile::GroupTimer timer(k);
#endif
        pos.pieces[k].forEach([&](int s){ visit(s,std::integral_constant<int,k>{}); });
        pos.pieces[k+7].forEach([&](int s){ visit(s,std::integral_constant<int,k+7>{}); });
    }
    template<class F> void forActivePiece(const Position& pos,int eg,F visit) const {
#ifdef XIANGQI_PROFILE_PIECES
        piece_profile::counters.beginEvaluation();
#endif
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
