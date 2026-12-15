#pragma once
#include "xiangqi.hpp"

namespace xiangqi::detail {
// Keep the common make/undo path small. Only an actual third occurrence
// needs the previous boards for deciding long-check and long-chase responsibility.
class SearchHistory {
    struct Frame {
        std::uint64_t hash, seen, doubled, signature;
        Move move;
        unsigned start;
        bool checked;
    };
    std::vector<Frame> frames;
    unsigned start() const { return frames.empty()?0:frames.back().start; }
    static std::uint64_t bit(std::uint64_t hash) { return std::uint64_t{1}<<(hash&63); }
    bool reversedCheck() const {
        const auto n=frames.size();
        if(n-start()<3 || frames[n-1].checked || !frames[n-2].checked || frames[n-3].checked) return false;
        const Move first=frames[n-3].move,last=frames[n-1].move;
        return first.from==last.to && first.to==last.from;
    }
public:
    void init(const std::vector<StepRecord>& line) {
        frames.clear();
        frames.reserve(line.size()+96);
        for(const auto& step:line) push(step.before,step.move);
    }
    std::uint64_t signature() const { return frames.empty()?0:frames.back().signature; }
    bool mayRepeat(std::uint64_t hash) const {
        return !frames.empty() && (frames.back().doubled&bit(hash));
    }
    bool hasDoubles() const { return !frames.empty() && frames.back().doubled; }
    // Called just after making a non-capturing check. One quiet evasion
    // can restore the old diagram iff both sides can reverse their moves.
    bool returnCheck(const Position& after) const {
        if(!reversedCheck()) return false;
        const Move reply=frames[frames.size()-2].move;
        return !after.cells[reply.from] && after.isLegal({reply.to,reply.from});
    }
    // Only a completed cycle counts. The defender may instead take a piece,
    // countercheck or choose a different escape.
    bool closedCheckLoop(std::uint64_t hash) const {
        const auto n=frames.size();
        if(n-start()<4 || frames[n-4].hash!=hash || frames[n-4].checked ||
           !frames[n-3].checked || frames[n-2].checked || !frames[n-1].checked) return false;
        const auto check=frames[n-4].move,escape=frames[n-3].move;
        return frames[n-2].move==Move{check.to,check.from} && frames[n-1].move==Move{escape.to,escape.from};
    }
    Move loopStart(std::uint64_t hash) const {
        return closedCheckLoop(hash)?frames[frames.size()-4].move:Move{};
    }
    std::uint64_t ruleKey(bool checked,bool extendChecks,bool restored=false) const {
        // The restored board itself has not been pushed yet. At this point
        // hasDoubles() can still be false even on the second occurrence.
        if(restored || hasDoubles() || (checked && reversedCheck())) return signature();
        if(!extendChecks || frames.size()==start()) return 0;
        // A check and its evasion can affect the next check extension.
        if(checked && !frames.back().checked) return frames.back().hash;
        const auto n=frames.size();
        return n-start()>=2 && frames[n-1].checked && !frames[n-2].checked ? frames[n-2].hash:0;
    }
    void push(const Position& before,Move move) { push(before,move,before.check(before.turn)); }
    void push(const Position& before,Move move,bool checked) {
        Frame f{before.hash,0,0,0,move,start(),checked};
        // Without a capture, each side's total pawn advancement is monotone.
        // A forward pawn step thus disconnects *all* earlier layouts from any
        // future repetition. The independent non-capture clock still advances.
        const bool advancesPawn=kind(before.cells[move.from])==7 && move.from/9!=move.to/9;
        if(before.cells[move.to] || advancesPawn) {
            f.start=static_cast<unsigned>(frames.size()+1);
        } else {
            const auto mask=bit(before.hash);
            if(!frames.empty()) {
                f.seen=frames.back().seen;
                f.doubled=frames.back().doubled;
            }
            if((f.seen&mask) && !(f.doubled&mask)) {
                for(std::size_t i=frames.size();i>f.start;)
                    if(frames[--i].hash==before.hash) { f.doubled|=mask;break; }
            }
            f.seen|=mask;
            f.signature=(signature()^before.hash)*0x9e3779b185ebca87ULL;
        }
        frames.push_back(f);
    }
    // No legal game can contain a pass. Start a new reversible segment for
    // the speculative side, and restore the parent's segment with pop().
    void pushNull() { frames.push_back({0,0,0,0,{},static_cast<unsigned>(frames.size()+1),false}); }
    void pop() { frames.pop_back(); }
    Repetition classify(const Position& p) const {
        if(!mayRepeat(p.hash)) return Repetition::none;
        int count=0;
        for(std::size_t i=frames.size();i>start();) {
            const auto& frame=frames[--i];
            if(frame.hash!=p.hash || ++count<2) continue;
            std::vector<StepRecord> line(frames.size()-i);
            Position old=p;
            for(std::size_t end=frames.size();end>i;) {
                const Move m=frames[--end].move;
                old.undo(m,0);
                line[end-i]={old,m};
            }
            return adjudicateRepetition(p,line);
        }
        return Repetition::none;
    }
};
}
