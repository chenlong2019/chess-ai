#include "xiangqi.hpp"
#include "nnue.hpp"
#include "search_history.hpp"
#include "search_tactics.hpp"
#include "exchange_probe.hpp"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <thread>

namespace xiangqi {
namespace {
using Clock=std::chrono::steady_clock;
constexpr int infinity=999999, mate=infinity-1000, maxPly=96;
// A proven graph continuation can extend beyond the explicit search stack.
constexpr int mateThreshold=mate-maxPly-graphWinScore;
constexpr int checkExtensionPlies=4, pinCheckExtensionPlies=checkExtensionPlies+2;

int nnueLeafScore(const Position& pos,const NnueAccumulator& nnue) {
    constexpr int imbalanceThreshold=400, compensationAllowance=200, transitionWidth=200;
    const int raw=nnue.evaluate(pos), residual=raw-pos.base;
    const int imbalance=std::abs(pos.base)-imbalanceThreshold;
    const int excess=std::abs(residual)-compensationAllowance;
    if(imbalance<=0 || excess<=0 || ((pos.base<0)==(residual<0))) return raw;
    // In a materially uneven position, retain the first 200 points of
    // compensation. Gradually discount up to half of the excess.
    const int discount=(excess-excess/2)*std::min(imbalance,transitionWidth)/transitionWidth;
    return raw+(residual<0 ? discount : -discount);
}

enum Bound { exact, lower, upper };
struct Entry {
    std::uint64_t key=0; Move best; int depth=-1, score=0; Bound bound=exact;
    std::uint64_t ruleKey=0;
};
enum class LegalMoves : std::uint8_t { unknown, none, available };
struct CachedPosition {
    std::uint64_t key=0;
    int score=0;
    bool hasScore=false;
    LegalMoves legal=LegalMoves::unknown;
};
struct Shared {
    std::vector<Entry> table=std::vector<Entry>(1<<16);
    std::array<std::mutex,256> locks;
    std::atomic<bool> stop{false};
    Clock::time_point deadline;
    const std::atomic<bool>* cancel=nullptr;
    std::unique_ptr<detail::ExchangeProbe> exchange;
    Entry probe(std::uint64_t key) {
        std::lock_guard<std::mutex> guard(locks[key%locks.size()]);
        return table[key%table.size()];
    }
    void store(Entry entry) {
        std::lock_guard<std::mutex> guard(locks[entry.key%locks.size()]);
        auto& old=table[entry.key%table.size()];
        if(old.key!=entry.key || old.ruleKey!=entry.ruleKey || old.depth<=entry.depth) old=entry;
    }
};
template<bool profile>
class Context {
    QStats stats;
    Position pos;
    std::optional<AttackState> attacks;
    std::optional<NnueAccumulator> nnue;
    const EvalWeights* weights;
    Shared& shared;
    // The key includes the side to move. Both fields describe the board alone.
    static constexpr std::size_t cacheSlots=1<<16;
    std::vector<CachedPosition> positions=std::vector<CachedPosition>(cacheSlots);
    detail::SearchHistory repetition;
    std::array<std::array<Move,2>,maxPly> killers{};
    std::array<std::vector<Move>,maxPly> movesAtPly;
    std::array<std::vector<int>,maxPly> scoresAtPly;
    int history[90][90]{};
    int id;
    std::array<int,maxPly> quietPliesAt{};
    std::array<bool,maxPly> pinChecksAt{};
    std::uint64_t ttKey(int ply) const {
        // The same board can have different values under the 60-ply rule,
        // including clocks supplied without a complete repetition history.
        // The remaining window for extending checks changes the effective depth.
        const auto pinPhase=pinChecksAt[ply]?std::uint64_t(pinCheckExtensionPlies-ply)*0x165667b19e3779f9ULL:0;
        // Only the opponent's first reply can receive the loose-rook extension.
        const auto replyPhase=ply==1 ? 0x632be59bd9b4e019ULL : 0ULL;
        return replyPhase ^ pinPhase ^ repetition.signature() ^ (std::uint64_t(quietPliesAt[ply])*0x9e3779b97f4a7c15ULL);
    }
    bool expired() {
        if(shared.stop.load(std::memory_order_relaxed)) return true;
        if((!shared.cancel || !shared.cancel->load(std::memory_order_relaxed)) && Clock::now()<shared.deadline) return false;
        shared.stop.store(true,std::memory_order_relaxed);
        return true;
    }
    int priority(Move m,Move pv,int ply) const {
        if(m==pv) return 2000000;
        if(pos.cells[m.to]) {
            const int attacker=kind(pos.cells[m.from]), victim=kind(pos.cells[m.to]);
            const int exchangeOrder=16*value[victim]-value[attacker];
            // Try expensive captures on defended squares after quiet moves.
            // Sacrifices remain candidates and are exempt from late-move reductions.
            if(attacker!=5 && value[attacker]>value[victim] && pos.captureTargetDefended(m))
                return -500000+exchangeOrder;
            return 500000+exchangeOrder;
        }
        if(detail::createsFlyingGeneralPin(pos,m)) return 410000;
        if(m==killers[ply][0]) return 400000;
        if(m==killers[ply][1]) return 390000;
        return history[m.from][m.to];
    }
    int lateQuietReduction(Move m,Move hashMove,int ply,int depth,int index,bool wideWindow) const {
        if(depth<3 || index<4) return 0;
        // Keep the original one-ply reduction near the horizon and for
        // successful refutations. Quiet threats can set up mate several plies later.
        if(depth<5 || index<(wideWindow?15:7) || m==hashMove ||
           m==killers[ply][0] || m==killers[ply][1] || history[m.from][m.to]>=4*depth*depth)
            return 1;
        if(!wideWindow && depth>=8 && index>=16) return 3;
        return 2;
    }
    std::size_t scoreMoves(const std::vector<Move>& moves,Move best,int ply) {
        if(moves.size()<2) return 0;
        // Descendants can update the history table. Keep these priorities until
        // the parent is finished so that LMR sees the same order throughout.
        auto& scores=scoresAtPly[ply];
        scores.resize(moves.size());
        std::size_t first=0;
        for(std::size_t i=0;i<moves.size();++i) {
            scores[i]=priority(moves[i],best,ply);
            if(scores[i]>scores[first]) first=i;
        }
        return first;
    }
    void sortScoredMoves(std::vector<Move>& moves,int ply) {
        auto& scores=scoresAtPly[ply];
        for(std::size_t i=1;i<moves.size();++i) {
            const Move m=moves[i];
            const int score=scores[i];
            std::size_t j=i;
            while(j>0 && scores[j-1]<score) {
                moves[j]=moves[j-1];
                scores[j]=scores[j-1];
                --j;
            }
            moves[j]=m;
            scores[j]=score;
        }
    }
    Move orderedMove(std::vector<Move>& moves,int ply,std::size_t first,std::size_t i) {
        if(i==0) return moves[first];
        if(i==1) {
            if(moves.size()==2) return moves[1-first];
            // Stable sorting puts the already searched move at index zero.
            sortScoredMoves(moves,ply);
            if constexpr(profile) if(ply>0) ++stats.sortedLists;
        }
        return moves[i];
    }
    int make(Move m) {
        repetition.push(pos,m);
        int captured=pos.make(m);
        if(nnue) nnue->afterMake(pos,m,captured);
        else attacks->markChanged(m);
        return captured;
    }
    void undo(Move m,int captured) {
        repetition.pop();
        pos.undo(m,captured);
        if(nnue) nnue->afterUndo();
        else attacks->markChanged(m);
    }
    CachedPosition& cachedPosition() {
        auto& entry=positions[pos.hash & (cacheSlots-1)];
        if(entry.key!=pos.hash) entry=CachedPosition{pos.hash};
        return entry;
    }
    bool hasPlayableMove() {
        if constexpr(profile) ++stats.legalMoveQueries;
        if(!repetition.hasDoubles()) {
            auto& entry=cachedPosition();
            if(entry.legal==LegalMoves::unknown) {
                entry.legal=pos.hasLegalMove()?LegalMoves::available:LegalMoves::none;
            } else if constexpr(profile) {
                ++stats.legalMoveCacheHits;
            }
            return entry.legal==LegalMoves::available;
        }
        // A third occurrence can prohibit an otherwise legal reply on this path.
        if constexpr(profile) ++stats.legalMoveHistoryChecks;
        for(Move m:pos.legal()) {
            if(pos.cells[m.to]) return true;
            const auto mover=pos.turn?Repetition::blackResponsible:Repetition::redResponsible;
            repetition.push(pos,m);
            pos.make(m);
            const auto status=repetition.classify(pos);
            pos.undo(m,0);
            repetition.pop();
            if(status!=mover) return true;
        }
        return false;
    }
    int evaluate() const {
        const int score=nnue ? nnueLeafScore(pos,*nnue) :
            (weights ? attacks->evalSample(pos).weighted(*weights) : attacks->evaluate(pos));
        return (pos.turn?-1:1)*score;
    }
    int quietEval() {
        Clock::time_point start;
        if constexpr(profile) { start=Clock::now(); ++stats.evalCalls; }
        auto& entry=cachedPosition();
        if(!entry.hasScore) {
            entry.score=evaluate();
            entry.hasScore=true;
        } else if constexpr(profile) {
            ++stats.evalHits;
        }
        if constexpr(profile)
            stats.evalNs+=std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now()-start).count();
        return entry.score;
    }
    int visit(int depth,int alpha,int beta,int ply,int quietPly,bool checked) {
        ++nodes;
        if((nodes%128==0 && expired()) || shared.stop.load(std::memory_order_relaxed)) return 0;
        const auto repeat=repetition.classify(pos);
        // The advancing side cannot complete its own long check/chase.
        // The defender may restore the position and require the aggressor to vary.
        if(repeat==(pos.turn?Repetition::redResponsible:Repetition::blackResponsible)) return infinity;
        if(pos.attackingPieces==0 || quietPliesAt[ply]==nonCaptureLimit || repeat==Repetition::draw)
            return hasPlayableMove()?0:-mate+ply;
        if(shared.exchange && quietPliesAt[ply]==0) {
            if constexpr(profile) ++stats.exchangeLookups;
            if(auto proof=shared.exchange->lookup(pos)) {
                if constexpr(profile) ++stats.exchangeHits;
                if(!*proof) return 0;
                const int distance=graphWinScore-std::abs(*proof);
                return (*proof>0?1:-1)*(mate-ply-distance);
            }
        }
        // Losing now is the lowest possible score; a win takes at least one more ply.
        // A prohibited repetition above must still return its own sentinel.
        const int fastestWin=mate-ply-1, immediateLoss=-mate+ply;
        if(alpha>=fastestWin || beta<=immediateLoss) {
            if constexpr(profile) ++stats.mateDistanceCutoffs;
            return alpha>=fastestWin ? fastestWin : immediateLoss;
        }
        if(ply>=maxPly-1 || (quietPly>6 && quietPliesAt[ply]<nonCaptureLimit-1))
            return hasPlayableMove()?quietEval():-mate+ply;
        bool quiet=depth<=0;
        Entry entry;
        if(!quiet) {
            entry=shared.probe(pos.hash);
            if(entry.key!=pos.hash) entry=Entry{};
            if(entry.depth>=depth && entry.ruleKey==ttKey(ply)) {
                int v=entry.score;
                if(v>=mateThreshold) v-=ply;
                if(v<=-mateThreshold) v+=ply;
                if(entry.bound==exact || (entry.bound==lower && v>=beta) || (entry.bound==upper && v<=alpha)) return v;
            }
        }
        auto& moves=movesAtPly[ply];
        // On the last reversible ply a player must capture, win now, or draw.
        // Standing pat here would incorrectly preserve a static advantage.
        const bool capturesOnly=quiet && !checked && quietPliesAt[ply]<nonCaptureLimit-1;
        if constexpr(profile) stats.nodes+=quiet;
        int best=-infinity;
        if(capturesOnly) {
            best=quietEval();
            if(best>=beta || quietPly>=6) {
                // A side with no legal move loses, even when it is not in check.
                if(!hasPlayableMove()) return -mate+ply;
                if constexpr(profile) stats.standPatCuts+=best>=beta;
                return best;
            }
            alpha=std::max(alpha,best);
        }

        Clock::time_point start;
        if constexpr(profile) if(capturesOnly) start=Clock::now();
        pos.legal(moves,capturesOnly,checked);
        if constexpr(profile) if(capturesOnly) {
            ++stats.captureLists;
            stats.captures+=moves.size();
            stats.captureNs+=std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now()-start).count();
        }
        if(moves.empty()) {
            if(capturesOnly && hasPlayableMove()) return best;
            return -mate+ply;
        }
        const auto first=scoreMoves(moves,entry.best,ply);
        if constexpr(profile) stats.multiMoveLists+=moves.size()>1;
        int original=alpha;
        Move bestMove;
        int index=0;
        for(std::size_t i=0;i<moves.size();++i) {
            const Move m=orderedMove(moves,ply,first,i);
            const bool rookThreat=ply==1 && depth>=3 && detail::newlyAttacksLooseRook(pos,m);
            const bool pin=!quiet && detail::createsFlyingGeneralPin(pos,m);
            int cap=make(m);
            quietPliesAt[ply+1]=cap?0:quietPliesAt[ply]+1;
            bool givesCheck=pos.check(pos.turn);
            // A quiet pin can force counterchecks. Search the ensuing checks for
            // one extra move by each side, even if a king leaves the file to evade.
            pinChecksAt[ply+1]=ply+1<pinCheckExtensionPlies && (pinChecksAt[ply] || (pin && ply<checkExtensionPlies));
            const bool extendCheck=!quiet && givesCheck && (ply<checkExtensionPlies || pinChecksAt[ply]);
            const int next=depth-1+(extendCheck || rookThreat);
            int score;
            if(quiet || !index) score=-visit(next,-beta,-alpha,ply+1,quietPly+quiet,givesCheck);
            else {
                const int reduce=(cap || checked || givesCheck || pin || rookThreat)?0:
                    lateQuietReduction(m,entry.best,ply,depth,index,beta-original>1);
                score=-visit(next-reduce,-alpha-1,-alpha,ply+1,0,givesCheck);
                if(reduce && score>alpha) score=-visit(next,-alpha-1,-alpha,ply+1,0,givesCheck);
                if(score>alpha && score<beta) score=-visit(next,-beta,-alpha,ply+1,0,givesCheck);
            }
            undo(m,cap);
            if(shared.stop.load(std::memory_order_relaxed)) break;
            if(score==-infinity) continue;
            ++index;
            if(score>best) { best=score; bestMove=m; }
            alpha=std::max(alpha,best);
            if(alpha>=beta) {
                if constexpr(profile) if(!quiet) {
                    ++stats.betaCutoffs;
                    stats.firstMoveCutoffs+=index==1;
                }
                if(!quiet && !cap) {
                    if(!(m==killers[ply][0])) { killers[ply][1]=killers[ply][0]; killers[ply][0]=m; }
                    auto& h=history[m.from][m.to]; h=std::min(300000,h+depth*depth);
                }
                break;
            }
        }
        if(shared.stop.load(std::memory_order_relaxed)) return 0;
        if(index==0) return -mate+ply;
        if(!quiet) {
            int v=best;
            if(v>=mateThreshold) v+=ply;
            if(v<=-mateThreshold) v-=ply;
            shared.store({pos.hash,bestMove,depth,v,best<=original?upper:best>=beta?lower:exact,ttKey(ply)});
        }
        return best;
    }
public:
    std::uint64_t nodes=0;
    Context(const Position& p,Shared& s,int worker,const EvalWeights* model,const NnueModel* network):
        pos(p),weights(model),shared(s),id(worker) {
        if(network) nnue.emplace(*network,pos);
        else attacks.emplace(pos);
    }
    Result run(std::vector<Move> moves,const Options& options) {
        std::rotate(moves.begin(),moves.begin()+id%moves.size(),moves.end());
        quietPliesAt[0]=options.quietPlies;
        const auto endsAtChild=[&](Move m) {
            const int captured=pos.cells[m.to];
            return captured ? pos.attackingPieces==1 && attackingPiece(captured)
                            : options.quietPlies==nonCaptureLimit-1;
        };
        const bool finalPly=(options.quietPlies==nonCaptureLimit-1 || pos.attackingPieces==1) &&
            std::all_of(moves.begin(),moves.end(),endsAtChild);
        repetition.init(options.reversibleHistory);
        Result completed{moves.front(),0,0,0};
        if(endsAtChild(completed.best)) {
            // Even if the first iteration is interrupted, this particular move
            // will end the game. Score its actual result with mate priority.
            int captured=make(completed.best);
            completed.score=hasPlayableMove()?0:mate-1;
            undo(completed.best,captured);
        } else completed.score=evaluate();
        for(int d=1;d<=options.depth;++d) {
            const auto first=scoreMoves(moves,completed.best,0);
            int high=-infinity;
            Move leader;
            for(std::size_t i=0;i<moves.size();++i) {
                if(expired()) break;
                const Move m=orderedMove(moves,0,first,i);
                pinChecksAt[1]=detail::createsFlyingGeneralPin(pos,m);
                int cap=make(m);
                quietPliesAt[1]=cap?0:quietPliesAt[0]+1;
                // Compatibility for clients providing only hashes. Without moves
                // they do not identify a side responsible for checking or chasing.
                int cost=0;
                if(options.reversibleHistory.empty() && !options.history.empty())
                    cost=48*std::min<int>(3,std::count(options.history.begin(),options.history.end(),pos.hash));
                int score=-visit(d-1,-infinity,cost?infinity:-high,1,0,pos.check(pos.turn));
                if(score!=0 && std::abs(score)<mateThreshold) score-=cost;
                undo(m,cap);
                if(shared.stop.load(std::memory_order_relaxed)) break;
                if(score>high) { high=score; leader=m; }
                if(high==mate-1) break;
            }
            if(shared.stop.load(std::memory_order_relaxed)) break;
            completed={leader,high,d,nodes};
            if(finalPly || std::abs(high)>=mateThreshold) {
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
    for(double w:options.weights) if(!std::isfinite(w) || std::abs(w)>maxEvalWeight)
        throw std::invalid_argument("invalid evaluation weight");
    const bool learned=std::any_of(options.weights.begin(),options.weights.end(),[](double w){return w!=0;});
    if(learned && options.nnue) throw std::invalid_argument("NNUE and Texel weights cannot be combined");
    if(options.depth<1 || options.depth>64 || options.milliseconds<1 || options.threads<1 || options.threads>32)
        throw std::invalid_argument("invalid search limits");
    if(options.quietPlies<0 || options.quietPlies>nonCaptureLimit)
        throw std::invalid_argument("quiet plies must be 0..60");
    if(options.reversibleHistory.size()>static_cast<std::size_t>(options.quietPlies))
        throw std::invalid_argument("reversible suffix is longer than the non-capture clock");
    if(options.stats) {
        if(options.threads!=1) throw std::invalid_argument("profiling requires one thread");
        *options.stats={};
    }
    auto moves=root.legal();
    const auto forbidden=repetitionBans(root,options.reversibleHistory);
    moves.erase(std::remove_if(moves.begin(),moves.end(),[&](Move m){
        return std::find(options.banned.begin(),options.banned.end(),m)!=options.banned.end() ||
               std::find(forbidden.begin(),forbidden.end(),m)!=forbidden.end();
    }),moves.end());
    if(moves.empty()) return {{},-mate,0,0};
    if(root.attackingPieces==0 || options.quietPlies==nonCaptureLimit ||
       adjudicateRepetition(root,options.reversibleHistory)==Repetition::draw) return {{},0,0,0};
    Shared shared;
    shared.cancel=options.cancel;
    const auto start=Clock::now();
    shared.deadline=start+std::chrono::milliseconds(options.milliseconds);
    std::uint64_t exchangeSeeds=0;
    shared.exchange=detail::ExchangeProbe::prepare(root,moves,options,shared.deadline,exchangeSeeds);
    const auto exchangeMs=std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now()-start).count();
    int workers=std::min<int>(moves.size(),options.threads);
    std::vector<std::thread> pool;
    std::vector<Result> results(workers);
    auto run=[&](int i){
        const auto* weights=learned?&options.weights:nullptr;
        if(options.stats) results[i]=Context<true>(root,shared,i,weights,options.nnue.get()).run(moves,options);
        else results[i]=Context<false>(root,shared,i,weights,options.nnue.get()).run(moves,options);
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
    if(options.stats) {
        options.stats->exchangeSeeds=exchangeSeeds;
        options.stats->exchangeMs=exchangeMs;
    }
    // Each worker searches every root move and publishes only completed depths.
    // Prefer a proven mate, then the deepest result. Ties keep the main worker first.
    auto chosen=std::find_if(results.begin(),results.end(),[](const Result& r) {
        return r.depth>0 && std::abs(r.score)>=mateThreshold;
    });
    if(chosen==results.end()) chosen=std::max_element(results.begin(),results.end(),[](const Result& a,const Result& b) {
        return a.depth<b.depth;
    });
    Result result=*chosen;
    result.workers=workers;
    result.nodes=0;
    for(const auto& r:results) result.nodes+=r.nodes;
    return result;
}
}

