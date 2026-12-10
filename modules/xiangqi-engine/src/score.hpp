#pragma once
#include "xiangqi.hpp"
#include <algorithm>
#include <cmath>

namespace xiangqi::detail {
inline const Bitboard& fileMask(int file) {
    static const auto masks=[] {
        std::array<Bitboard,9> values{};
        for(int x=0;x<9;++x) for(int rank=0;rank<10;++rank) values[x].set(rank*9+x);
        return values;
    }();
    return masks[file];
}
inline int blockers(const Position& pos,int a,int b,int ignore=-1) {
    if(a==b || (a%9!=b%9 && a/9!=b/9)) return -1;
    const int step=(b>a?1:-1)*(a%9==b%9?9:1);
    int count=0;
    for(int i=a+step;i!=b;i+=step) if(i!=ignore && pos.cells[i]) ++count;
    return count;
}
inline int jsRound(double x) { return static_cast<int>(std::floor(x+0.5)); }

inline int placementBonus(int p,int s) {
    const int k=kind(p), x=s%9, advance=side(p)?s/9:9-s/9;
    if(k==2) return (advance>=2?24:0)+(x>=2&&x<=6?18:0);
    if(k==3) return x==4&&advance==2?42:(x==2||x==6)?(advance==2?30:12):0;
    if(k==4) return x==4&&advance==1?48:18;
    return 0;
}
inline int exposurePenalty(int k,bool defended,bool cheaper) {
    const int percent=(defended?0:8)+(cheaper?6:0);
    return (value[k]*percent+50)/100;
}
inline int blockedPalaceExits(const Position& pos,int color) {
    const int center=(color?1:8)*9+4;
    const int occupier=pos.cells[center];
    if(!occupier || side(occupier)!=color || kind(occupier)==5) return 0;
    int blocked=0;
    pos.own[color].forEach([&](int square) {
        const int piece=pos.cells[square];
        const int k=kind(piece);
        if(k==2) {
            for(auto step:geometry().steps[piece][square])
                if(step.to==center && (step.block<0 || !pos.cells[step.block])) { ++blocked; break; }
        } else if((k==1 || k==6) &&
                  (square/9==center/9 || square%9==center%9) && blockers(pos,square,center)==0) {
            ++blocked;
        } else if(k==5) {
            for(auto step:geometry().steps[piece][square])
                if(step.to==center) { ++blocked; break; }
        }
    });
    return blocked;
}

template<bool collect=false,class AttackMap>
int scorePosition(const Position& pos,const AttackMap& data,EvalSample* sample=nullptr) {
    const auto& g=geometry();
    const auto& cells=pos.cells;
    const auto& king=pos.king;
    const auto& counts=data.counts;
    const int phase=data.phase;
    const int eg=16-std::min(16,phase);
    int total=pos.base+data.placement+data.exposure(pos);
    int development=0;
    if(phase>8) for(int c=0;c<2;++c) for(int x:{1,7}) {
        const int rank=c?0:81;
        if(cells[rank+x]==2+7*c)
            development+=(c?1:-1)*(14+(cells[rank+(x==1?0:8)]==1+7*c?18:0));
    }
    // The baseline pawn terms vanish at eg==0, but learned pawn features can
    // already apply to a crossed pawn while all major pieces are still present.
    data.forActivePiece(pos,eg || collect,[&](int s,auto p) {
        int k=kind(p),c=side(p),e=1-c,sign=c?-1:1,x=s%9,y=s/9;
        int other=king[e],kx=other%9,ky=other/9, advance=c?y:9-y;
        if constexpr(collect) {
            if((k==1 || k==2 || k==6) && data.attacked(e,s) && !data.attacked(c,s))
                sample->features[k==1?exposedRook:exposedMinor]+=sign;
        }
        if(k==1) {
            const int mobile=data.mobility(pos,c,s);
            if constexpr(collect) sample->features[rookMobility]+=sign*mobile;
            const auto pawns=pos.pieces[7]|pos.pieces[14];
            const int linePawns=(pawns&fileMask(x)).count();
            const int ownPawns=(pos.pieces[7+7*c]&fileMask(x)).count();
            const int lineBonus=linePawns==0?14:(ownPawns==0?7:0);
            total+=sign*(4*mobile+lineBonus);
            return;
        }
        if(k==2) {
            const int mobile=data.mobility(pos,c,s);
            if constexpr(collect) sample->features[horseMobility]+=sign*mobile;
            int bonus=5*mobile;
            if(phase<=5) for(auto st:g.steps[p][s]) {
                if(cells[st.block]) continue;
                int tx=st.to%9,ty=st.to/9;
                if(std::abs(tx-kx)+std::abs(ty-ky)<=1 && tx>=3&&tx<=5 && (c?ty>=7:ty<=2)) bonus+=eg;
                if(!cells[st.to] && !data.attacked(e,st.to)) bonus+=2;
            }
            total+=sign*bonus;
            return;
        }
        if(k==5) {
            double bonus=-data.pressure(pos,e,s)*18;
            int exit=ky*9+x;
            if(phase<=5 && std::abs(x-kx)==1 && !cells[exit] && blockers(pos,s,exit)==0) {
                bonus+=3*eg;
                if constexpr(collect) sample->features[kingSupport]+=sign;
            }
            for(auto st:g.steps[p][s]) {
                if(data.attacked(e,st.to) || data.screened(e,st.to)) bonus-=5;
                else if(!cells[st.to]) bonus+=eg/8.0;
            }
            total+=sign*jsRound(bonus);
            return;
        }
        if(k==6) {
            int bonus=x==4?48:(x==3||x==5?22:0);
            if(x==kx) {
                int n=blockers(pos,s,other);
                bonus+=n==1?55:(n==0&&std::abs(y-ky)>1?24:0);
            }
            if(phase<=2) for(auto st:g.steps[5+7*e][other])
                if(!cells[st.to] && data.screened(c,st.to) && blockers(pos,s,st.to,other)==1) bonus+=14;
            data.forCannonTarget(s,[&](int to) {
                if(!cells[to] || side(cells[to])!=e) return;
                int target=kind(cells[to]);
                if(target==1||target==2||target==6) {
                    const bool defended=data.attacked(e,to);
                    bonus+=(target==1?18:10)/(defended?2:1);
                    if constexpr(collect)
                        sample->features[target==1?cannonRookTarget:cannonMinorTarget]+=sign*(defended?1:2);
                }
            });
            if(data.attacked(e,s) && !data.attacked(c,s)) {
                bool escape=false;
                for(const auto& ray:g.rays[s]) for(int to:ray) {
                    if(cells[to]) break;
                    if(!data.attacked(e,to) && !data.screened(e,to)) { escape=true; break; }
                }
                if(!escape) bonus-=12+phase;
            }
            total+=sign*bonus;
            return;
        }
        if(k==7) {
            double bonus=0;
            if(advance>=5) {
                const bool defended=data.attacked(c,s);
                if constexpr(collect) {
                    sample->features[advance<8?highPawn:lowPawn]+=sign;
                    if(defended) sample->features[protectedPawn]+=sign;
                }
                bonus+=eg*(defended?1.5:.75);
                if(phase<=5) {
                    bool active=advance<9 && (c?y<=ky:y>=ky);
                    bonus+=eg*(active?1.25:-.5);
                    if(active && std::abs(x-kx)<=2) bonus+=eg*2;
                }
            }
            int ahead=s+(c?9:-9);
            if(ahead>=0 && ahead<90 && cells[ahead]) bonus-=eg/2.0;
            if((x && cells[s-1]==p)||(x<8 && cells[s+1]==p)) bonus+=eg/2.0;
            total+=sign*jsRound(bonus);
        }
    });
    if(phase<=2 && !counts[0][1] && !counts[1][1]) for(int c=0;c<2;++c) {
        int guards=counts[1-c][3]+counts[1-c][4];
        if(counts[c][2]+counts[c][6]==1 && !counts[c][7] && guards>=3) total+=(c?1:-1)*24*guards;
    }
    for(int c=0;c<2;++c)
        total+=(c?-1:1)*12*std::min(3,blockedPalaceExits(pos,c));
    for(int c=0;c<2;++c) {
        int coordination=0;
        const int rook=1+7*c,horse=2+7*c;
        if(counts[c][1]>=2) {
            auto squares=pos.pieces[rook];
            const int first=squares.pop(),second=squares.pop();
            if(first>=0 && second>=0 && (first/9==second/9 || first%9==second%9) &&
               blockers(pos,first,second)==0) coordination+=16;
        }
        if(counts[c][2]>=2) {
            auto squares=pos.pieces[horse];
            const int first=squares.pop(),second=squares.pop();
            if(first>=0 && second>=0) {
                bool linked=false;
                for(auto step:geometry().steps[horse][first])
                    if(step.to==second && (step.block<0 || !pos.cells[step.block])) { linked=true; break; }
                if(linked) coordination+=12;
            }
        }
        int palace=0;
        for(int row=c?7:0;row<(c?10:3);++row) for(int x=3;x<=5;++x)
            if(data.attacked(c,row*9+x)) ++palace;
        coordination+=2*std::min(6,palace);
        total+=(c?-1:1)*coordination;
    }
    if(phase==1 && pos.attackingPieces<=2) {
        const int attacker=counts[0][6]?0:1, defender=1-attacker;
        if(counts[attacker][6] && !counts[defender][7] &&
           counts[defender][3]+counts[defender][4]>=2) {
            // Defensive pieces can hold a fortress. Their nominal material
            // advantage has little attacking value. Likewise a lone cannon
            // that gave up its last screen has few ways to convert a lead.
            const int sign=attacker?-1:1;
            const bool bareCannon=!counts[attacker][3] && !counts[attacker][4] && !counts[attacker][7];
            if(bareCannon || sign*total<0) total/=4;
        }
    }
    return total+(development<0?-1:1)*jsRound(std::abs(development)*std::max(0,phase-8)/8.0);
}
template<class AttackMap>
EvalSample samplePosition(const Position& pos,const AttackMap& data) {
    EvalSample sample;
    sample.base=scorePosition<true>(pos,data,&sample);
    return sample;
}
}
