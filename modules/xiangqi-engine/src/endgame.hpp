#pragma once
#include "xiangqi.hpp"
#include <memory>
#include <optional>

namespace xiangqi {
struct GraphResult { Move move; int score,distance; size_t positions; bool cached; };
class EndgameSolver {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    explicit EndgameSolver(bool mobile=false);
    ~EndgameSolver();
    std::optional<GraphResult> solve(Position position, std::vector<StepRecord>& history,
        const std::vector<Move>& bans, int milliseconds, const std::atomic<bool>* cancel=nullptr);
};
Move parseMove(const std::string& code);
std::vector<StepRecord> reversibleHistory(Position origin,const Position& end,const std::string& sequence);
}
