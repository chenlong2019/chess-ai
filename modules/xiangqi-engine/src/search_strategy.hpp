#pragma once
#include "search_tactics.hpp"

namespace xiangqi::detail {

inline bool containsMove(const std::vector<Move>& moves,Move m) {
    return std::find(moves.begin(),moves.end(),m)!=moves.end();
}

// Establish an actual two-ply link. A matching board alone can also be a
// transposition or a repeated position with different rule history.
inline bool linkedTurn(const GamePlan::Turn& last,const Position& root,const Options& o,
                       std::uint64_t mode,Move& reply) {
    if(last.mode!=mode || last.root.turn!=root.turn || !last.root.isLegal(last.played)) return false;
    Position next=last.root;
    const bool capture=next.make(last.played)!=0;
    const auto& line=o.reversibleHistory;
    const auto n=line.size();
    if(!o.history.empty()) {
        const auto h=o.history.size();
        if(h<2 || o.history[h-2]!=last.root.hash || o.history.back()!=next.hash) return false;
    } else if(n<2) return false; // Captures erase the suffix. Require both pre-move hashes.
    const int them=next.turn;
    auto from=next.own[them]&~root.own[them],to=root.own[them]&~next.own[them];
    if(from.count()!=1 || to.count()!=1) return false;
    reply={from.pop(),to.pop()};
    if(!next.isLegal(reply)) return false;
    const auto middle=next.hash;
    const bool recapture=next.make(reply)!=0;
    if(next.cells!=root.cells || n!=std::size_t(o.quietPlies)) return false;
    if(recapture) return n==0;
    if(!n || line.back().before.hash!=middle || !(line.back().move==reply)) return false;
    if(capture) return n==1;
    if(n!=last.reversible.size()+2 || line[n-2].before.hash!=last.root.hash ||
       !(line[n-2].move==last.played)) return false;
    for(std::size_t i=0;i<n-2;++i) if(line[i].before.hash!=last.reversible[i]) return false;
    return true;
}

inline int advanceRank(int square,int us) { return us?square/9:9-square/9; }
inline Bitboard strategicReach(const Position& p,int s) {
    return kind(p.cells[s])==1?attack::lineReach(s,p.ranks[s/9],p.files[s%9]).direct:
                               attack::stepAttacks(p,s);
}

// A non-capture has to improve the position of the moving piece and survive
// an immediate legal capture. These are ordering signals, never score terms.
inline int opportunity(const Position& root,Move m,const Position& after) {
    const int us=root.turn,k=kind(root.cells[m.from]);
    const int rank=advanceRank(m.to,us),old=advanceRank(m.from,us);
    if(rank<5 || (k!=1 && k!=2 && k!=7)) return 0;
    const auto targets=strategicReach(after,m.to)&~strategicReach(root,m.from);
    const auto* enemy=root.pieces.data()+7*(1-us);
    const int attacks=(targets&(enemy[1]|enemy[2]|enemy[6])).count();
    const auto guards=attack::stepAttacks(after,after.king[1-us]);
    const bool control=(targets & guards).any();
    if(k==1 && rank>old && (attacks || control)) return 4+2*attacks+int(control);
    if(k==2 && (attacks || control) && rank>=old-1) return 3+2*attacks+int(control);
    if(k==7 && rank>old && rank<9 && (rank==5 || attacks || control || std::abs(m.to%9-4)<=1))
        return 2+2*attacks+int(control);
    return 0;
}
inline int safeOpportunity(const Position& p,Move m) {
    if(p.cells[m.to] || !p.isLegal(m)) return 0;
    Position after=p;
    after.make(m);
    return after.hasLegalCaptureTo(m.to,after.check(after.turn))?0:opportunity(p,m,after);
}

inline int attackingMaterial(const Position& p,int color) {
    const auto* pieces=p.pieces.data()+7*color;
    int material=0;
    for(int k:{1,2,6,7}) material+=pieces[k].count()*value[k];
    return material;
}

// Count distinct safe destinations of enemy mobile attackers. Check evasions
// and captures can change the count for unrelated reasons and are excluded.
inline int safeSpace(Position p) {
    Bitboard space;
    for(Move m:p.legal()) {
        if(p.cells[m.to] || !attackingPiece(p.cells[m.from]) || space.has(m.to)) continue;
        p.make(m);
        if(!p.hasLegalCaptureTo(m.to,p.check(p.turn))) space.set(m.to);
        p.undo(m,0);
    }
    return space.count();
}

// Only the root coordinator changes this object, at iteration barriers.
// All workers use the same snapshot. Isolated comparisons see no order hints.
struct RootStrategy {
    struct Candidate { Move move; int threat=0, conversion=0; };
    std::vector<Candidate> candidates;
    StrategyReport report;
    const Position& root;
    const Options& options;
    const std::uint64_t mode;
    Move focus;
    bool ready=false; // Use single-worker priorities only after the shallow passes.
    std::vector<Move> published;

