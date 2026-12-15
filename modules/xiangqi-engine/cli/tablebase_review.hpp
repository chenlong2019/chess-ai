#pragma once
#include "tablebase.hpp"
#include <algorithm>
#include <deque>
#include <stdexcept>

namespace xiangqi::tb {
// Offline exercises only. Depth-first proof-number search attempts a win for
// the side with a non-loss certificate. Exhaustion or disproof of the chosen
// strategy means "unknown", never a draw or a win for the other side.
// A node asks whether the mover can win (attacker) or refute (defender).
// Each occurrence has its own history. No position-only transpositions.
class Review {
    static constexpr int inf=1<<29;
    struct Node {
        int proof=1,refute=1,first=0,count=0;
        Byte from=0,to=0,value=0,minimum=nonCaptureLimit+2;
        Move move() const {return {from,to};}
        bool solved() const {return !proof || !refute;}
        void set(bool yes) {proof=yes?0:inf;refute=yes?inf:0;}
    };
    Store& store;
    int limit,winner=0;
    bool stopped=false,extendClock=false;
    std::deque<Node> tree;
    std::vector<StepRecord> line;
    void leaf(Node& node,const Position& p,bool capture) const {
        const auto v=node.value;
        const bool ours=p.turn==winner;
        if(!v) throw std::runtime_error("invalid review slot");
        if(capture) {
            if(!proven(v)) throw std::runtime_error("unproved capture class");
            node.set(ours?outcome(v)>0:outcome(v)>=0);
            return;
        }
        if(v==loss) {node.set(false);return;}
        // Retain the smallest distance already seen twice on this path. A
        // strictly decreasing certificate cannot touch a larger doubled rank.
        for(int i=int(line.size())-4;i>=0;i-=2) {
            const auto& prior=line[i].before;
            if(prior.hash!=p.hash || prior.turn!=p.turn || prior.cells!=p.cells) continue;
            const auto rank=distance(v);
            node.minimum=Byte(std::min<int>(node.minimum,rank?rank:nonCaptureLimit+1));
            break;
        }
        const bool paired=node.minimum<=nonCaptureLimit+1;
        if(line.size()>=nonCaptureLimit ||
           (paired && line.size()>=8 && adjudicateRepetition(p,line)==Repetition::draw)) {node.set(!ours);return;}
        if(v<draw && distance(v)<=node.minimum) {
            // An overlong line can still have a shorter win under the actual
            // repetition bans. Expand it, never accept the fresh distance.
            if(winning(v)!=ours) node.set(!ours);
            else if(line.size()+distance(v)<=nonCaptureLimit) {
                if(!paired || line.size()<7 || repetitionBans(p,line).empty()) node.set(ours);
            } else if(!extendClock) node.set(!ours);
        } else if(v>=draw && (!extendClock || !paired) && (ours?safeForOther(v):safeForMover(v))) node.set(!ours);
    }
    void expand(Node& node,const Position& p) {
        auto moves=orderedMoves(p);
        const auto bans=node.minimum<=nonCaptureLimit+1 && line.size()>=7?repetitionBans(p,line):std::vector<Move>{};
        // A clean-root winning move affects ordering only. Its continuation
        // must be established afresh. Defences stay in canonical order.
        if(p.turn==winner && node.value>=ruleWin && node.value<ruleLoss) {
            const auto i=unsigned(node.value-ruleWin);
            if(i<moves.size()) std::rotate(moves.begin(),moves.begin()+i,moves.begin()+i+1);
        }
        node.first=int(tree.size());
        for(const auto m:moves) {
            if(std::find(bans.begin(),bans.end(),m)!=bans.end()) continue;
            if(int(tree.size())>=limit) {stopped=true;return;}
            Position q=p;
            const bool capture=q.make(m)!=0;
            auto& child=tree.emplace_back();
            child.from=Byte(m.from);child.to=Byte(m.to);child.value=store.at(q);
            child.minimum=node.minimum;
            ++node.count;
            if(!capture) line.push_back({p,m});
            leaf(child,q,capture);
            if(!capture) line.pop_back();
            if(!child.refute) {node.set(true);return;}
        }
    }
    void visit(Node& node,const Position& p,int proofLimit,int refuteLimit) {
        if(!node.first) expand(node,p);
        while(!stopped && !node.solved()) {
            int best=-1,second=inf;
            node.proof=inf;node.refute=0;
            for(int i=node.first;i<node.first+node.count;++i) {
                const auto& child=tree[i];
                if(!child.refute) {node.set(true);return;}
                node.refute=std::min(inf,node.refute+child.proof);
                if(child.refute<node.proof) {second=node.proof;node.proof=child.refute;best=i;}
                else second=std::min(second,child.refute);
            }
            if(node.solved() || node.proof>=proofLimit || node.refute>=refuteLimit) return;
            auto& child=tree[best];
            Position q=p;q.make(child.move());
            line.push_back({p,child.move()});
            visit(child,q,refuteLimit-node.refute+child.proof,std::min(proofLimit,second+1));
            line.pop_back();
        }
    }
    // Preorder proof for the independent JS checker. A digit starts the
    // attacker's chosen XYXY. '*' requires every legal reply. '.' is a leaf.
    void emit(const Node& node,bool ours,std::string& trace) const {
        if(ours?node.proof:node.refute) throw std::logic_error("unproved strategy");
        if(!node.first) {trace+='.';return;}
        if(!ours) trace+='*';
        for(int i=node.first;i<node.first+node.count;++i) {
            const auto& child=tree[i];
            if(ours && child.refute) continue;
            if(ours) trace+=child.move().code();
            emit(child,!ours,trace);
            if(ours) return;
        }
        if(ours) throw std::logic_error("missing winning move");
    }
public:
    struct Certificate {Move best;int outcome,nodes;std::string trace;};
    Review(Store& source,int nodes):store(source),limit(nodes) {}
    std::optional<Certificate> solve(const Position& p,const std::vector<StepRecord>& history) {
        if(history.size()>1) throw std::invalid_argument("review needs a fresh diagram or one quiet move");
        if(!p.attackingPieces || !p.hasLegalMove()) return {};
        const Byte value=store.at(p);
        if(!special(value) && value!=moverSafe && value!=otherSafe) return {};
        const bool ours=safeForMover(value);
        winner=ours?p.turn:1-p.turn;
        line=history;line.reserve(nonCaptureLimit);
        // First try a compact proof stopping at the distance graph. If that
        // fails, a second pass may spend the remaining budget inside it.
        const int budget=limit;
        limit=std::min(40000,budget);
        int spent=0;
        auto attempt=[&] {
            auto& root=tree.emplace_back();root.value=value;
            visit(root,p,inf,inf);
            return !stopped && !(ours?root.proof:root.refute);
        };
        if(!attempt()) {
            spent=int(tree.size());
            if(budget<=limit || spent>=budget) return {};
            limit=budget-spent;
            extendClock=true;stopped=false;
            tree.clear();
            if(!attempt()) return {};
        }
        const auto& root=tree.front();
        Certificate result{tree[root.first].move(),ours?1:-1,spent+int(tree.size()),{}};
        emit(root,ours,result.trace);
        if(ours) for(int i=root.first;i<root.first+root.count;++i) {
            if(!tree[i].refute) {result.best=tree[i].move();break;}
        }
        return result;
    }
};
}
