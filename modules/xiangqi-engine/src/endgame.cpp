#include "endgame.hpp"
#include "endgame_key.hpp"
#include <algorithm>
#include <chrono>
#include <iostream>
#include <sstream>
#include <unordered_map>
#include <unordered_set>
#include <stdexcept>
#include <array>
#include <utility>

using namespace xiangqi;
namespace {
using Clock=std::chrono::steady_clock;
using endgame_key::Key;
using endgame_key::pack;
constexpr int win=graphWinScore;
struct Limit {};
Position unpack(Key k,unsigned char& pieceCount) {
    std::string board(90,'0');
    pieceCount=0;
    while(k>2) {
        int item=int(k&endgame_key::pieceMask);
        board[item%90]="0123456789abcde"[item/90];
        ++pieceCount;
        k>>=endgame_key::pieceBits;
    }
    for(int s=81;s>=9;s-=9) board.insert(s,"/");
    return Position::parse(board,int(k)-1);
}
int parentScore(int child) { return child==0?0:-child+(child>0?1:-1); }
struct Edge { int child; short from,to; Move move() const {return {from,to};} };
struct Node {
    Key key;
    int begin=0,count=0,score=0;
    bool dead=false;
    unsigned char turn=0,pieces=0;
    bool pressure=false;
    std::array<bool,2> safe{};
};
struct Answer { int score; Move move; };

class Graph {
    std::unordered_map<Key,int> index;
    std::vector<Node> nodes;
    std::vector<Edge> edges;
    size_t expanded=0;
    bool solved=false;
    bool full=false;
    std::unordered_map<std::string,Answer> verified;
    Clock::time_point deadline;
    bool mobile=false;
    const std::atomic<bool>* cancel=nullptr;
    void checkTime() const { if((cancel && cancel->load(std::memory_order_relaxed)) || Clock::now()>=deadline) throw Limit{}; }
    int intern(Key key) {
        auto [it,fresh]=index.emplace(key,int(nodes.size()));
        if(fresh) nodes.push_back({key});
        return it->second;
    }
    void expand() {
        std::vector<Move> moves;
        while(expanded<nodes.size()) {
            if((expanded%128)==0) checkTime();
            if(nodes.size()>(mobile?150000u:1500000u) || edges.size()>(mobile?1500000u:25000000u)) {full=true;throw Limit{};}
            const Key parent=nodes[expanded].key;
            unsigned char pieceCount;
            auto p=unpack(parent,pieceCount);
            p.legal(moves);
            auto begin=int(edges.size());
            bool dead=!moves.empty() && p.attackingPieces==0;
            if(!dead) for(Move m:moves) {
                int id=intern(endgame_key::afterMove(parent,m,p.cells[m.from]));
                edges.push_back({id,short(m.from),short(m.to)});
            }
            auto& n=nodes[expanded++];
            n.turn=p.turn;
            n.pieces=pieceCount;
            n.pressure=p.check(p.turn);
            if(!n.pressure && n.pieces==5) {
                // Conservative chase test: no eligible attack after the move
                // implies no newly created chase under the project's rules.
                p.turn^=1; p.hash^=geometry().turnKey;
                p.legal(moves,true);
                for(Move m:moves) {
                    int k=kind(p.cells[m.from]);
                    if(k!=5 && k!=7) {n.pressure=true;break;}
                }
            }
            n.begin=begin; n.count=int(edges.size())-begin; n.dead=dead;
        }
    }
    static bool peaceful(const Node& parent,const Node& child) {
        return child.pieces<parent.pieces || !child.pressure || child.count==0;
    }
    void retrograde() {
        // CSR predecessor lists and FIFO propagation in increasing mate distance.
        int size=int(nodes.size());
        std::vector<int> offsets(size+1), remaining(size), queue;
        for(const auto& e:edges) ++offsets[e.child+1];
        for(int i=0;i<size;++i) offsets[i+1]+=offsets[i];
        auto cursor=offsets;
        std::vector<int> parents(edges.size());
        for(int i=0;i<size;++i) {
            if((i%2048)==0) checkTime();
            auto& n=nodes[i]; n.score=0; remaining[i]=n.count;
            if(!n.count && !n.dead) {n.score=-win;queue.push_back(i);}
            for(int j=n.begin;j<n.begin+n.count;++j) parents[cursor[edges[j].child]++]=i;
        }
        for(size_t i=0;i<queue.size();++i) {
            if((i%2048)==0) checkTime();
            int child=queue[i],v=nodes[child].score;
            for(int j=offsets[child];j<offsets[child+1];++j) {
                int parent=parents[j];
                if(nodes[parent].score) continue;
                if(v<0 || --remaining[parent]==0) {
                    nodes[parent].score=parentScore(v);
                    queue.push_back(parent);
                }
            }
        }
        // Certify drawing strategies that never need a forbidden check/chase.
        // For each colour remove states where every peaceful choice loses,
        // or where the opponent has even one reply into the removed set.
        for(int side=0;side<2;++side) {
            queue.clear();
            for(int i=0;i<size;++i) {
                if((i%2048)==0) checkTime();
                auto& n=nodes[i];
                remaining[i]=0;
                if(n.turn==side) for(int j=n.begin;j<n.begin+n.count;++j)
                    remaining[i]+=peaceful(n,nodes[edges[j].child]);
                n.safe[side]=n.turn!=side || n.dead || remaining[i]>0;
                if(!n.safe[side]) queue.push_back(i);
            }
            for(size_t i=0;i<queue.size();++i) {
                if((i%2048)==0) checkTime();
                const int child=queue[i];
                for(int j=offsets[child];j<offsets[child+1];++j) {
                    int parent=parents[j];
                    auto& n=nodes[parent];
                    if(!n.safe[side]) continue;
                    if(n.turn!=side || (peaceful(n,nodes[child]) && --remaining[parent]==0)) {
                        n.safe[side]=false;
                        queue.push_back(parent);
                    }
                }
            }
        }
        solved=true;
    }