    RootStrategy(const Position& p,const Options& o,std::uint64_t key,const std::vector<Move>& moves):
        root(p),options(o),mode(key) {
        auto& r=report;
        const Position* previous=nullptr;
        Move played,reply;
        if(o.plan) {
            const auto& last=o.plan->sides[p.turn];
            if(linkedTurn(last,p,o,key,reply)) {
                r.linked=true;
                previous=&last.root;
                played=last.played;
                if(o.carryPv && reply==last.reply && containsMove(moves,last.continuation))
                    r.previousPv=last.continuation;
            }
        }
        if(!previous && o.reversibleHistory.size()>=2) {
            const auto& before=o.reversibleHistory[o.reversibleHistory.size()-2];
            previous=&before.before;
            played=before.move;
        }
        const int us=p.turn,ours=attackingMaterial(p,us);
        const bool checked=p.check(us);
        r.ahead=o.conversion && !checked && ours-attackingMaterial(p,1-us)>=150 &&
            (us?-1:1)*p.searchScore()>=150;
        int space=0;
        if(r.ahead) {
            Position other=p;
            other.turn^=1;
            other.hash^=geometry().turnKey;
            space=safeSpace(other);
        }
        if(!checked) for(Move m:moves) {
            const int k=kind(p.cells[m.from]);
            if(!attackingPiece(p.cells[m.from])) continue;
            if(!r.ahead && (!o.opportunities || k==6 || p.cells[m.to] || advanceRank(m.to,us)<5)) continue;
            Position after=p;
            const int victim=after.make(m);
            const bool check=after.check(after.turn);
            const bool safe=!after.hasLegalCaptureTo(m.to,check);
            Candidate c{m};
            if(o.opportunities && !victim && safe) {
                c.threat=opportunity(p,m,after);
                if(c.threat) r.opportunities.push_back(m);
            }
            if(r.ahead) {
                // Keep an attacking force after the exchange, including a
                // surviving rook/horse/cannon or an already advanced pawn.
                const auto* pieces=after.pieces.data()+7*us;
                auto remaining=pieces[1]|pieces[2]|pieces[6];
                remaining.reset(m.to);
                bool canConvert=remaining.any();
                pieces[7].forEach([&](int s){canConvert|=advanceRank(s,us)>=5 && advanceRank(s,us)<9;});
                if(k!=7 && canConvert && ((victim && kind(victim)==k && !safe) ||
                    (!victim && newlyAttacksLooseRook(p,m,true)))) {
                    c.conversion=7;
                    r.exchanges.push_back(m);
                }
                if(!victim && safe && !check) {
                    if(k==7 && advanceRank(m.to,us)>advanceRank(m.from,us) && advanceRank(m.to,us)<9) {
                        c.conversion=4;
                        r.advances.push_back(m);
                    }
                    if(space>=4) {
                        const int loss=space-safeSpace(after);
                        if(loss>=3 && loss*4>=space) {
                            c.conversion=std::max(c.conversion,5+std::min(3,loss/3));
                            r.restrictions.push_back(m);
                        }
                    }
                }
            }
            if(c.threat || c.conversion) candidates.push_back(c);
        }
        if(o.opportunities && previous && previous->turn==us && !previous->check(us)) {
            for(Move m:previous->legal()) {
                const int k=kind(previous->cells[m.from]);
                if((k!=1 && k!=2 && k!=7) || advanceRank(m.to,us)<5 || !safeOpportunity(*previous,m)) continue;
                if(m==played) r.taken=m;
                else if(containsMove(r.opportunities,m)) r.retained.push_back(m);
                else r.lost.push_back(m);
            }
        }
    }

    // Project only the published line. A threat that goes away after the
    // predicted reply is worth testing early in the next iteration.
    void update(const Result& result) {
        focus={};
        report.atRisk.clear();
        ready=result.depth>=pairedRootDepth && options.threads==1;
        if(result.depth<pairedRootDepth && !options.diagnostics) return;
        if(result.depth<4 || candidates.empty()) return;
        Position forecast=root;
        const bool known=published.size()>=2;
        if(known) { forecast.make(published[0]); forecast.make(published[1]); }
        int best=0;
        for(const auto& c:candidates) {
            if(c.move==result.best) continue;
            const bool retained=c.threat && containsMove(report.retained,c.move);
            const bool closing=c.threat && known && c.move.from!=result.best.from &&
                (forecast.cells[c.move.from]!=root.cells[c.move.from] || !safeOpportunity(forecast,c.move));
            if(closing) report.atRisk.push_back(c.move);
            const int pressure=(closing || retained)?c.threat+2*closing+int(retained):0;
            const int simplify=result.score>=150?c.conversion:0;
            const int priority=std::max(pressure,simplify);
            if(priority>best) { best=priority; focus=c.move; }
        }
    }
    void recordPriority(Move leader) {
        report.focus=focus;
        report.pvPriority=report.previousPv.from>=0 && !(report.previousPv==leader);
    }
    // The current leader always remains first. Change the order only after
    // the deterministic paired passes, before distributing deep subtrees.
    void prioritize(std::vector<Move>& order) {
        recordPriority(order.front());
        const auto promote=[&](Move m) {
            if(m.from<0) return;
            auto it=std::find(order.begin()+1,order.end(),m);
            if(it!=order.end()) std::rotate(order.begin()+1,it,it+1);
        };
        promote(focus);
        promote(report.previousPv);
    }
    void save(const Result& result) const {
        if(!options.plan || !result.depth || !options.banned.empty() ||
           (options.cancel && options.cancel->load(std::memory_order_relaxed))) return;
        auto& last=options.plan->sides[root.turn];
        last={};
        if(options.reversibleHistory.size()!=std::size_t(options.quietPlies)) return;
        last.root=root;
        last.mode=mode;
        last.played=result.best;
        for(const auto& step:options.reversibleHistory) last.reversible.push_back(step.before.hash);
        if(published.size()>=3 && published.front()==result.best) {
            last.reply=published[1];
            last.continuation=published[2];
        }
    }
};
}
