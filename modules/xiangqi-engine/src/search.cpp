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
    std::uint16_t generation=0;
};
enum class LegalMoves : std::uint8_t { unknown, none, available };
struct CachedPosition {
    std::uint64_t key=0;
    int score=0;
    bool hasScore=false;
    LegalMoves legal=LegalMoves::unknown;
};
// The 64-bit payload holds two 7-bit squares, 7 bits of depth, the signed
// 32-bit score, 2 bound bits and the remaining 9 bits of generation.
constexpr unsigned generationShift=55;
constexpr std::uint16_t generationMask=0x1ff;
constexpr std::uint16_t generationAge(std::uint16_t current,std::uint16_t stored) {
    return (unsigned(current)-unsigned(stored))&generationMask;
}
constexpr std::uint64_t packEntry(const Entry& entry) {
    const std::uint64_t move=std::uint64_t(entry.best.from)|(std::uint64_t(entry.best.to)<<7);
    const std::uint64_t depth=std::uint64_t(entry.depth+1)&0x7f;
    const std::uint64_t generation=entry.generation&generationMask;
    return move|(depth<<14)|(std::uint64_t(std::uint32_t(entry.score))<<21)|
        (std::uint64_t(entry.bound)<<53)|(generation<<generationShift);
}
constexpr Entry unpackEntry(std::uint64_t key,std::uint64_t ruleKey,std::uint64_t data) {
    Entry entry;
    entry.key=key;
    entry.ruleKey=ruleKey;
    entry.best={int(data&0x7f),int((data>>7)&0x7f)};
    entry.depth=int((data>>14)&0x7f)-1;
    entry.score=int(std::int32_t(std::uint32_t(data>>21)));
    entry.bound=Bound((data>>53)&3);
    entry.generation=std::uint16_t((data>>generationShift)&generationMask);
    return entry;
}
static_assert([] {
    for(unsigned generation=0;generation<=generationMask;++generation) {
        for(Bound bound:{exact,lower,upper}) {
            const Entry original{17,{0,89},64,-123456,bound,42,std::uint16_t(generation)};
            const Entry copy=unpackEntry(original.key,original.ruleKey,packEntry(original));
            if(copy.bound!=bound || copy.generation!=generation || copy.score!=original.score ||
               copy.depth!=original.depth || copy.best.from!=0 || copy.best.to!=89) return false;
        }
    }
    return generationAge(0,generationMask)==1;
}(), "TT bound and generation must round-trip independently");
struct AtomicEntry {
    std::atomic<std::uint64_t> version{0};
    std::atomic<std::uint64_t> key{0};
    std::atomic<std::uint64_t> ruleKey{0};
    std::atomic<std::uint64_t> data{0};
    Entry read() const {
        for(;;) {
            const auto before=version.load(std::memory_order_acquire);
            if(before&1) continue;
            const auto storedKey=key.load(std::memory_order_relaxed);
            const auto storedRule=ruleKey.load(std::memory_order_relaxed);
            const auto dataBits=data.load(std::memory_order_relaxed);
            const auto after=version.load(std::memory_order_acquire);
            if(before==after) return unpackEntry(storedKey,storedRule,dataBits);
        }
    }
    void write(const Entry& entry) {
        std::uint64_t observed=version.load(std::memory_order_relaxed);
        for(;;) {
            if(observed&1) {
                std::this_thread::yield();
                observed=version.load(std::memory_order_relaxed);
                continue;
            }
            if(version.compare_exchange_weak(observed,observed+1,
                std::memory_order_acquire,std::memory_order_relaxed)) break;
        }
        const auto old=readUnlocked();
        if(old.key!=entry.key || old.ruleKey!=entry.ruleKey || old.depth<=entry.depth) {
            key.store(entry.key,std::memory_order_relaxed);
            ruleKey.store(entry.ruleKey,std::memory_order_relaxed);
            data.store(packEntry(entry),std::memory_order_relaxed);
        }
        version.store(observed+2,std::memory_order_release);
    }
private:
    Entry readUnlocked() const {
        return unpackEntry(key.load(std::memory_order_relaxed),
            ruleKey.load(std::memory_order_relaxed),
            data.load(std::memory_order_relaxed));
    }
};
class TranspositionTable {
public:
    static constexpr std::size_t clusterCount=1<<18;
    static constexpr int ways=2;
    struct Cluster {
        std::array<AtomicEntry,ways> entries;
    };
    TranspositionTable() : clusters(clusterCount), current{0} {}
    std::uint16_t nextGeneration() {
        return (current.fetch_add(1,std::memory_order_relaxed)+1)&generationMask;
    }
    Entry probe(std::uint64_t key,std::uint64_t ruleKey) const {
        const auto& cluster=clusters[key&(clusterCount-1)];
        Entry sameBoard,best;
        const auto generation=current.load(std::memory_order_relaxed);
        for(const auto& slot:cluster.entries) {
            const Entry candidate=slot.read();
            if(candidate.key!=key) continue;
            if(sameBoard.key!=key || generationAge(generation,candidate.generation)<generationAge(generation,sameBoard.generation))
                sameBoard=candidate;
            if(candidate.ruleKey==ruleKey && (best.key!=key || candidate.depth>best.depth ||
               (candidate.depth==best.depth && generationAge(generation,candidate.generation)<generationAge(generation,best.generation))))
                best=candidate;
        }
        return best.key==key?best:sameBoard;
    }
    void store(Entry entry,std::uint16_t generation) {
        entry.generation=generation&generationMask;
        auto& cluster=clusters[entry.key&(clusterCount-1)];
        int target=-1;
        for(int i=0;i<ways;++i) {
            const Entry old=cluster.entries[i].read();
            if(old.key==entry.key && old.ruleKey==entry.ruleKey) { target=i; break; }
        }
        if(target<0) for(int i=0;i<ways;++i) {
            if(cluster.entries[i].read().key==0) { target=i; break; }
        }
        if(target<0) {
            auto replacementRank=[](const Entry& old,std::uint16_t current) {
                const int age=generationAge(current,old.generation);
                return old.depth*8-std::min(age,127)*3;
            };
            target=replacementRank(cluster.entries[0].read(),generation)<=
                replacementRank(cluster.entries[1].read(),generation)?0:1;
        }
        cluster.entries[target].write(entry);
    }
private:
    std::vector<Cluster> clusters;
    std::atomic<std::uint32_t> current;
};
TranspositionTable& transpositionTable() {
    static TranspositionTable table;
    return table;
}
struct Shared {
    std::atomic<bool> stop{false};
    std::optional<Clock::time_point> deadline;
    const std::atomic<bool>* cancel=nullptr;
    std::unique_ptr<detail::ExchangeProbe> exchange;
    std::uint16_t generation=0;
    std::uint64_t modeKey=0;
    bool canRecheck() const {
        return !deadline || *deadline-Clock::now()>std::chrono::milliseconds(100);
    }
    bool setRecheckBudget(Options& verify) const {
        if(cancel && cancel->load(std::memory_order_relaxed)) return false;
        if(!deadline) return true;
        const auto left=std::chrono::duration_cast<std::chrono::milliseconds>(*deadline-Clock::now()).count();
        if(left<=0) return false;
        verify.milliseconds=std::max(1,int(left/2));
        return true;
    }
    Entry probe(std::uint64_t key,std::uint64_t ruleKey) const {
        return transpositionTable().probe(key,ruleKey);
    }
    void store(Entry entry) { transpositionTable().store(std::move(entry),generation); }
};