    Answer resolve(int id,Position& p,std::vector<StepRecord>& history,const std::vector<Move>& extra={}) {
        checkTime();
        const auto& n=nodes[id];
        if(!n.count) return {n.score,{}};
        // Only the reversible suffix can contain repeated positions.
        std::unordered_set<Key> seen;
        unsigned repeats=0;
        bool doubled=false, proofMayRepeat=false;
        for(const auto& h:history) {
            if(!seen.insert(h.before.hash).second) {
                doubled=true;
                auto past=index.find(pack(h.before));
                if(past!=index.end()) {
                    const auto& other=nodes[past->second];
                    // Along the graph proof the winning colour is constant
                    // and the remaining distance decreases strictly.
                    int relative=other.turn==p.turn?other.score:-other.score;
                    if(relative*n.score>0 && std::abs(relative)>std::abs(n.score))
                        proofMayRepeat=true;
                }
            }
            if(h.before.hash==p.hash && h.before.cells==p.cells) ++repeats;
        }
        doubled |= repeats!=0;
        std::vector<Move> bans=extra;
        if(doubled) {
            auto forbidden=repetitionBans(p,history);
            bans.insert(bans.end(),forbidden.begin(),forbidden.end());
        }
        std::vector<Edge> choices;
        for(int i=n.begin;i<n.begin+n.count;++i) {
            const auto& edge=edges[i];
            if(std::find(bans.begin(),bans.end(),edge.move())==bans.end()) choices.push_back(edge);
        }
        if(choices.empty()) return {-win,{}};
        if(history.size()>=nonCaptureLimit || (repeats>=2 && adjudicateRepetition(p,history)==Repetition::draw)) return {0,{}};
        std::stable_sort(choices.begin(),choices.end(),[&](Edge a,Edge b) {
            return parentScore(nodes[a.child].score)>parentScore(nodes[b.child].score);
        });
        if(n.safe[0] && n.safe[1]) for(const Edge& e:choices) {
            const auto& child=nodes[e.child];
            if(peaceful(n,child) && child.safe[p.turn]) return {0,e.move()};
        }
        // A winning strategy takes strictly decreasing distances even against
        // the slowest reply. Its continuations cannot visit a square layout twice.
        // Only earlier doubled layouts reachable by this proof can invalidate it.
        if(n.score && !proofMayRepeat && bans.empty() && history.size()+win-std::abs(n.score)<=nonCaptureLimit)
            return {n.score,choices.front().move()};
        Answer best{-win-1,{}};
        for(const Edge& e:choices) {
            Move m=e.move();
            Position child=p;
            int cap=child.make(m);
            int v;
            if(cap) {
                std::vector<StepRecord> clean;
                v=resolve(e.child,child,clean).score;
            } else {
                history.push_back({p,m});
                v=resolve(e.child,child,history).score;
                history.pop_back();
            }
            v=parentScore(v);
            if(v>best.score) best={v,m};
            if(v==win-1 || (v==0 && n.safe[1-p.turn])) break;
        }
        return best;
    }
public:
    size_t generated() const {return expanded;}
    std::optional<int> freshCaptureScore(Key key) const {
        if(!solved) return {};
        const auto found=index.find(key);
        if(found==index.end()) return {};
        const auto& n=nodes[found->second];
        if(!n.count) return n.score;
        // Both sides have a certified drawing strategy consisting of peaceful moves.
        if(n.safe[0] && n.safe[1]) return 0;
        // A distance-decreasing mate cannot repeat. With a fresh clock this
        // particular proof also ends before the no-capture draw can intervene.
        if(n.score && win-std::abs(n.score)<=nonCaptureLimit) return n.score;
        return {};
    }
    Answer solve(Position p,const std::vector<StepRecord>& history,const std::vector<Move>& bans,Clock::time_point end,bool mobileLimits,const std::atomic<bool>* token) {
        mobile=mobileLimits; cancel=token;
        deadline=end;
        if(std::count_if(p.cells.begin(),p.cells.end(),[](int piece){return piece!=0;})>5)
            throw std::invalid_argument("endgame graph supports at most five pieces");
        const bool drawn=history.size()>=nonCaptureLimit || p.attackingPieces==0 || adjudicateRepetition(p,history)==Repetition::draw;
        if(drawn || !bans.empty()) {
            auto moves=p.legal();
            auto forbidden=repetitionBans(p,history);
            forbidden.insert(forbidden.end(),bans.begin(),bans.end());
            const bool playable=std::any_of(moves.begin(),moves.end(),[&](Move m) {
                return std::find(forbidden.begin(),forbidden.end(),m)==forbidden.end();
            });
            if(!playable) return {-win,{}};
            if(drawn) return {0,{}};
        }
        auto key=pack(p);
        if(!index.count(key)) {
            *this=Graph{};
            mobile=mobileLimits; cancel=token;
            deadline=end;
            intern(key);
        }
        if(full) throw Limit{};
        if(!solved) {expand();retrograde();}
        std::string context=std::to_string(key)+"/";
        for(const auto& step:history) context+=step.move.code();
        // Same final layout + same reversible suffix uniquely determines
        // all prior layouts (no captures). Root-only bans are also inputs.
        context+="/";
        for(Move m:bans) context+=m.code();
        auto saved=verified.find(context);
        if(saved!=verified.end()) return saved->second;
        // A timeout can unwind resolve() before it pops a speculative move.
        // Keep the played history intact for the fallback search.
        auto line=history;
        auto answer=resolve(index.at(key),p,line,bans);
        if(verified.size()>=4096) verified.clear();
        verified.emplace(context,answer);
        return answer;
    }
};

}
namespace xiangqi {
Move parseMove(const std::string& code) {
    if(code.size()!=4 || code.find_first_not_of("0123456789")!=code.npos || code[0]>'8' || code[2]>'8')
        throw std::invalid_argument("invalid move");
    return {code[0]-'0'+9*(code[1]-'0'),code[2]-'0'+9*(code[3]-'0')};
}
std::vector<StepRecord> reversibleHistory(Position origin,const Position& p,const std::string& seq) {
    std::vector<Move> moves;
    if(seq!="-") {
        if(seq.size()%4 || seq.size()>4*nonCaptureLimit) throw std::invalid_argument("invalid reversible history");
        for(size_t i=0;i<seq.size();i+=4) moves.push_back(parseMove(seq.substr(i,4)));
    }
    auto options=replay(origin,moves);
    if(options.reversibleHistory.size()!=moves.size() || origin.cells!=p.cells || origin.turn!=p.turn)
        throw std::invalid_argument("history mismatch");
    return std::move(options.reversibleHistory);
}
struct EndgameSolver::Impl { Graph graph; bool mobile; };
EndgameSolver::EndgameSolver(bool mobile):impl(std::make_unique<Impl>()) {impl->mobile=mobile;}
EndgameSolver::~EndgameSolver()=default;
std::optional<int> EndgameSolver::freshCaptureScore(endgame_key::Key key) const {
    return impl->graph.freshCaptureScore(key);
}
std::optional<GraphResult> EndgameSolver::solve(Position p,const std::vector<StepRecord>& history,
        const std::vector<Move>& bans,int ms,const std::atomic<bool>* cancel) {
    const auto before=impl->graph.generated();
    try {
        const auto answer=impl->graph.solve(p,history,bans,Clock::now()+std::chrono::milliseconds(ms),impl->mobile,cancel);
        const auto size=impl->graph.generated();
        return GraphResult{answer.move,answer.score,answer.score?win-std::abs(answer.score):0,size,size==before};
    } catch(const Limit&) {return std::nullopt;}
      catch(const std::bad_alloc&) {impl->graph=Graph{};return std::nullopt;}
}
}
