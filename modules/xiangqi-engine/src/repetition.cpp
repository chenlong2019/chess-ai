#include "xiangqi.hpp"
#include <algorithm>
#include <bitset>
#include <numeric>
#include <stdexcept>

namespace xiangqi {
namespace {
using Ids=std::array<int,90>;
using Attacks=std::array<std::bitset<90>,90>;

template<class Visit>
bool visitThreats(Position p,int color,Visit visit) {
    if(p.turn!=color) { p.turn=color; p.hash^=geometry().turnKey; }
    for(Move m:p.legal(true)) {
        int attacker=kind(p.cells[m.from]),victim=kind(p.cells[m.to]);
        if(attacker==5 || attacker==7 || (victim==7 && (color?m.to/9>=5:m.to/9<=4))) continue;
        if(attacker==victim) {
            Position opponent=p;
            opponent.turn^=1; opponent.hash^=geometry().turnKey;
            auto counter=opponent.legal(true);
            if(std::find(counter.begin(),counter.end(),Move{m.to,m.from})!=counter.end()) continue;
        }
        bool chase=(attacker==2 || attacker==6) && victim==1;
        if(!chase) {
            int cap=p.make(m);
            auto replies=p.legal(true);
            chase=std::none_of(replies.begin(),replies.end(),[&](Move reply){return reply.to==m.to;});
            p.undo(m,cap);
        }
        if(chase && visit(m)) return true;
    }
    return false;
}
Attacks threats(const Position& p,int color,const Ids& ids) {
    Attacks result{};
    visitThreats(p,color,[&](Move m){result[ids[m.to]].set(ids[m.from]);return false;});
    return result;
}

int pressure(const std::vector<StepRecord>& line,std::size_t start,const StepRecord* final,int color) {
    Ids ids; std::iota(ids.begin(),ids.end(),0);
    bool checksOnly=true;
    std::bitset<90> victims; victims.set();
    for(std::size_t i=start;i<line.size()+(final!=nullptr);++i) {
        const auto& step=i==line.size()?*final:line[i];
        Position after=step.before;
        auto next=ids;
        next[step.move.to]=ids[step.move.from];
        after.make(step.move);
        if(step.before.turn==color && !after.check(after.turn)) {
            checksOnly=false;
            auto old=threats(step.before,color,ids),now=threats(after,color,next);
            for(int id=0;id<90;++id) if((now[id]&~old[id]).none()) victims.reset(id);
            if(victims.none()) return 0;
        }
        ids=next;
    }
    return checksOnly?2:1;
}

Repetition responsibility(const std::vector<StepRecord>& line,std::size_t start,const StepRecord* final) {
    const int red=pressure(line,start,final,0),black=pressure(line,start,final,1);
    if(red==black) return Repetition::draw;
    return red>black?Repetition::redResponsible:Repetition::blackResponsible;
}
}
bool hasChaseTarget(const Position& p,int attacker) {
    return visitThreats(p,attacker,[](Move){return true;});
}
bool stoppedPressure(const std::vector<StepRecord>& line,std::size_t start,int color) {
    return start<line.size() && !pressure(line,start,nullptr,color);
}
bool bothStoppedPressure(const std::vector<StepRecord>& line,std::size_t start) {
    return stoppedPressure(line,start,0) && stoppedPressure(line,start,1);
}
Repetition adjudicateRepetition(const Position& p,const std::vector<StepRecord>& line) {
    unsigned prior=0;
    for(std::size_t i=line.size();i-- >0;) {
        const auto& step=line[i];
        if(step.before.cells[step.move.to]) break;
        if(step.before.turn==p.turn && step.before.hash==p.hash && step.before.cells==p.cells && ++prior==2)
            return responsibility(line,i,nullptr);
    }
    return Repetition::none;
}
std::vector<Move> repetitionBans(const Position& p,const std::vector<StepRecord>& line) {
    std::vector<Move> result;
    if(line.size()<7) return result;
    for(std::size_t i=line.size();i-- >0;) {
        const auto& step=line[i];
        if(step.before.cells[step.move.to]) break;
        const auto& goal=step.before;
        // A reversible move cannot change enemy occupancy. Only one pair of
        // own squares can restore a diagram. Avoid generating every legal
        // move for each previously repeated board in a long checking line.
        if(goal.turn==p.turn || !(goal.own[1-p.turn]==p.own[1-p.turn])) continue;
        auto source=p.own[p.turn]&~goal.own[p.turn];
        auto dest=goal.own[p.turn]&~p.own[p.turn];
        const Move m{source.pop(),dest.pop()};
        if(m.from<0 || m.to<0 || source.any() || dest.any() || p.cells[m.from]!=goal.cells[m.to]) continue;
        // Use the latest two occurrences of this exact board. The hash
        // rejects different positions, but cannot by itself establish a pair.
        int later=0;
        for(std::size_t j=i+2;j<line.size();j+=2) {
            const auto& q=line[j].before;
            if(q.hash==goal.hash && q.turn==goal.turn && q.cells==goal.cells && ++later>1) break;
        }
        if(later!=1 || !p.isLegal(m)) continue;
        Position after=p;
        after.make(m);
        if(after.cells!=goal.cells) continue;
        const StepRecord final{p,m};
        if(responsibility(line,i,&final)==(p.turn?Repetition::blackResponsible:Repetition::redResponsible))
            result.push_back(m);
    }
    return result;
}
std::vector<Move> avoidableRepeatingChecks(const Position& p,const std::vector<StepRecord>& line) {
    std::vector<Move> result;
    for(Move move:p.legal()) {
        if(p.cells[move.to]) continue;
        Position after=p;
        after.make(move);
        if(!after.check(after.turn) || !after.hasLegalMove()) continue;
        bool repeatedMove=false,repeatedBoard=false;
        for(std::size_t i=line.size();i-->0;) {
            const auto& step=line[i];
            if(step.before.cells[step.move.to]) break;
            repeatedMove |= step.before.turn==p.turn && step.move==move;
            repeatedBoard |= step.before.hash==after.hash && step.before.cells==after.cells;
            if(repeatedMove && repeatedBoard) break;
        }
        if(repeatedMove && repeatedBoard) result.push_back(move);
    }
    return result;
}
CheckingCycle checkingCycle(const Position& root,const std::vector<StepRecord>& line) {
    const auto n=line.size();
    if(n<2 || n>=nonCaptureLimit-2 || root.check(root.turn)) return {};
    Position trial=root;
    if(line.back().before.check(1-root.turn)) {
        // The last check and its evasion must both be reversible, and
        // returning the attacking piece must itself give check.
        const auto& first=line[n-2];
        const Move check{first.move.to,first.move.from},reply{line.back().move.to,line.back().move.from};
        if(first.before.check(root.turn) || root.cells[check.to] || !root.isLegal(check)) return {};
        trial.make(check);
        if(!trial.check(trial.turn) || trial.cells[reply.to] || !trial.isLegal(reply)) return {};
        trial.make(reply);
        return trial.cells==first.before.cells?CheckingCycle{check,false}:CheckingCycle{};
    }
    // A full checking cycle, then one non-checking move on each side.
    // Those two moves can open a line, block an escape or move a pawn.
    if(n<6 || n>=nonCaptureLimit-4) return {};
    const auto& first=line[n-6];
    const auto& pause=line[n-2].before;
    if(first.before.hash!=pause.hash || first.before.cells!=pause.cells) return {};
    for(std::size_t i=n-6;i<n-2;++i) {
        const auto& step=line[i];
        const bool evading=step.before.turn!=root.turn;
        const Move m=step.move;
        if(step.before.check(step.before.turn)!=evading || trial.cells[m.to] ||
           trial.cells[m.from]!=step.before.cells[m.from] || !trial.isLegal(m)) return {};
        trial.make(m);
        if(trial.check(trial.turn)==evading) return {};
    }
    return trial.cells==root.cells?CheckingCycle{first.move,true}:CheckingCycle{};
}
std::vector<Move> avoidableRepeatedTempoMoves(const Position& p,const std::vector<StepRecord>& line) {
    const StepRecord* previous=nullptr;
    for(std::size_t i=line.size();i-->0;) if(line[i].before.turn==p.turn) {
        previous=&line[i];
        break;
    }
    if(!previous || kind(previous->before.cells[previous->move.from])!=6) return {};
    const int previousPiece=previous->before.cells[previous->move.from];
    if(p.cells[previous->move.to]!=previousPiece) return {};
    Position afterPrevious=previous->before;
    afterPrevious.make(previous->move);
    if(afterPrevious.check(afterPrevious.turn) || p.check(p.turn)) return {};
    Position opponent=p;
    opponent.turn^=1;
    opponent.hash^=geometry().turnKey;
    const auto threats=opponent.legal(true);
    if(std::any_of(threats.begin(),threats.end(),[&](Move move){return move.to==previous->move.to;})) return {};
    std::vector<Move> result;
    for(Move move:p.legal()) {
        if(move.from!=previous->move.to) continue;
        const int captured=kind(p.cells[move.to]);
        // Preserve genuine tactical captures of a rook, horse or cannon.
        // Otherwise a second consecutive cannon turn for a pawn, advisor or
        // elephant is almost always a tempo loss once the cannon is safe.
        if(captured && captured!=1 && captured!=2 && captured!=6) {
            Position after=p;
            after.make(move);
            if(!after.check(after.turn)) result.push_back(move);
            continue;
        }
        if(p.cells[move.to]) continue;
        Position after=p;
        after.make(move);
        if(!after.check(after.turn)) result.push_back(move);
    }
    return result;
}
bool bookMoveAllowed(Position p,Move move,const std::vector<StepRecord>& history) {
    if(!p.attackingPieces || history.size()>=nonCaptureLimit-1 ||
       adjudicateRepetition(p,history)!=Repetition::none) return false;
    const auto legal=p.legal();
    if(std::find(legal.begin(),legal.end(),move)==legal.end() || !repetitionBans(p,history).empty()) return false;
    const auto seen=[&](const Position& position) {
        return std::any_of(history.begin(),history.end(),[&](const StepRecord& step) {
            return step.before.turn==position.turn && step.before.cells==position.cells;
        });
    };
    if(seen(p) || move==checkingCycle(p,history).check) return false;
    p.make(move);
    return p.attackingPieces && !seen(p);
}
Options replay(Position& position,const std::vector<Move>& moves,Options options) {
    if(options.quietPlies<0 || options.quietPlies>nonCaptureLimit)
        throw std::invalid_argument("quiet plies must be 0..60");
    Position p=position;
    auto& line=options.reversibleHistory;
    for(Move m:moves) {
        if(p.attackingPieces==0)
            throw std::invalid_argument("history continues with no attacking material");
        if(options.quietPlies==nonCaptureLimit)
            throw std::invalid_argument("history continues after the non-capture limit");
        if(adjudicateRepetition(p,line)==Repetition::draw)
            throw std::invalid_argument("history continues after a repetition draw");
        auto legal=p.legal(),forbidden=repetitionBans(p,line);
        if(std::find(legal.begin(),legal.end(),m)==legal.end() ||
            std::find(forbidden.begin(),forbidden.end(),m)!=forbidden.end())
            throw std::invalid_argument("illegal history move "+m.code());
        options.history.push_back(p.hash);
        if(p.cells[m.to]) line.clear();
        else line.push_back({p,m});
        const int captured=p.make(m);
        options.quietPlies=captured?0:options.quietPlies+1;
    }
    auto forced=repetitionBans(p,line);
    options.banned.insert(options.banned.end(),forced.begin(),forced.end());
    position=p;
    return options;
}
}

