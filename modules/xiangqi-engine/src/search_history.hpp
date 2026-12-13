#pragma once
#include "xiangqi.hpp"

namespace xiangqi::detail {
// Keep the common make/undo path small. Only an actual third occurrence
// needs the previous boards for deciding long-check and long-chase responsibility.
class SearchHistory {
    struct Frame {
        std::uint64_t hash, seen, doubled, signature;
        Move move;
        std::size_t start;
    };
    std::vector<Frame> frames;
    std::size_t start() const { return frames.empty()?0:frames.back().start; }
    static std::uint64_t bit(std::uint64_t hash) { return std::uint64_t{1}<<(hash&63); }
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
    void push(const Position& before,Move move) {
        Frame f{before.hash,0,0,0,move,start()};
        // Without a capture, each side's total pawn advancement is monotone.
        // A forward pawn step thus disconnects *all* earlier layouts from any
        // future repetition. The independent non-capture clock still advances.
        const bool advancesPawn=kind(before.cells[move.from])==7 && move.from/9!=move.to/9;
        if(before.cells[move.to] || advancesPawn) {
            f.start=frames.size()+1;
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
    void pushNull() { frames.push_back({0,0,0,0,{},frames.size()+1}); }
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
