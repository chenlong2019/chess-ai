#pragma once
#include "attack_geometry.hpp"
#include <algorithm>
#include <cstdlib>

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
// floor(quarters / 4 + 0.5), including negative half scores.
inline int roundedQuarters(int quarters) {
    const int n=quarters+2;
    return n/4-(n%4<0);
}

inline int signedPlacement(int piece,int square) {
    static constexpr auto bonuses=[] {
        std::array<std::array<std::int8_t,90>,15> table{};
        for(int color=0;color<2;++color) for(int s=0;s<90;++s) {
            const int file=s%9, advance=color?s/9:9-s/9, offset=7*color;
            const int sign=color?-1:1;
            table[2+offset][s]=sign*((advance>=2?24:0)+(file>=2 && file<=6?18:0));
            table[3+offset][s]=sign*(file==4 && advance==2?42:(file==2 || file==6)?(advance==2?30:12):0);
            table[4+offset][s]=sign*(file==4 && advance==1?48:18);
        }
        return table;
    }();
    return bonuses[piece][square];
}
inline int exposurePenalty(int k,bool defended,bool cheaper) {
    static constexpr auto penalties=[] {
        std::array<std::array<std::array<int,2>,2>,8> table{};
        for(int kind=1;kind<=7;++kind) {
            for(int defended=0;defended<=1;++defended) for(int cheaper=0;cheaper<=1;++cheaper) {
                const int percent=(defended?0:8)+(cheaper?6:0);
                table[kind][defended][cheaper]=(value[kind]*percent+50)/100;
            }
        }
        return table;
    }();
    return penalties[k][defended][cheaper];
}
inline int blockedPalaceExits(const Position& pos,int color) {
    const int center=(color?1:8)*9+4;
    const int occupier=pos.cells[center];
    if(!occupier || side(occupier)!=color || kind(occupier)==5) return 0;
    const int offset=7*color;
    // Both rooks and cannons need a clear (non-capturing) path to this exit.
    const auto reach=attack::lineReach(center,pos.ranks[center/9],pos.files[4]);
    int blocked=(reach.direct & (pos.pieces[1+offset]|pos.pieces[6+offset])).count();
    blocked+=attack::stepAttacks(pos,pos.king[color]).has(center);
    const auto horses=attack::horseSources(center) & pos.pieces[2+offset];
    horses.forEach([&](int s) {
        blocked+=attack::stepAttacks(pos,s).has(center);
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
            const auto file=fileMask(x);
            const int lineBonus=(pos.pieces[7+7*c]&file).any()?0:
                                (pos.pieces[7+7*e]&file).any()?7:14;
            total+=sign*(4*mobile+lineBonus);
            return;
        }
        if(k==2) {
            const int mobile=data.mobility(pos,c,s);
            if constexpr(collect) sample->features[horseMobility]+=sign*mobile;
            int bonus=5*mobile;
            if(phase<=5) bonus+=data.endgameHorse(pos,c,s,eg);
            total+=sign*bonus;
            return;
        }
        if(k==5) {
            int bonus=-data.pressure(pos,e,s)*18;
            int exit=ky*9+x;
            if(phase<=5 && std::abs(x-kx)==1 && !cells[exit] && blockers(pos,s,exit)==0) {
                bonus+=3*eg;
                if constexpr(collect) sample->features[kingSupport]+=sign;
            }
            total+=sign*(bonus+data.kingExitBonus(pos,c,s,eg));
            return;
        }
        if(k==6) {
            int bonus=x==4?48:(x==3||x==5?22:0);
            if(x==kx) {
                const auto file=attack::linePatterns(s,pos.ranks[y],pos.files[x]).file;
                const unsigned general=1u<<ky;
                if(file.beyond&general) bonus+=55;
                else if((file.direct&general) && std::abs(y-ky)>1) bonus+=24;
            }
            if(phase<=2) for(auto st:g.steps[5+7*e][other])
                if(!cells[st.to] && data.screened(c,st.to) && blockers(pos,s,st.to,other)==1) bonus+=14;
            data.forCannonThreat(pos,e,s,[&](int to,bool rook) {
                const int weight=data.attacked(e,to)?1:2;
                bonus+=(rook?9:5)*weight;
                if constexpr(collect)
                    sample->features[rook?cannonRookTarget:cannonMinorTarget]+=sign*weight;
            });
            if(data.attacked(e,s) && !data.attacked(c,s)) {
                bool escape=false;
                for(const auto& ray:g.rays[s]) {
                    for(int to:ray) {
                        if(cells[to]) break;
                        if(!data.attacked(e,to) && !data.screened(e,to)) { escape=true; break; }
                    }
                    if(escape) break;
                }
                if(!escape) bonus-=12+phase;
            }
            total+=sign*bonus;
            return;
        }
        if(k==7) {
            int quarters=0;
            if(advance>=5) {
                const bool defended=data.attacked(c,s);
                if constexpr(collect) {
                    sample->features[advance<8?highPawn:lowPawn]+=sign;
                    if(defended) sample->features[protectedPawn]+=sign;
                }
                quarters+=defended?6:3;
                if(phase<=5) {
                    bool active=advance<9 && (c?y<=ky:y>=ky);
                    quarters+=active?5:-2;
                    if(active && std::abs(x-kx)<=2) quarters+=8;
                }
            }
            int ahead=s+(c?9:-9);
            if(ahead>=0 && ahead<90 && cells[ahead]) quarters-=2;
            if((x && cells[s-1]==p)||(x<8 && cells[s+1]==p)) quarters+=2;
            total+=sign*roundedQuarters(quarters*eg);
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
        for(int piece:{rook,horse}) {
            if(counts[c][kind(piece)]<2) continue;
            auto squares=pos.pieces[piece];
            const int first=squares.pop(),second=squares.pop();
            if(data.linked(pos,first,second)) coordination+=piece==rook?16:12;
        }
        coordination+=2*std::min(6,data.enemyPalaceControl(c));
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
    return total+(development<0?-1:1)*((std::abs(development)*std::max(0,phase-8)+4)/8);
}
template<class AttackMap>
EvalSample samplePosition(const Position& pos,const AttackMap& data) {
    EvalSample sample;
    sample.base=scorePosition<true>(pos,data,&sample);
    return sample;
}
}
