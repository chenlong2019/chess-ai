#pragma once
#include "xiangqi.hpp"
#include "endgame_key.hpp"
#include <memory>
#include <optional>

namespace xiangqi {
inline constexpr int graphWinScore=1000;
struct GraphResult { Move move; int score,distance; size_t positions; bool cached; };
class EndgameSolver {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    explicit EndgameSolver(bool mobile=false);
    ~EndgameSolver();
    std::optional<GraphResult> solve(Position position, const std::vector<StepRecord>& history,
        const std::vector<Move>& bans, int milliseconds, const std::atomic<bool>* cancel=nullptr);
    // Only for a child reached by a capture: no earlier repetitions, bans or quiet plies.
    // Read-only after solve() finishes; unresolved rule-dependent positions return no score.
    std::optional<int> freshCaptureScore(endgame_key::Key key) const;
};
Move parseMove(const std::string& code);
std::vector<StepRecord> reversibleHistory(Position origin,const Position& end,const std::string& sequence);
}
