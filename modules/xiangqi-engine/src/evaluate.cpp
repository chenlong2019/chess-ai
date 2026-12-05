#include "xiangqi.hpp"
#include <algorithm>
#include <cmath>

namespace xiangqi {
namespace {
int blockers(const Position& pos,int a,int b,int ignore=-1) {
    if(a==b || (a%9!=b%9 && a/9!=b/9)) return -1;
    const int step=(b>a?1:-1)*(a%9==b%9?9:1);
    int count=0;
    for(int i=a+step;i!=b;i+=step) if(i!=ignore && pos.cells[i]) ++count;
    return count;
}
int jsRound(double x) { return static_cast<int>(std::floor(x+0.5)); }
}
int Position::evaluate() const {
    const auto& g=geometry();
    int attacks[2][90]{}, cheapest[2][90]{}, mobility[90]{}, counts[2][8]{};
    bool screened[2][90]{};
    int cannonTargets[90][4]{}; // one-based square, zero for no target
    int phase=0;
    for(int s=0;s<90;++s) {
        int p=cells[s];
        if(!p) continue;
        int k=kind(p),c=side(p);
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
                if(k==6 && screen && !target) { screened[c][to]=true; continue; }
                if(k==1 || screen) mark(to);
                if(!target) { ++mobility[s]; continue; }
                if(k==6 && !screen) { screen=true; continue; }
                mobility[s]+=side(target)!=c;
                if(k==6) cannonTargets[s][d]=to+1;
                break;
            }
        }
        if(k==5 && s%9==king[1-c]%9 && blockers(*this,s,king[1-c])==0) mark(king[1-c]);
        for(auto st:g.steps[p][s]) {
            if(st.block>=0 && cells[st.block]) continue;
            mark(st.to);
            mobility[s]+=!cells[st.to] || side(cells[st.to])!=c;
        }
    }
    int total=base,development=0,eg=16-std::min(16,phase);
    for(int s=0;s<90;++s) {
        int p=cells[s];
        if(!p) continue;
        int k=kind(p),c=side(p),e=1-c,sign=c?-1:1,x=s%9,y=s/9;
        int other=king[e],kx=other%9,ky=other/9, advance=c?y:9-y;
        bool defended=attacks[c][s]!=0;
        double bonus=0;
        if(k!=5 && attacks[e][s]) bonus-=jsRound((defended?0:value[k]*.08)+(cheapest[e][s]<value[k]?value[k]*.06:0));
        if(k==1) {
            if(!advance && (x==0||x==8) && cells[y*9+(x?7:1)]==2+c*7) development-=sign*18;
            bonus+=4*mobility[s];
        }
        if(k==2) {
            if(!advance && (x==1||x==7)) development-=sign*14;
            bonus+=(advance>=2?24:0)+(x>=2&&x<=6?18:0)+5*mobility[s];
            if(phase<=5) for(auto st:g.steps[p][s]) {
                if(cells[st.block]) continue;
                int tx=st.to%9,ty=st.to/9;
                if(std::abs(tx-kx)+std::abs(ty-ky)<=1 && tx>=3&&tx<=5 && (c?ty>=7:ty<=2)) bonus+=eg;
                if(!cells[st.to] && !attacks[e][st.to]) bonus+=2;
            }
        }
        if(k==3) bonus+=x==4&&advance==2?42:(x==2||x==6)?(advance==2?30:12):0;
        if(k==4) bonus+=x==4&&advance==1?48:18;
        if(k==5) {
            bonus-=std::min(2,attacks[e][s])*18;
            int exit=ky*9+x;
            if(phase<=5 && std::abs(x-kx)==1 && !cells[exit] && blockers(*this,s,exit)==0) bonus+=3*eg;
            for(auto st:g.steps[p][s]) {
                if(attacks[e][st.to] || screened[e][st.to]) bonus-=5;
                else if(!cells[st.to]) bonus+=eg/8.0;
            }
        }
        if(k==6) {
            bonus+=x==4?48:(x==3||x==5?22:0);
            if(x==kx) {
                int n=blockers(*this,s,other);
                bonus+=n==1?55:(n==0&&std::abs(y-ky)>1?24:0);
            }
            if(phase<=2) for(auto st:g.steps[5+7*e][other])
                if(!cells[st.to] && screened[c][st.to] && blockers(*this,s,st.to,other)==1) bonus+=14;
            for(int dest:cannonTargets[s]) if(dest && side(cells[dest-1])==e) {
                int target=kind(cells[dest-1]);
                if(target==1||target==2||target==6) bonus+=(target==1?18:10)*(attacks[e][dest-1]?0.5:1.0);
            }
            if(attacks[e][s] && !defended) {
                bool escape=false;
                for(const auto& ray:g.rays[s]) for(int to:ray) {
                    if(cells[to]) break;
                    if(!attacks[e][to] && !screened[e][to]) { escape=true; break; }
                }
                if(!escape) bonus-=12+phase;
            }
        }
        if(k==7) {
            if(advance>=5) {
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
        }
        total+=sign*jsRound(bonus);
    }
    if(phase<=2 && !counts[0][1] && !counts[1][1]) for(int c=0;c<2;++c) {
        int guards=counts[1-c][3]+counts[1-c][4];
        if(counts[c][2]+counts[c][6]==1 && !counts[c][7] && guards>=3) total+=(c?1:-1)*24*guards;
    }
    return total+(development<0?-1:1)*jsRound(std::abs(development)*std::max(0,phase-8)/8.0);
}
}

