#include "xiangqi.hpp"
#include <algorithm>
#include <bitset>
#include <numeric>
#include <set>
#include <stdexcept>

namespace xiangqi {
namespace {
using Ids=std::array<int,90>;
using Attacks=std::array<std::bitset<90>,90>;

Attacks threats(Position p,int color,const Ids& ids) {
    Attacks result{};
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
        if(chase) result[ids[m.to]].set(ids[m.from]);
    }
    return result;
}

int pressure(const std::vector<StepRecord>& line,std::size_t start,StepRecord final,int color) {
    Ids ids; std::iota(ids.begin(),ids.end(),0);
    bool checksOnly=true;
    std::bitset<90> victims; victims.set();
    for(std::size_t i=start;i<=line.size();++i) {
        const auto& step=i==line.size()?final:line[i];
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

}
std::vector<Move> repetitionBans(Position p,const std::vector<StepRecord>& line) {
    std::vector<Move> result;
    std::set<std::uint64_t> seen,examined;
    for(std::size_t i=line.size();i-- >0;) {
        const auto& step=line[i];
        if(step.before.cells[step.move.to]) break;
        if(step.before.turn==p.turn || seen.insert(step.before.hash).second ||
            !examined.insert(step.before.hash).second) continue;
        for(Move m:p.legal()) {
            if(p.cells[m.to]) continue;
            Position after=p;
            after.make(m);
            if(after.hash!=step.before.hash || after.cells!=step.before.cells) continue;
            int own=pressure(line,i,{p,m},p.turn);
            if(own && own>pressure(line,i,{p,m},1-p.turn)) result.push_back(m);
        }
    }
    return result;
}
Options replay(Position& position,const std::vector<Move>& moves,Options options) {
    Position p=position;
    std::vector<StepRecord> line;
    for(Move m:moves) {
        auto legal=p.legal(),forbidden=repetitionBans(p,line);
        if(std::find(legal.begin(),legal.end(),m)==legal.end() ||
            std::find(forbidden.begin(),forbidden.end(),m)!=forbidden.end())
            throw std::invalid_argument("illegal history move "+m.code());
        options.history.push_back(p.hash);
        line.push_back({p,m});
        p.make(m);
    }
    auto forced=repetitionBans(p,line);
    options.banned.insert(options.banned.end(),forced.begin(),forced.end());
    position=p;
    return options;
}
}