// A recheck restarts search at the same board. Use the full legal list so
// an originally banned or filtered move cannot re-enter the candidate search.
void restrictToCandidate(Options& options,const std::vector<Move>& legal,Move candidate) {
    options.banned.clear();
    for(Move move:legal) if(!(move==candidate)) options.banned.push_back(move);
}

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
    std::array<std::array<std::uint32_t,2>,maxPly> killerScores{};
    std::array<std::vector<Move>,maxPly> movesAtPly;
    std::array<std::vector<int>,maxPly> scoresAtPly;
    std::array<std::array<std::uint32_t,8100>,2> history{};
    std::array<std::array<std::uint32_t,15*90>,2> captureHistory{};
    // Hash-indexed continuation history avoids a 65-million-entry dense table.
    std::vector<std::uint32_t> continuationHistory=std::vector<std::uint32_t>(2*(1<<16));
    std::array<Move,maxPly> moveStack{};
    int id;
    std::array<int,maxPly> quietPliesAt{};
    std::array<bool,maxPly> pinChecksAt{};
    std::uint64_t rootSalt=0;
    bool forwardPruning=false;
    bool allowSingularExtension=false;
    std::uint64_t ttKey(int ply) const {
        // The same board can have different values under the 60-ply rule,
        // including clocks supplied without a complete repetition history.
        // The remaining window for extending checks changes the effective depth.
        const auto pinPhase=pinChecksAt[ply]?std::uint64_t(pinCheckExtensionPlies-ply)*0x165667b19e3779f9ULL:0;
        // Only the opponent's first reply can receive the loose-rook extension.
        const auto replyPhase=ply==1 ? 0x632be59bd9b4e019ULL : 0ULL;
        const auto repetitionPhase=repetition.hasDoubles()?repetition.signature():0;
        return rootSalt ^ replyPhase ^ pinPhase ^ repetitionPhase ^
            (std::uint64_t(quietPliesAt[ply])*0x9e3779b97f4a7c15ULL);
    }
    int historyScore(Move move) const {
        return static_cast<int>(history[pos.turn][static_cast<std::size_t>(move.from*90+move.to)]);
    }
    static std::size_t continuationIndex(Move previous,Move current) {
        std::uint32_t x=std::uint32_t(previous.from*90+previous.to)*0x9e3779b1U;
        x^=std::uint32_t(current.from*90+current.to)*0x85ebca77U;
        x^=x>>16;
        return x&((1<<16)-1);
    }
    int continuationScore(Move move,int ply) const {
        if(ply<=0 || moveStack[ply-1].from<0) return 0;
        const auto index=continuationIndex(moveStack[ply-1],move);
        return static_cast<int>(continuationHistory[pos.turn*(1<<16)+index]);
    }
    int captureHistoryScore(Move move) const {
        const int attacker=kind(pos.cells[move.from]);
        return static_cast<int>(captureHistory[pos.turn][attacker*90+move.to]);
    }
    void decayKillers(int ply) {
        auto& scores=killerScores[ply];
        scores[0]=scores[0]*7/8;
        scores[1]=scores[1]*7/8;
    }
    void recordKiller(Move move,int ply,int bonus) {
        if(pos.cells[move.to] || move.from<0) return;
        auto& scores=killerScores[ply];
        if(move==killers[ply][0]) {
            scores[0]=std::min<std::uint32_t>(30000,scores[0]+std::uint32_t(bonus));
            return;
        }
        if(move==killers[ply][1]) {
            scores[1]=std::min<std::uint32_t>(30000,scores[1]+std::uint32_t(bonus));
        } else {
            killers[ply][1]=killers[ply][0];
            scores[1]=scores[0];
            killers[ply][0]=move;
            scores[0]=std::uint32_t(bonus);
        }
        if(scores[1]>scores[0]) {
            std::swap(killers[ply][0],killers[ply][1]);
            std::swap(scores[0],scores[1]);
        }
    }
    void recordHistory(Move move,int ply,int depth,bool capture) {
        const auto bonus=std::uint32_t(std::min(12000,depth*depth*12));
        if(capture) {
            const int attacker=kind(pos.cells[move.from]);
            auto& h=captureHistory[pos.turn][attacker*90+move.to];
            h=std::min<std::uint32_t>(120000,h+bonus);
            return;
        }
        auto& h=history[pos.turn][static_cast<std::size_t>(move.from*90+move.to)];
        h=std::min<std::uint32_t>(300000,h+bonus);
        if(ply>0 && moveStack[ply-1].from>=0) {
            const auto index=continuationIndex(moveStack[ply-1],move);
            auto& ch=continuationHistory[pos.turn*(1<<16)+index];
            ch=std::min<std::uint32_t>(120000,ch+bonus);
        }
        recordKiller(move,ply,std::max(1,depth*depth*2));
    }
    int rootTempoPenalty(Move move,bool capture,const Options& options) const {
        if(!options.rootHeuristics) return 0;
        for(std::size_t i=options.reversibleHistory.size();i-->0;) {
            const auto& previous=options.reversibleHistory[i];
            if(previous.before.turn!=pos.turn) continue;
            if(!(move.from==previous.move.to) || pos.cells[move.from]!=previous.before.cells[previous.move.from]) return 0;
            const int kindMoved=kind(pos.cells[move.from]);
            // A capture can still be a positional tempo loss. Keep tactical
            // captures eligible, but do not let a small pawn capture erase the
            // cost of moving the same cannon for a second consecutive turn.
            if(capture) return kindMoved==6?35:(kindMoved==2?16:(kindMoved==1?12:0));
            return kindMoved==6?60:(kindMoved==2?28:(kindMoved==1?20:0));
        }
        return 0;
    }
    int rootExposedCannonPenalty(const Position& after,Move move,bool capture,bool givesCheck,
                                 const Options& options) const {
        if(!options.rootHeuristics || givesCheck || kind(pos.cells[move.from])!=6) return 0;
        std::vector<Move> replies;
        after.legal(replies,true);
        if(!std::any_of(replies.begin(),replies.end(),[&](Move reply){return reply.to==move.to;})) return 0;
        return capture?55:45;
    }
    bool expired() {
        if(shared.stop.load(std::memory_order_relaxed)) return true;
        if((!shared.cancel || !shared.cancel->load(std::memory_order_relaxed)) &&
           (!shared.deadline || Clock::now()<*shared.deadline)) return false;
        shared.stop.store(true,std::memory_order_relaxed);
        return true;
    }
    int seeTarget(Position& position,int target,int depth) const {
        if(depth<=0) return 0;
        std::vector<Move> captures;
        position.legalCapturesTo(captures,target);
        int best=0;
        for(Move move:captures) {
            const int victim=value[kind(position.cells[move.to])];
            const int captured=position.make(move);
            const int reply=seeTarget(position,target,depth-1);
            position.undo(move,captured);
            best=std::max(best,victim-reply);
        }
        return best;
    }
    int priority(Move m,Move pv,int ply) const {
        if(m==pv) return 2000000;
        if(pos.cells[m.to]) {
            const int attacker=kind(pos.cells[m.from]), victim=kind(pos.cells[m.to]);
            const int exchangeOrder=16*value[victim]-value[attacker];
            const int captureHistoryBonus=std::min(3000,captureHistoryScore(m)/24);
            // Try expensive captures on defended squares after quiet moves.
            // Sacrifices remain candidates and are exempt from late-move reductions.
            if(attacker!=5 && value[attacker]>value[victim] && pos.captureTargetDefended(m))
                return -500000+exchangeOrder+captureHistoryBonus;
            return 500000+exchangeOrder+captureHistoryBonus;
        }
        if(detail::createsFlyingGeneralPin(pos,m)) return 410000;
        if(m==killers[ply][0]) return 400000+static_cast<int>(killerScores[ply][0]);
        if(m==killers[ply][1]) return 390000+static_cast<int>(killerScores[ply][1]);
        return historyScore(m)+continuationScore(m,ply)/2;
    }
    int lateQuietReduction(Move m,Move hashMove,int ply,int depth,int index,bool wideWindow) const {
        if(depth<3 || index<4) return 0;
        // Keep the original one-ply reduction near the horizon and for
        // successful refutations. Quiet threats can set up mate several plies later.
        if(depth<5 || index<(wideWindow?15:7) || m==hashMove ||
           m==killers[ply][0] || m==killers[ply][1] || historyScore(m)>=4*depth*depth)
            return 1;
        if(!wideWindow && depth>=8 && index>=16) return 3;
        return 2;
    }
    std::size_t scoreMoves(const std::vector<Move>& moves,Move best,int ply) {
        decayKillers(ply);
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
    bool hasPlayableMove(bool checked) {
        if constexpr(profile) ++stats.legalMoveQueries;
        if(!repetition.hasDoubles()) {
            auto& entry=cachedPosition();
            if(entry.legal==LegalMoves::unknown) {
                entry.legal=pos.hasLegalMove(checked)?LegalMoves::available:LegalMoves::none;
            } else if constexpr(profile) {
                ++stats.legalMoveCacheHits;
            }
            return entry.legal==LegalMoves::available;
        }
        // A third occurrence can prohibit an otherwise legal reply on this path.
        if constexpr(profile) ++stats.legalMoveHistoryChecks;
        const auto mover=pos.turn?Repetition::blackResponsible:Repetition::redResponsible;
        auto permitted=[&](Move m) {
            if(pos.cells[m.to]) return true;
            if(kind(pos.cells[m.from])==7 && m.from/9!=m.to/9) return true;
            const auto& g=geometry();
            const int moving=pos.cells[m.from];
            const auto after=pos.hash^g.turnKey^g.keys[m.from][moving]^g.keys[m.to][moving];
            // Pushing the current board cannot add an earlier copy of the child.
            if(after!=pos.hash && !repetition.mayRepeat(after)) return true;
            repetition.push(pos,m);
            pos.make(m);
            const auto status=repetition.classify(pos);
            pos.undo(m,0);
            repetition.pop();
            return status!=mover;
        };
        const Move first=pos.firstLegalMove(checked);
        if(first.from<0) return false;
        if(permitted(first)) return true;
        for(Move m:pos.legal()) if(!(m==first) && permitted(m)) return true;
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
    int nonPawnMaterial(int color) const {
        const int offset=color?7:0;
        return pos.pieces[1+offset].count()+pos.pieces[2+offset].count()+pos.pieces[6+offset].count();
    }
    bool mayTryNull(int depth,int ply,int plyClock,bool checked,bool capturesOnly) const {
        if(checked || capturesOnly || depth<3 || ply<=0 || plyClock+1>=nonCaptureLimit-1) return false;
        const int own=nonPawnMaterial(pos.turn),enemy=nonPawnMaterial(1-pos.turn);
        // Null moves are unreliable in sparse endgames and zugzwang-like play.
        if(own<3 || enemy<2 || own+enemy<7) return false;
        if(depth<6 && own<5) return false;
        return true;
    }
    int visit(int depth,int alpha,int beta,int ply,int quietPly,bool checked) {
        ++nodes;
        seldepth=std::max(seldepth,ply);
        if((nodes%128==0 && expired()) || shared.stop.load(std::memory_order_relaxed)) return 0;
        const auto repeat=repetition.classify(pos);
        // The advancing side cannot complete its own long check/chase.
        // The defender may restore the position and require the aggressor to vary.
        if(repeat==(pos.turn?Repetition::redResponsible:Repetition::blackResponsible)) return infinity;
        if(pos.attackingPieces==0 || quietPliesAt[ply]==nonCaptureLimit || repeat==Repetition::draw)
            return hasPlayableMove(checked)?0:-mate+ply;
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
            return hasPlayableMove(checked)?quietEval():-mate+ply;
        bool quiet=depth<=0;
        Entry entry;
        const auto tableKey=pos.hash^shared.modeKey;
        const auto ruleKey=ttKey(ply);
        {
            if constexpr(profile) ++stats.ttProbes;
            entry=shared.probe(tableKey,ruleKey);
            if constexpr(profile) {
                if(entry.key==tableKey) {
                    ++stats.ttHits;
                    if(entry.ruleKey!=ruleKey) ++stats.ttRuleMisses;
                }
            }
            if(entry.key!=tableKey) entry=Entry{};
            if(entry.depth>=depth && (!quiet || entry.depth>0) && entry.ruleKey==ruleKey) {
                int v=entry.score;
                if(v>=mateThreshold) v-=ply;
                if(v<=-mateThreshold) v+=ply;
                // Keep a cached refutation that cannot improve alpha. Search
                // candidates that could raise it under the current line's reductions.
                if((entry.bound==upper || entry.bound==exact) && v<=alpha) {
                    if constexpr(profile) ++stats.ttCutoffs;
                    return v;
                }
            }
        }
        const bool capturesOnlyProbe=quiet && !checked && quietPliesAt[ply]<nonCaptureLimit-1;
        int futilityBase=-infinity;
        if(forwardPruning && !quiet && !capturesOnlyProbe && !checked) {
            futilityBase=quietEval();
            if(depth<=3 && beta-alpha<=1 && beta<mateThreshold && futilityBase>=beta+160+65*depth) {
                if constexpr(profile) ++stats.reverseFutilityPrunes;
                return futilityBase;
            }
            if(depth==1 && beta-alpha<=1 && alpha>-mateThreshold && futilityBase<=alpha-420) {
                if constexpr(profile) ++stats.razorTries;
                const int razor=visit(0,alpha,beta,ply,quietPly,checked);
                if(razor<=alpha) {
                    if constexpr(profile) ++stats.razorCuts;
                    return razor;
                }
            }
        }
        if(mayTryNull(depth,ply,quietPliesAt[ply],checked,capturesOnlyProbe) &&
           beta>-mateThreshold && beta<mateThreshold) {
            if constexpr(profile) ++stats.nullTries;
            const int reduction=2+std::min(3,depth/6);
            pos.turn^=1;
            pos.hash^=geometry().turnKey;
            quietPliesAt[ply+1]=quietPliesAt[ply]+1;
            pinChecksAt[ply+1]=false;
            const int nullScore=-visit(depth-1-reduction,-beta,-beta+1,ply+1,quietPly+1,false);
            pos.turn^=1;
            pos.hash^=geometry().turnKey;
            if(nullScore>=beta && nullScore<mateThreshold) {
                if constexpr(profile) ++stats.nullCutoffs;
                return beta;
            }
        }
        auto& moves=movesAtPly[ply];
        // On the last reversible ply a player must capture, win now, or draw.
        // Standing pat here would incorrectly preserve a static advantage.
        const bool capturesOnly=capturesOnlyProbe;
        if constexpr(profile) stats.nodes+=quiet;
        int best=-infinity;
        if(capturesOnly) {
            best=quietEval();
            if(best>=beta || quietPly>=6) {
                // A side with no legal move loses, even when it is not in check.
                if(!hasPlayableMove(checked)) return -mate+ply;
                if constexpr(profile) stats.standPatCuts+=best>=beta;
                return best;
            }
            alpha=std::max(alpha,best);
        }
        const int standPat=capturesOnly?best:-infinity;

        Clock::time_point start;
        if constexpr(profile) if(capturesOnly) start=Clock::now();
        pos.legal(moves,capturesOnly,checked);
        if constexpr(profile) if(capturesOnly) {
            ++stats.captureLists;
            stats.captures+=moves.size();
            stats.captureNs+=std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now()-start).count();
        }
        if(moves.empty()) {
            if(capturesOnly && hasPlayableMove(checked)) return best;
            return -mate+ply;
        }
        if constexpr(profile) if(!capturesOnly) ++stats.mainExpanded;
        bool singularExtension=false;
        if(allowSingularExtension && !quiet && !checked && depth>=9 && ply<8 &&
           entry.key==tableKey && entry.ruleKey==ruleKey && entry.depth+2>=depth && entry.bound!=upper &&
           entry.best.from>=0 && !pos.cells[entry.best.to] &&
           std::abs(entry.score)<mateThreshold) {
            const auto singularMove=std::find(moves.begin(),moves.end(),entry.best);
            int ttScore=entry.score;
            if(ttScore>=mateThreshold) ttScore-=ply;
            if(ttScore<=-mateThreshold) ttScore+=ply;
            const int singularBeta=ttScore-(80+depth*8);
            const int singularDepth=std::max(3,depth-3);
            bool alternativeReached=false,verificationComplete=true;
            if constexpr(profile) ++stats.singularTries;
            for(Move alternative:moves) {
                if(alternative==entry.best) continue;
                if(shared.stop.load(std::memory_order_relaxed) || expired()) {
                    verificationComplete=false;
                    break;
                }
                moveStack[ply]=alternative;
                const bool altPin=detail::createsFlyingGeneralPin(pos,alternative);
                pinChecksAt[ply+1]=ply+1<pinCheckExtensionPlies &&
                    (pinChecksAt[ply] || (altPin && ply<checkExtensionPlies));
                int altCapture=make(alternative);
                quietPliesAt[ply+1]=altCapture?0:quietPliesAt[ply]+1;
                const bool altCheck=pos.check(pos.turn);
                const int altScore=-visit(singularDepth,-singularBeta,-singularBeta+1,
                    ply+1,0,altCheck);
                undo(alternative,altCapture);
                if(altScore>=singularBeta) { alternativeReached=true; break; }
            }
            singularExtension=verificationComplete && !alternativeReached &&
                singularMove!=moves.end();
            if constexpr(profile) if(singularExtension) ++stats.singularExtensions;
        }
        const auto first=scoreMoves(moves,entry.best,ply);
        if constexpr(profile) stats.multiMoveLists+=moves.size()>1;
        int original=alpha;
        Move bestMove;
        int index=0;
        for(std::size_t i=0;i<moves.size();++i) {
            const Move m=orderedMove(moves,ply,first,i);
            moveStack[ply]=m;
            const bool rookThreat=ply==1 && depth>=3 && detail::newlyAttacksLooseRook(pos,m);
            const bool pin=!quiet && detail::createsFlyingGeneralPin(pos,m);
            const bool riskyCapture=capturesOnly && index>=3 &&
                value[kind(pos.cells[m.from])]>value[kind(pos.cells[m.to])] &&
                pos.captureTargetDefended(m);
            int cap=make(m);
            quietPliesAt[ply+1]=cap?0:quietPliesAt[ply]+1;
            bool givesCheck=pos.check(pos.turn);
            if(capturesOnly && !givesCheck) {
                const int victim=value[kind(cap)];
                if(index>=2 && standPat+victim+180<alpha) {
                    if constexpr(profile) ++stats.deltaPrunes;
                    undo(m,cap);
                    continue;
                }
                if(riskyCapture) {
                    Clock::time_point seeStart;
                    if constexpr(profile) { seeStart=Clock::now(); ++stats.seeCalls; }
                    const int seeScore=victim-seeTarget(pos,m.to,12);
                    if constexpr(profile)
                        stats.seeNs+=std::chrono::duration_cast<std::chrono::nanoseconds>(Clock::now()-seeStart).count();
                    if(seeScore<-250) {
                        if constexpr(profile) ++stats.seeCuts;
                        undo(m,cap);
                        continue;
                    }
                }
            }
            if(forwardPruning && !capturesOnly && !checked && !cap && !givesCheck && !pin && !rookThreat) {
                const bool nonPv=beta-original<=1;
                if(depth==1 && futilityBase>-infinity && nonPv && index>=3 &&
                   futilityBase+120+index*12<=alpha) {
                    if constexpr(profile) ++stats.futilityPrunes;
                    undo(m,cap);
                    continue;
                }
                const int lateThreshold=depth==1?10:(depth==2?24:0);
                if(lateThreshold && nonPv && index>=lateThreshold && historyScore(m)<4*depth*depth) {
                    if constexpr(profile) ++stats.lmpPrunes;
                    undo(m,cap);
                    continue;
                }
            }
            // A quiet pin can force counterchecks. Search the ensuing checks for
            // one extra move by each side, even if a king leaves the file to evade.
            pinChecksAt[ply+1]=ply+1<pinCheckExtensionPlies && (pinChecksAt[ply] || (pin && ply<checkExtensionPlies));
            const bool extendCheck=!quiet && givesCheck && (ply<checkExtensionPlies || pinChecksAt[ply]);
            const int extension=(extendCheck || rookThreat)?1:(singularExtension && m==entry.best?1:0);
            const int next=depth-1+extension;
            int score;
            if(quiet || !index) score=-visit(next,-beta,-alpha,ply+1,quietPly+quiet,givesCheck);
            else {
                if constexpr(profile) ++stats.pvsTrials;
                const int reduce=(cap || checked || givesCheck || pin || rookThreat)?0:
                    lateQuietReduction(m,entry.best,ply,depth,index,beta-original>1);
                if constexpr(profile) if(reduce) ++stats.lmrTrials;
                score=-visit(next-reduce,-alpha-1,-alpha,ply+1,0,givesCheck);
                if(reduce && score>alpha) {
                    if constexpr(profile) ++stats.lmrResearches;
                    score=-visit(next,-alpha-1,-alpha,ply+1,0,givesCheck);
                }
                if(score>alpha && score<beta) {
                    if constexpr(profile) ++stats.pvsResearches;
                    score=-visit(next,-beta,-alpha,ply+1,0,givesCheck);
                }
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
                if(!quiet) recordHistory(m,ply,depth,cap!=0);
                break;
            }
        }
        if(shared.stop.load(std::memory_order_relaxed)) return 0;
        if(index==0) return -mate+ply;
        if(!quiet) {
            int v=best;
            if(v>=mateThreshold) v+=ply;
            if(v<=-mateThreshold) v-=ply;
            shared.store({tableKey,bestMove,depth,v,best<=original?upper:best>=beta?lower:exact,ruleKey});
        }
        return best;
    }
public:
    std::uint64_t nodes=0;
    int seldepth=0;
    Context(const Position& p,Shared& s,int worker,const EvalWeights* model,const NnueModel* network):
        pos(p),weights(model),shared(s),id(worker) {
        if(network) nnue.emplace(*network,pos);
        else attacks.emplace(pos);
    }
    void prepare(const Options& options) {
        forwardPruning=options.forwardPruning;
        allowSingularExtension=options.singularExtension;
        quietPliesAt[0]=options.quietPlies;
        repetition.init(options.reversibleHistory);
    }
    Result searchRoot(Move move,int depth,int alpha,int beta,const Options& options) {
        Result result{move,0,0,nodes};
        if(shared.stop.load(std::memory_order_relaxed)) return result;
        rootSalt=options.ttIsolation ?
            (std::uint64_t(move.from+1)*0x9e3779b97f4a7c15ULL) ^
                (std::uint64_t(move.to+1)*0xc2b2ae3d27d4eb4fULL) : 0;
        pinChecksAt[1]=detail::createsFlyingGeneralPin(pos,move);
        const int tempo=rootTempoPenalty(move,pos.cells[move.to]!=0,options);
        int captured=make(move);
        quietPliesAt[1]=captured?0:quietPliesAt[0]+1;
        int cost=0;
        if(options.reversibleHistory.empty() && !options.history.empty())
            cost=48*std::min<int>(3,std::count(options.history.begin(),options.history.end(),pos.hash));
        const bool givesCheck=pos.check(pos.turn);
        const int exposed=rootExposedCannonPenalty(pos,move,captured!=0,givesCheck,options);
        const int rootPenalty=(givesCheck?0:tempo)+exposed;
        // search() compares scores after root penalties. A raw fail-high must
        // clear beta even after all possible deductions. A fail-low already
        // remains <= alpha, including the unpenalized draw and mate scores.
        const int rawBeta=std::min(infinity,beta+cost+rootPenalty);
        int score=-visit(depth-1,-rawBeta,cost?infinity:-alpha,1,0,givesCheck);
        if(score!=0 && std::abs(score)<mateThreshold) score-=cost;
        undo(move,captured);
        if(score!=0 && std::abs(score)<mateThreshold) score-=rootPenalty;
        if(shared.stop.load(std::memory_order_relaxed)) return result;
        result.score=score;
        result.depth=depth;
        result.nodes=nodes;
        result.seldepth=seldepth;
        return result;
    }
    Result run(std::vector<Move> moves,const Options& options,const std::vector<Move>& legalRoot) {
        std::rotate(moves.begin(),moves.begin()+id%moves.size(),moves.end());
        prepare(options);
        const auto endsAtChild=[&](Move m) {
            const int captured=pos.cells[m.to];
            return captured ? pos.attackingPieces==1 && attackingPiece(captured)
                            : options.quietPlies==nonCaptureLimit-1;
        };
        const bool finalPly=(options.quietPlies==nonCaptureLimit-1 || pos.attackingPieces==1) &&
            std::all_of(moves.begin(),moves.end(),endsAtChild);
        Result completed{moves.front(),0,0,0};
        std::uint64_t recheckNodes=0;
        Move pendingLeader;
        int pendingDepth=0;
        if(endsAtChild(completed.best)) {
            // Even if the first iteration is interrupted, this particular move
            // will end the game. Score its actual result with mate priority.
            int captured=make(completed.best);
            completed.score=hasPlayableMove(pos.check(pos.turn))?0:mate-1;
            undo(completed.best,captured);
        } else completed.score=evaluate();
        for(int d=1;d<=options.depth;++d) {
            int rootAlpha=-infinity,rootBeta=infinity;
            int window=32+d*12;
            if(options.aspiration && completed.depth>0 && std::abs(completed.score)<mateThreshold && d>=6) {
                rootAlpha=std::max(-infinity,completed.score-window);
                rootBeta=std::min(infinity,completed.score+window);
            }
            bool completedDepth=false;
            for(int aspirationAttempt=0;aspirationAttempt<5 && !completedDepth;++aspirationAttempt) {
                const auto first=scoreMoves(moves,completed.best,0);
                int high=-infinity;
                Move leader;
                bool failHigh=false,interrupted=false;
                for(std::size_t i=0;i<moves.size();++i) {
                    if(expired()) { interrupted=true; break; }
                    const Move m=orderedMove(moves,0,first,i);
                    const int candidateAlpha=high>-infinity?std::max(rootAlpha,high):rootAlpha;
                    auto candidate=searchRoot(m,d,candidateAlpha,rootBeta,options);
                    if(candidate.depth!=d) { interrupted=true; break; }
                    const int score=candidate.score;
                    if(score>high) { high=score; leader=m; }
                    if(score>=rootBeta) { failHigh=true; break; }
                    if(high==mate-1) break;
                }
                if(interrupted || shared.stop.load(std::memory_order_relaxed)) break;
                const bool failLow=rootAlpha>-infinity && high<=rootAlpha;
                if((failHigh || failLow) && aspirationAttempt<4) {
                    const auto leaderAt=std::find(moves.begin(),moves.end(),leader);
                    if(leaderAt!=moves.end()) std::rotate(moves.begin(),leaderAt,moves.end());
                    if(aspirationAttempt==3) {
                        rootAlpha=-infinity;
                        rootBeta=infinity;
                    } else {
                        window=std::min(512,window*2);
                        rootAlpha=std::max(-infinity,completed.score-window);
                        rootBeta=std::min(infinity,completed.score+window);
                    }
                    continue;
                }
                const bool proven=std::abs(high)>=mateThreshold;
                const bool repeated=pendingDepth==d-1 && leader==pendingLeader;
                Result iteration{leader,high,d,nodes};
                bool verified=false;
                if(options.rootVerification && completed.depth>0 && !(leader==completed.best) && !proven) {
                    if(shared.canRecheck()) {
                        if constexpr(profile) ++stats.rootRechecks;
                        Options verify=options;
                        verify.depth=d;
                        verify.threads=1;
                        verify.stats=nullptr;
                        verify.ttIsolation=true;
                        auto isolated=[&](Move candidate,Result& result) {
                            restrictToCandidate(verify,legalRoot,candidate);
                            if(!shared.setRecheckBudget(verify)) return false;
                            result=search(pos,verify);
                            recheckNodes+=result.nodes;
                            return result.depth==d && result.best==candidate;
                        };
                        Result previous, changed;
                        if(isolated(completed.best,previous) && isolated(leader,changed)) {
                            const bool keepPrevious=completed.best==previous.best &&
                                !(changed.best==completed.best) && previous.score>=changed.score;
                            iteration=keepPrevious?previous:changed;
                            verified=true;
                        }
                    }
                }
                if(detail::shouldPublishIteration(options,completed,iteration,verified || finalPly || proven || repeated)) {
                    completed=iteration;
                    pendingDepth=0;
                } else {
                    pendingLeader=iteration.best;
                    pendingDepth=d;
                }
                completedDepth=true;
                if constexpr(profile) {
                    stats.iterationNodes[d]=nodes+recheckNodes;
                    stats.seldepth=seldepth;
                }
                if(finalPly || std::abs(high)>=mateThreshold) {
                    completed.proven=true;
                    shared.stop.store(true,std::memory_order_relaxed);
                    break;
                }
            }
            if(!completedDepth || shared.stop.load(std::memory_order_relaxed)) break;
        }
        if constexpr(profile) {
            stats.rootRecheckNodes=recheckNodes;
            *options.stats=stats;
        }
        completed.nodes=nodes+recheckNodes;
        completed.seldepth=seldepth;
        return completed;
    }
};
}
Result search(const Position& root,const Options& options) {
    for(double w:options.weights) if(!std::isfinite(w) || std::abs(w)>maxEvalWeight)
        throw std::invalid_argument("invalid evaluation weight");
    const bool learned=std::any_of(options.weights.begin(),options.weights.end(),[](double w){return w!=0;});
    if(learned && options.nnue) throw std::invalid_argument("NNUE and Texel weights cannot be combined");
    if(options.depth<1 || options.depth>64 || (!options.fixedDepth && options.milliseconds<1) || options.threads<1 || options.threads>32)
        throw std::invalid_argument("invalid search limits");
    if(options.quietPlies<0 || options.quietPlies>nonCaptureLimit)
        throw std::invalid_argument("quiet plies must be 0..60");
    if(options.reversibleHistory.size()>static_cast<std::size_t>(options.quietPlies))
        throw std::invalid_argument("reversible suffix is longer than the non-capture clock");
    if(options.stats) {
        if(options.threads!=1) throw std::invalid_argument("profiling requires one thread");
        *options.stats={};
    }
    const auto legalRoot=root.legal();
    auto moves=legalRoot;
    const auto forbidden=repetitionBans(root,options.reversibleHistory);
    const auto repeatingChecks=options.rootHeuristics ?
        avoidableRepeatingChecks(root,options.reversibleHistory) : std::vector<Move>{};
    const auto repeatedTempo=options.rootHeuristics ?
        avoidableRepeatedTempoMoves(root,options.reversibleHistory) : std::vector<Move>{};
    moves.erase(std::remove_if(moves.begin(),moves.end(),[&](Move m){
        return std::find(options.banned.begin(),options.banned.end(),m)!=options.banned.end() ||
               std::find(forbidden.begin(),forbidden.end(),m)!=forbidden.end();
    }),moves.end());
    const auto repeating=std::count_if(moves.begin(),moves.end(),[&](Move m){
        return std::find(repeatingChecks.begin(),repeatingChecks.end(),m)!=repeatingChecks.end();
    });
    if(repeating && moves.size()>static_cast<std::size_t>(repeating))
        moves.erase(std::remove_if(moves.begin(),moves.end(),[&](Move m){
            return std::find(repeatingChecks.begin(),repeatingChecks.end(),m)!=repeatingChecks.end();
        }),moves.end());
    const auto tempo=std::count_if(moves.begin(),moves.end(),[&](Move m){
        return std::find(repeatedTempo.begin(),repeatedTempo.end(),m)!=repeatedTempo.end();
    });
    if(tempo && moves.size()>static_cast<std::size_t>(tempo))
        moves.erase(std::remove_if(moves.begin(),moves.end(),[&](Move m){
            return std::find(repeatedTempo.begin(),repeatedTempo.end(),m)!=repeatedTempo.end();
        }),moves.end());
    if(moves.empty()) return {{},-mate,0,0,0,0,true};
    if(root.attackingPieces==0 || options.quietPlies==nonCaptureLimit ||
       adjudicateRepetition(root,options.reversibleHistory)==Repetition::draw) return {{},0,0,0,0,0,true};
    Shared shared;
    // A persistent worker may switch modes on each request. Isolate both TT
    // bounds and move ordering, keeping the same cluster index in cold runs.
    shared.modeKey=(std::uint64_t(options.fixedDepth)<<59) | (std::uint64_t(options.rootVerification)<<60) |
        (std::uint64_t(options.forwardPruning)<<61) | (std::uint64_t(options.singularExtension)<<62) |
        (std::uint64_t(options.rootHeuristics)<<63);
    shared.generation=transpositionTable().nextGeneration();
    shared.cancel=options.cancel;
    const auto start=Clock::now();
    if(!options.fixedDepth) shared.deadline=start+std::chrono::milliseconds(options.milliseconds);
    std::uint64_t exchangeSeeds=0;
    shared.exchange=detail::ExchangeProbe::prepare(root,moves,options,shared.deadline.value_or(Clock::time_point::max()),exchangeSeeds);
    const auto exchangeMs=std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now()-start).count();
    int workers=std::min<int>(moves.size(),options.threads);
    if(workers>1 && !options.stats) {
        const auto* weights=learned?&options.weights:nullptr;
        std::vector<std::unique_ptr<Context<false>>> contexts;
        contexts.reserve(workers);
        for(int i=0;i<workers;++i) {
            contexts.push_back(std::make_unique<Context<false>>(root,shared,i,weights,options.nnue.get()));
            contexts.back()->prepare(options);
        }
        Result completed{moves.front(),0,0,0};
        std::uint64_t recheckNodes=0;
        Move pendingLeader;
        int pendingDepth=0;
        for(int depth=1;depth<=options.depth;++depth) {
            int rootAlpha=-infinity,rootBeta=infinity;
            int window=32+depth*12;
            if(options.aspiration && completed.depth>0 && std::abs(completed.score)<mateThreshold && depth>=6) {
                rootAlpha=std::max(-infinity,completed.score-window);
                rootBeta=std::min(infinity,completed.score+window);
            }
            bool accepted=false,stopIteration=false;
            for(int aspirationAttempt=0;aspirationAttempt<5 && !accepted && !stopIteration;++aspirationAttempt) {
                auto order=moves;
                if(completed.depth>0) {
                    auto best=std::find(order.begin(),order.end(),completed.best);
                    if(best!=order.end()) std::rotate(order.begin(),best,order.end());
                }
                std::atomic<std::size_t> next{0}, finished{0};
                std::atomic<int> alpha{rootAlpha};
                std::atomic<bool> failedHigh{false};
                std::vector<detail::RootCandidate> candidates(order.size());
                auto worker=[&](int id) {
                    for(;;) {
                        const auto index=next.fetch_add(1,std::memory_order_relaxed);
                        if(index>=order.size() || shared.stop.load(std::memory_order_relaxed) ||
                           failedHigh.load(std::memory_order_relaxed)) break;
                        const int candidateAlpha=alpha.load(std::memory_order_relaxed);
                        const auto result=contexts[id]->searchRoot(order[index],depth,candidateAlpha,rootBeta,options);
                        if(result.depth!=depth) break;
                        candidates[index]={result,detail::rootBound(result.score,candidateAlpha,rootBeta)};
                        if(result.score>=rootBeta) {
                            failedHigh.store(true,std::memory_order_relaxed);
                            break;
                        }
                        int observed=alpha.load(std::memory_order_relaxed);
                        while(result.score>observed &&
                              !alpha.compare_exchange_weak(observed,result.score,
                                  std::memory_order_relaxed,std::memory_order_relaxed)) {}
                        finished.fetch_add(1,std::memory_order_relaxed);
                    }
                };
                std::vector<std::thread> pool;
                pool.reserve(workers-1);
                for(int i=1;i<workers;++i) pool.emplace_back(worker,i);
                worker(0);
                for(auto& thread:pool) thread.join();
                const bool high=failedHigh.load(std::memory_order_relaxed);
                if(shared.stop.load(std::memory_order_relaxed) ||
                   (!high && finished.load(std::memory_order_relaxed)!=order.size())) {
                    stopIteration=true;
                    break;
                }
                Result best=detail::bestCompletedRoot(candidates,depth);
                if(!best.depth) { stopIteration=true; break; }
                const bool failLow=rootAlpha>-infinity && !high && best.score<=rootAlpha;
                if((high || failLow) && aspirationAttempt<4) {
                    const auto leader=std::find(moves.begin(),moves.end(),best.best);
                    if(leader!=moves.end()) std::rotate(moves.begin(),leader,moves.end());
                    const int pivot=high?best.score:completed.score;
                    if(aspirationAttempt==3) {
                        rootAlpha=-infinity;
                        rootBeta=infinity;
                    } else {
                        window=std::min(512,window*2);
                        rootAlpha=std::max(-infinity,pivot-window);
                        rootBeta=std::min(infinity,pivot+window);
                    }
                    continue;
                }
                const bool proven=std::abs(best.score)>=mateThreshold;
                const bool repeated=pendingDepth==depth-1 && best.best==pendingLeader;
                bool verified=false;
                if(options.rootVerification && completed.depth>0 && !(best.best==completed.best) && !proven) {
                    if(shared.canRecheck()) {
                        Options verify=options;
                        verify.depth=depth;
                        verify.threads=1;
                        verify.stats=nullptr;
                        verify.ttIsolation=true;
                        auto isolated=[&](Move candidate,Result& result) {
                            restrictToCandidate(verify,legalRoot,candidate);
                            if(!shared.setRecheckBudget(verify)) return false;
                            result=search(root,verify);
                            recheckNodes+=result.nodes;
                            return result.depth==depth && result.best==candidate;
                        };
                        Result previous, changed;
                        if(isolated(completed.best,previous) && isolated(best.best,changed)) {
                            const bool keepPrevious=previous.best==completed.best &&
                                !(changed.best==completed.best) && previous.score>=changed.score;
                            best=keepPrevious?previous:changed;
                            verified=true;
                        }
                    }
                }
                if(detail::shouldPublishIteration(options,completed,best,verified || proven || repeated)) {
                    completed=best;
                    pendingDepth=0;
                } else {
                    pendingLeader=best.best;
                    pendingDepth=depth;
                }
                accepted=true;
                if(proven) { completed.proven=true; stopIteration=true; }
            }
            if(!accepted || stopIteration) break;
        }
        completed.workers=workers;
        completed.nodes=recheckNodes;
        completed.seldepth=0;
        for(const auto& context:contexts) {
            completed.nodes+=context->nodes;
            completed.seldepth=std::max(completed.seldepth,context->seldepth);
        }
        return completed;
    }
    std::vector<std::thread> pool;
    std::vector<Result> results(workers);
    auto run=[&](int i){
        const auto* weights=learned?&options.weights:nullptr;
        if(options.stats) results[i]=Context<true>(root,shared,i,weights,options.nnue.get()).run(moves,options,legalRoot);
        else results[i]=Context<false>(root,shared,i,weights,options.nnue.get()).run(moves,options,legalRoot);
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
    for(const auto& r:results) {
        result.nodes+=r.nodes;
        result.seldepth=std::max(result.seldepth,r.seldepth);
    }
    return result;
}
}

