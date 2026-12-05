#include "xiangqi.hpp"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <mutex>
#include <stdexcept>
#include <thread>

namespace xiangqi {
namespace {
using Clock=std::chrono::steady_clock;
constexpr int infinity=999999, mate=infinity-1000, maxPly=96;
enum Bound { exact, lower, upper };
struct Entry { std::uint64_t key=0; Move best; int depth=-1, score=0; Bound bound=exact; };
struct Shared {
    std::vector<Entry> table=std::vector<Entry>(1<<16);
    std::array<std::mutex,256> locks;
    std::atomic<bool> stop{false};
    Clock::time_point deadline;
    const std::atomic<bool>* cancel=nullptr;
    Entry probe(std::uint64_t key) {
        std::lock_guard<std::mutex> guard(locks[key%locks.size()]);
        return table[key%table.size()];
    }
    void store(Entry entry) {
        std::lock_guard<std::mutex> guard(locks[entry.key%locks.size()]);
        auto& old=table[entry.key%table.size()];
        if(old.key!=entry.key || old.depth<=entry.depth) old=entry;
    }
};
template<bool profile>
class Context {
    QStats stats;
    Position pos;
    Shared& shared;
    std::vector<std::uint64_t> path;
    std::array<bool,maxPly> checkedAt{};
    std::uint64_t repetitionHits=0;
    std::array<bool,maxPly> cyclingAt{};
    std::array<std::array<Move,2>,maxPly> killers{};
    std::array<std::vector<Move>,maxPly> movesAtPly;
    std::vector<int> orderScores;
    int history[90][90]{};
    int id;
    bool expired() {
        if(shared.stop.load(std::memory_order_relaxed)) return true;
        if((!shared.cancel || !shared.cancel->load(std::memory_order_relaxed)) && Clock::now()<shared.deadline) return false;
        shared.stop.store(true,std::memory_order_relaxed);
        return true;
    }
    int priority(Move m,Move pv,int ply) const {
        if(m==pv) return 2000000;
        if(pos.cells[m.to]) return 500000+16*value[kind(pos.cells[m.to])]-value[kind(pos.cells[m.from])];
        if(m==killers[ply][0]) return 400000;
        if(m==killers[ply][1]) return 390000;
        return history[m.from][m.to];
    }
    void order(std::vector<Move>& moves,Move best,int ply) {
        // Stable insertion sort; equal scores keep their original generation order.
        // Scores are needed only during sorting, so all plies share this scratch space.
        orderScores.resize(moves.size());
        for(std::size_t i=0;i<moves.size();++i) {
            const Move m=moves[i];
            const int score=priority(m,best,ply);
            std::size_t j=i;
            while(j>0 && orderScores[j-1]<score) {
                moves[j]=moves[j-1];
                orderScores[j]=orderScores[j-1];
                --j;
            }
            moves[j]=m;
            orderScores[j]=score;
        }
    }
    int evaluate() const { return (pos.turn?-1:1)*pos.evaluate(); }
    int quietEval() {
        if constexpr(!profile) return evaluate();
        auto start=Clock::now();
        int score=evaluate();
        ++stats.evalCalls;
        stats.evalNs+=std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now()-start).count();
        return score;
    }
    int visit(int depth,int alpha,int beta,int ply,int quietPly,bool checked) {
        ++nodes;
        if((nodes%128==0 && expired()) || shared.stop.load(std::memory_order_relaxed)) return 0;
        checkedAt[ply]=checked;
        const auto repetitionStart=repetitionHits;
        bool cycling=cyclingAt[ply-1];
        int occurrences=1;
        for(int prior=ply-2;prior>=0;prior-=2) {
            if(path[prior]!=pos.hash) continue;
            ++repetitionHits;
            // Inspect moves entering each position in this cycle. A checked
            // side at equal parity is the player to move at this node.
            bool checkedEveryTurn[2]={true,true};
            for(int i=prior+1;i<=ply;++i)
                checkedEveryTurn[(ply-i)%2] &= checkedAt[i];
            if(checkedEveryTurn[0]==checkedEveryTurn[1]) return 0;
            cycling=true;
            // Only the checking move that would complete a third occurrence
            // is forbidden. Its parent must search the other legal moves.
            if(++occurrences>=3 && checkedEveryTurn[0]) return infinity;
        }

        cyclingAt[ply]=cycling;
        if(ply>=maxPly-1) return pos.hasLegalMove()?evaluate():-mate+ply;
        bool quiet=depth<=0;
        Entry entry;
        if(!quiet) {
            entry=shared.probe(pos.hash);
            if(entry.key!=pos.hash) entry=Entry{};
            if(!cycling && entry.depth>=depth) {
                int v=entry.score;
                if(v>=mate-maxPly) v-=ply;
                if(v<=-mate+maxPly) v+=ply;
                if(entry.bound==exact || (entry.bound==lower && v>=beta) || (entry.bound==upper && v<=alpha)) return v;
            }
        }
        auto& moves=movesAtPly[ply];
        const bool capturesOnly=quiet && !checked;
        Clock::time_point start;
        std::uint64_t generationNs=0;
        if constexpr(profile) {
            stats.nodes+=quiet;
            if(capturesOnly) start=Clock::now();
        }
        pos.legal(moves,capturesOnly);
        if constexpr(profile) if(capturesOnly) {
            generationNs=std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now()-start).count();
            ++stats.captureLists;
            stats.captures+=moves.size();
            stats.captureNs+=generationNs;
        }
        if(moves.empty() && (!quiet || checked || !pos.hasLegalMove())) return -mate+ply;
        int best=-infinity;
        if(quiet && !checked) {
            best=quietEval();
            if constexpr(profile) if(best>=beta) {
                ++stats.standPatCuts;
                stats.unusedCaptures+=moves.size();
                stats.unusedCaptureNs+=generationNs;
            }
            if(best>=beta || quietPly>=6 || moves.empty()) return best;
            alpha=std::max(alpha,best);
        }
        order(moves,entry.best,ply);
        int original=alpha;
        Move bestMove;
        path.push_back(pos.hash);
        int index=0;
        for(Move m:moves) {
            int cap=pos.make(m);
            bool givesCheck=pos.check(pos.turn);
            int next=depth-1+(!quiet && givesCheck && ply<4);
            int score;
            if(quiet && quietPly>=6) score=-quietEval();
            else if(quiet || !index) score=-visit(next,-beta,-alpha,ply+1,quietPly+quiet,givesCheck);
            else {
                bool reduce=depth>=3 && index>=4 && !cap && !checked && !givesCheck;
                score=-visit(next-int(reduce),-alpha-1,-alpha,ply+1,0,givesCheck);
                if(reduce && score>alpha) score=-visit(next,-alpha-1,-alpha,ply+1,0,givesCheck);
                if(score>alpha && score<beta) score=-visit(next,-beta,-alpha,ply+1,0,givesCheck);
            }
            pos.undo(m,cap);
            if(shared.stop.load(std::memory_order_relaxed)) break;
            if(score==-infinity) continue;
            ++index;
            if(score>best) { best=score; bestMove=m; }
            alpha=std::max(alpha,best);
            if(alpha>=beta) {
                if(!quiet && !cap) {
                    if(!(m==killers[ply][0])) { killers[ply][1]=killers[ply][0]; killers[ply][0]=m; }
                    auto& h=history[m.from][m.to]; h=std::min(300000,h+depth*depth);
                }
                break;
            }
        }
        path.pop_back();
        if(shared.stop.load(std::memory_order_relaxed)) return 0;
        if(index==0) return -mate+ply;
        if(!quiet && !cycling && repetitionStart==repetitionHits) {
            int v=best;
            if(v>=mate-maxPly) v+=ply;
            if(v<=-mate+maxPly) v-=ply;
            shared.store({pos.hash,bestMove,depth,v,best<=original?upper:best>=beta?lower:exact});
        }
        return best;
    }
public:
    std::uint64_t nodes=0;
    Context(Position p,Shared& s,int worker):pos(p),shared(s),id(worker) {}
    Result run(std::vector<Move> moves,const Options& options) {
        std::rotate(moves.begin(),moves.begin()+id%moves.size(),moves.end());
        Result completed{moves.front(),evaluate(),0,0};
        // Callers provide adjudicated root bans from the actual game history.
        path.push_back(pos.hash);
        for(int d=1;d<=options.depth;++d) {
            order(moves,completed.best,0);
            int high=-infinity;
            Move leader;
            for(Move m:moves) {
                if(expired()) break;
                int cap=pos.make(m);
                int cost=48*std::min<int>(3,std::count(options.history.begin(),options.history.end(),pos.hash));
                // Search repeated candidates with a full window: history only
                // discounts ordinary evaluations, never a mate or its distance.
                int score=-visit(d-1,-infinity,cost?infinity:-high,1,0,pos.check(pos.turn));
                if(std::abs(score)<mate-maxPly) score-=cost;
                pos.undo(m,cap);
                if(shared.stop.load(std::memory_order_relaxed)) break;
                if(score>high) { high=score; leader=m; }
                if(high==mate-1) break;
            }
            if(shared.stop.load(std::memory_order_relaxed)) break;
            completed={leader,high,d,nodes};
            if(std::abs(high)>=mate-maxPly) {
                shared.stop.store(true,std::memory_order_relaxed);
                break;
            }
        }
        if constexpr(profile) *options.stats=stats;
        completed.nodes=nodes;
        return completed;
    }
};
}
Result search(const Position& root,const Options& options) {
    if(options.depth<1 || options.depth>64 || options.milliseconds<1 || options.threads<1 || options.threads>32)
        throw std::invalid_argument("invalid search limits");
    if(options.stats) {
        if(options.threads!=1) throw std::invalid_argument("profiling requires one thread");
        *options.stats={};
    }
    Position p=root;
    auto moves=p.legal();
    moves.erase(std::remove_if(moves.begin(),moves.end(),[&](Move m){
        return std::find(options.banned.begin(),options.banned.end(),m)!=options.banned.end();
    }),moves.end());
    if(moves.empty()) return {{},-mate,0,0};
    Shared shared;
    shared.cancel=options.cancel;
    shared.deadline=Clock::now()+std::chrono::milliseconds(options.milliseconds);
    int workers=std::min<int>(moves.size(),options.threads);
    std::vector<std::thread> pool;
    std::vector<Result> results(workers);
    auto run=[&](int i){
        if(options.stats) results[i]=Context<true>(root,shared,i).run(moves,options);
        else results[i]=Context<false>(root,shared,i).run(moves,options);
    };
    try {
        for(int i=1;i<workers;++i) pool.emplace_back(run,i);
        run(0);
    } catch(...) {
        shared.stop=true;
        for(auto& t:pool) t.join();
        throw;
    }
    shared.stop=true;
    for(auto& t:pool) t.join();
    // Each worker searches every root move. A completed mate result from
    // any of them can be played even if the main iteration was interrupted.
    auto solved=std::find_if(results.begin(),results.end(),[](const Result& r) {
        return r.depth>0 && std::abs(r.score)>=mate-maxPly;
    });
    Result result=solved==results.end()?results.front():*solved;
    result.workers=workers;
    result.nodes=0;
    for(const auto& r:results) result.nodes+=r.nodes;
    return result;
}
}

