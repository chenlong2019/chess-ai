#pragma once
#include "tablebase.hpp"
#include <algorithm>
#include <stdexcept>
#include <vector>

namespace xiangqi::tb {
// A conversion bound for positions where one side can only resist by
// repeating a particular reversible sequence. No depth, score, or heuristic
// can establish this. The forward verifier below checks the entire policy.
class CycleProof {
    using List=std::vector<int>;
    static constexpr int blocked=255;
    static constexpr int trap=cycleFlag;
    static constexpr bool attacking(Byte v) {return v==moverSafe || (v>=ruleWin && v<ruleLoss);}
    static constexpr bool defending(Byte v) {return v==otherSafe || (v>=ruleLoss && v<ruleEnd);}
    struct Point { Position p; Move move; int id=-1; };
    using Loop=std::array<Point,4>;
    Store& smaller;
    const Layout& layout;
    const Bytes& values;
    Bytes left, exits;
    std::vector<Move> moves;
    List single;
    std::array<List,nonCaptureLimit+1> waves,schedule;
    std::size_t scanned=0;
    [[noreturn]] void fail(int id,const std::string& what) const {
        throw std::logic_error(layout.name+" ["+std::to_string(id)+"] "+what);
    }
    // Two distinct canonical entries exist on the central files. Keep their
    // bound and loop membership identical, including across reflected moves.
    int sibling(int id) const {
        if((id/(layout.slots/45))%5!=4) return id;
        std::array<int,5> sq{};
        layout.decode(id,sq);
        return layout.encode(sq,id%2,true);
    }
    // Count distinct legal edges. Two mirrored replies to the same child
    // are still separate replies. Captures use the already verified base.
    void initialize() {
        Position p;
        for(int id=0;id<layout.slots;++id) if(defending(values[id])) {
            layout.position(id,p);
            p.legal(moves);
            int count=0,delay=0;
            for(auto m:moves) {
                const auto cap=p.make(m);
                const auto v=cap?smaller.at(p):values[layout.index(p)];
                p.undo(m,cap);
                if(cap && outcome(v)>0) delay=std::max(delay,1);
                else if(!cap && winning(v)) delay=std::max(delay,1+distance(v));
                else if(!cap && attacking(v)) ++count;
                else {count=blocked;break;}
            }
            if(delay>nonCaptureLimit) count=blocked;
            if(!count) fail(id,"unresolved slot has only ordinary losing replies");
            left[id]=Byte(count);exits[id]=Byte(delay);
            if(count==1) single.push_back(id);
        }
    }
    Move forced(Position& p) {
        p.legal(moves);
        for(auto m:moves) if(!p.cells[m.to]) {
            p.make(m);const int id=layout.index(p);p.undo(m,0);
            if(!rank[id] && attacking(values[id])) return m;
        }
        return {};
    }
    // Every exit goes to an already proven, disjoint layer. The designated
    // reply must eventually be forbidden for the *defender*, in all rotations.
    int loopBound(const Loop& loop,int start) const {
        int width=0;
        std::vector<StepRecord> path;
        path.reserve(10);
        for(int n=0;n<10;++n) {
            const int j=(n+start)%4;
            const auto& node=loop[j];
            if(n>=8 && adjudicateRepetition(node.p,path)==Repetition::draw) return blocked;
            if(j%2==0) width=std::max(width,n+exits[node.id]);
            if(n>=7) {
                const auto bans=repetitionBans(node.p,path);
                if(std::find(bans.begin(),bans.end(),node.move)!=bans.end()) return j%2?blocked:width;
            }
            path.push_back({node.p,node.move});
        }
        return blocked;
    }
    void assignLoop(const Point& node,int id,Move m,int bound) {
        Position p;
        layout.position(id,p);
        const auto all=orderedMoves(p);
        const int k=int(std::find(all.begin(),all.end(),m)-all.begin());
        if(k>=40 || k>=int(all.size())) fail(id,"invalid cycle move "+m.code()+" from "+std::to_string(node.id));
        rank[id]=Byte(bound|trap);
        policy[id]=Byte((attacking(values[id])?ruleWin:ruleLoss)+k);
        waves[bound].push_back(id);
    }
    void seed(int id,int at) {
        if(left[id]!=1 || rank[id]) return;
        int later=blocked;
        Loop loop;
        auto& a=loop[0];a.id=id;layout.position(id,a.p);
        a.move=forced(a.p);if(a.move.from<0)return;
        auto& b=loop[1];b.p=a.p;b.p.make(a.move);b.id=layout.index(b.p);
        if(rank[b.id])return;
        for(auto m:b.p.legal()) {
            if(b.p.cells[m.to])continue;
            b.move=m;
            auto& c=loop[2];c.p=b.p;c.p.make(m);c.id=layout.index(c.p);
            if(left[c.id]!=1 || rank[c.id])continue;
            c.move=forced(c.p);
            if(c.move.from!=a.move.to || c.move.to!=a.move.from)continue;
            auto& d=loop[3];d.p=c.p;d.p.make(c.move);d.id=layout.index(d.p);
            d.move={m.to,m.from};
            if(rank[d.id] || !d.p.isLegal(d.move))continue;
            // The last opportunity to leave depends on the actual entry
            // point. Charging the worst rotation to every entry loses wins
            // close to the clock. Still require all four to be provable.
            std::array<int,4> costs{};
            int width=blocked,maximum=0;
            for(int k=0;k<4 && maximum<=nonCaptureLimit;++k) {
                const int cost=costs[k]=loopBound(loop,k);
                width=std::min(width,cost);maximum=std::max(maximum,cost);
            }
            if(maximum>nonCaptureLimit)continue;
            bool disjoint=true;
            for(const auto& v:loop) {
                const int other=sibling(v.id);
                // A self-symmetric position could need two different replies
                // after reflection. Leave it to the full history search.
                if(other==v.id && v.p.king[0]%9==4 && v.p.king[1]%9==4)disjoint=false;
            }
            if(!disjoint || a.id==c.id || b.id==d.id || sibling(a.id)==c.id || sibling(b.id)==d.id)continue;
            if(width>at) {later=std::min(later,width);continue;}
            if(width<at)fail(id,"late cycle");
            for(int k=0;k<4;++k) {
                const auto& v=loop[k];
                Move x=v.move;
                if(mirror(v.p.king[0],v.p.king[1])) x={horizontal(x.from),horizontal(x.to)};
                assignLoop(v,v.id,x,costs[k]);
                const int alt=sibling(v.id);
                if(alt!=v.id)assignLoop(v,alt,{horizontal(x.from),horizontal(x.to)},costs[k]);
            }
            return;
        }
        if(later<=nonCaptureLimit) schedule[later].push_back(id);
    }
    // Consider shorter strategies first. Re-test a scheduled cycle against
    // the current frontier before reserving all its vertices as a unit.
    template<class Parents> void propagate(Parents parents) {
        auto commit=[&](int id,int d) {
            rank[id]=Byte(d);waves[d].push_back(id);
            const int alt=sibling(id);
            if(id!=alt) {
                if(rank[alt])fail(id,"already active mirror");
                rank[alt]=Byte(d);waves[d].push_back(alt);
            }
        };
        for(int d=1;d<=nonCaptureLimit;++d) {
            for(;scanned<single.size();++scanned)seed(single[scanned],d);
            for(const int id:schedule[d])seed(id,d);
            List{}.swap(schedule[d]);
            for(int child:waves[d]) {
                const bool win=defending(values[child]);
                parents(child,[&](int id){
                    if(rank[id])return;
                    if(win) {
                        if(d<nonCaptureLimit && attacking(values[id])) commit(id,d+1);
                    } else if(left[id] && left[id]!=blocked) {
                        if(d>=nonCaptureLimit){left[id]=blocked;return;}
                        exits[id]=std::max(exits[id],Byte(d+1));
                        --left[id];
                        if(left[id]==1)single.push_back(id);
                        if(!left[id])commit(id,exits[id]);
                    }
                });
            }
            waves[d].clear();
        }
    }
    int nextBound(Position& p,Move m,bool ours) {
        int cap=p.make(m);
        const int id=cap?-1:layout.index(p);
        const auto v=cap?smaller.at(p):values[id];
        p.undo(m,cap);
        if(cap)return outcome(v)==(ours?-1:1)?1:blocked;
        if(v<draw && v && (ours?losing(v):winning(v)))return distance(v)+1;
        if(rank[id] && (ours?defending(v):attacking(v)))return (rank[id]&rankMask)+1;
        return blocked;
    }
    // Independently replay every rotation. Inspect all legal defences at
    // each step including the ply where the repeating reply becomes banned.
    void checkLoop(Position p,int root,int bound) {
        std::vector<StepRecord> path;path.reserve(10);
        const int winner=attacking(values[root])?p.turn:1-p.turn;
        for(int n=0;n<10;++n) {
            const int id=layout.index(p);
            const bool ours=p.turn==winner;
            if(!(rank[id]&trap) || (rank[id]&rankMask)>bound+cycleSpread ||
               !(ours?attacking(values[id]):defending(values[id])))fail(root,"cycle left its own region");
            if(n==4 && path.front().before.cells!=p.cells) fail(root,"loop did not close");
            if(adjudicateRepetition(p,path)==Repetition::draw)fail(root,"premature draw");
            const auto bans=repetitionBans(p,path);
            const auto all=orderedMoves(p);
            const int k=policy[id]-(ours?ruleWin:ruleLoss);
            if(k<0 || k>=int(all.size()) || p.cells[all[k].to])fail(root,"invalid repeating edge");
            bool possible=false;
            for(auto m:all) {
                if(std::find(bans.begin(),bans.end(),m)!=bans.end())continue;
                if(m==all[k]) possible=true;
                else if(!ours && n+nextBound(p,m,false)>bound)fail(root,"unproved exit");
            }
            if(!possible) {
                if(ours || n>bound) fail(root,"wrong repetition responsibility");
                return;
            }
            path.push_back({p,all[k]});p.make(all[k]);
        }
        fail(root,"loop was not forced");
    }
    // Recompute the policy from forward legal moves. No predecessor count,
    // queue order, or auxiliary exit length is trusted by the verifier.
    void verify() {
        Position p;
        for(int id=0;id<layout.slots;++id)if(rank[id]) {
            const int d=rank[id]&rankMask;
            if(!d || d>nonCaptureLimit || !layout.position(id,p) || rank[sibling(id)]!=rank[id])fail(id,"invalid bound");
            if(rank[id]&trap){checkLoop(p,id,d);continue;}
            const bool ours=attacking(values[id]);
            if(!ours && !defending(values[id]))fail(id,"uncertified starting side");
            const auto all=orderedMoves(p);
            int k=-1,best=ours?blocked:-1;
            for(int i=0;i<int(all.size());++i) {
                const int len=nextBound(p,all[i],ours);
                if(ours?len<best:len>best) {best=len;k=i;}
            }
            if(best>d || k<0 || k>=40)fail(id,"no decreasing strategy");
            policy[id]=Byte((ours?ruleWin:ruleLoss)+k);
        }
    }
public:
    Bytes rank,policy;
    CycleProof(Store& sub,const Layout& l,const Bytes& data):smaller(sub),layout(l),values(data),left(l.slots),exits(l.slots),rank(l.slots),policy(l.slots) {}
    template<class Parents> void run(Parents parents) {
        initialize();
        propagate(parents);
        Bytes{}.swap(left);Bytes{}.swap(exits);List{}.swap(single);
        verify();
    }
};
}
