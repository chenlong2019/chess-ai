#include "Search.hpp"
#include <algorithm>
#include <chrono>
#include <limits>
#include <utility>

namespace jieqi {
namespace {
bool better(double a, double b) { return a > b + 1e-7; }
}  // namespace

Analysis search(const Input& input, const Cancelled& cancelled) {
  using Clock = std::chrono::steady_clock;
  const auto start = Clock::now();
  const auto elapsed = [&] { return std::chrono::duration<double, std::milli>(Clock::now() - start).count(); };
  const double budget = input.timeMs - std::min(8.0, input.timeMs / 20.0);
  const auto expired = [&] { return (cancelled && cancelled()) || elapsed() >= budget; };
  const Bag own(input.own), enemy(input.enemy), visible(input.enemyPublic);
  const auto& pos = input.position;
  const bool open = std::none_of(pos.board.begin(), pos.board.end(), [](Piece p) { return p.hidden; });
  const auto featuresOf = [&](const Position& board, int ply) {
    return open ? Features{double(evaluateOpen(board, pos.red, ply))} : evaluate(board, pos.red, ply);
  };
  const auto utility = [&](double score) { return open ? score : revealValue(score); };
  const auto choices = orderedMoves(pos, enemy.mean());
  Analysis result;
  auto finish = [&]() -> Analysis {
    result.elapsedMs = elapsed();
    return std::move(result);
  };
  if (choices.empty()) { result.complete = true; return finish(); }
  result.best = choices.front();
  if (expired()) return finish();
  // Keep the existing prefix alive for every candidate and recursion frame.
  const auto path = buildPath(input.history);
  std::vector<Candidate> roots;
  roots.reserve(choices.size());
  std::vector<Line> lines;
  auto publish = [&](int depth, bool complete) {
    // Publish only a complete round. Interrupting the next round cannot bias one candidate.
    result.candidates = roots;
    result.depth = depth;
    result.complete = complete;
    result.fullDepth = complete ? depth : 1; // Every published first ply covers all legal moves.
    result.score = -std::numeric_limits<double>::infinity();
    for (auto& c : result.candidates) {
      c.depth = depth;
      c.score = 0;
      for (const auto& b : c.branches) c.score += b.probability * b.score;
      if (better(c.score, result.score)) { result.score = c.score; result.best = c.move; }
    }
  };
  for (auto move : choices) {
    if (expired()) return finish();
    Candidate root{move, {}};
    own.each(pos.board[move.from].hidden, [&](Kind kind) {
      Path history;
      const auto child = advance(pos, path.back(), move, kind, &history);
      ++result.nodes;
      const double remaining = own.remaining(kind);
      const double score = utility(featuresOf(child, 1).value(remaining, enemy.mean()));
      if (child.result == Playing && input.depth >= 2) {
        lines.push_back({child, std::move(history), roots.size(), root.branches.size(), remaining, {}});
      }
      root.branches.push_back({kind, own.probability(kind), child.check, score});
    });
    roots.push_back(std::move(root));
  }
  publish(1, lines.empty());
  if (result.complete) return finish();
  for (std::size_t width : {1, 4, 12, Squares * Squares}) {
    bool complete = true;
    for (auto& line : lines) {
      if (expired()) return finish();
      if (line.replies.empty()) line.replies = orderedMoves(line.board, line.ownMean);
      if (line.replies.size() > width) complete = false;
      while (line.searched < std::min(width, line.replies.size())) {
        if (expired()) return finish();
        const auto move = line.replies[line.searched++];
        double expected = 0, publicExpected = 0;
        // The opponent chooses using their information, not our private captures.
        visible.each(line.board.board[move.from].hidden, [&](Kind kind) {
          const auto leaf = advance(line.board, line.history, move, kind, nullptr);
          ++result.nodes;
          const auto features = featuresOf(leaf, 2);
          publicExpected += visible.probability(kind) * utility(features.value(line.ownMean, visible.remaining(kind)));
          expected += enemy.probability(kind) * utility(features.value(line.ownMean, enemy.remaining(kind)));
        });
        if (input.depth > 2) line.ranked.emplace_back(publicExpected, move);
        if (better(line.minimum, publicExpected)) {
          line.minimum = publicExpected;
          auto& branch = roots[line.root].branches[line.branch];
          branch.score = expected;
          branch.reply = move;
        }
      }
    }
    publish(2, complete);
    if (complete) break;
  }
  if (input.depth > 2 && result.score < utility(Win - 1) - 1e-7 && !expired()) {
    deepen(input, result, lines, expired);
  }
  return finish();
}
}  // namespace jieqi
