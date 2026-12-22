#include "Search.hpp"
#include <algorithm>
#include <cmath>
#include <functional>
#include <numeric>

namespace jieqi {
namespace {
constexpr double Epsilon = 1e-7;
struct TimeUp {};
struct Pools {
  Bag own, enemy, visible;
  int hiddenEnemy;
  // No samples of the actual deal. A hypothetical capture of a hidden man is
  // marginalized out. Only a public reveal removes a known kind on this path.
  void reveal(bool ours, Kind kind, bool tookHidden) {
    if (ours) own.remove(kind);
    else { enemy.remove(kind); visible.remove(kind); }
    if (ours ? tookHidden : kind != Empty) --hiddenEnemy;
    // Once there are no opponent backs left, their remaining distribution
    // cannot affect any value or move, including on a private-capture path.
    if (!hiddenEnemy) enemy = visible;
  }
};

enum Bound { Exact, Lower, Upper };
struct Entry {
  std::uint64_t key = 0;
  Move move;
  double score = 0;
  int depth = -100;
  Bound bound = Exact;
};

// Entries live for just one call. Hidden origins are fixed for each square
// within that call. Keys include side to move, all reversible positions and
// checking turns, the no-capture clock, mate distance and both information sets.
std::uint64_t keyOf(const Position& board, const Path& history, const Pools& pools, int ply) {
  std::uint64_t key = board.quiet * 64 + ply;
  auto append = [&](std::uint64_t n) {
    key ^= n + 0x9e3779b97f4a7c15ULL + (key << 6) + (key >> 2);
    key *= 0xbf58476d1ce4e5b9ULL;
  };
  append(history.hash);
  for (const Bag* bag : {&pools.own, &pools.enemy, &pools.visible}) {
    unsigned packed = 0;
    for (auto n : bag->counts) packed = packed * 8 + n;
    append(packed);
  }
  return key ^ (key >> 32);
}

// Opening turns can have six outcomes per move. As pieces are revealed we
// widen the set. In check we always retain every legal evasion.
struct Plan {
  int roots = 0, replies = 0, width = 0, extra = 3;
  const bool full;
  explicit Plan(int hidden) : full(!hidden) {
    if (hidden >= 20) { roots = 6; replies = 3; width = 2; extra = 2; }
    else if (hidden >= 10) { roots = 7; replies = 4; width = 3; extra = 2; }
    else if (hidden) { roots = 8; replies = 5; width = 4; extra = 3; }
  }
};

struct ScoredMove { Move move; double score; };
std::vector<Move> selectMoves(const Position& board, double targetMean, bool tactical, int width) {
  const bool capturesOnly = tactical && !board.check;
  auto moves = orderedMoves(board, targetMean, capturesOnly);
  if (board.check || moves.empty()) return moves;
  std::vector<ScoredMove> ranked;
  ranked.reserve(moves.size());
  for (const auto m : moves) {
    const auto man = board.board[m.from], target = board.board[m.to];
    const double gain = !target ? 0 : target.hidden ? targetMean : Material[target.kind];
    // At the horizon resolve exchanges of exposed pieces. Do not start a
    // new six-way flip against a covered man in every quiet leaf.
    if (capturesOnly && man.hidden && (target.hidden || gain < Material[Horse])) continue;
    const bool check = !man.hidden && !capturesOnly && givesCheck(board, m);
    const double cost = man.hidden ? 320 : Material[man.kind];
    const double priority = gain - (target ? cost * .09 : 0) + (check ? 440 : 0)
        + (man.hidden ? 10 : 0) - std::abs(m.to % Files - 4);
    ranked.push_back({m, priority});
  }
  std::stable_sort(ranked.begin(), ranked.end(), [](const auto& a, const auto& b) { return a.score > b.score; });
  moves.clear();
  for (const auto& item : ranked) {
    if (static_cast<int>(moves.size()) == (capturesOnly ? 1 : width)) break;
    moves.push_back(item.move);
  }
  return moves;
}

class Tree {
  const bool bot;
  const Plan plan;
  Analysis& report;
  const Cancelled& expired;
  std::vector<Entry> table;
  int furthest = 0;

  double play(const Position& board, const Path& history, const Pools& pools,
              int ply, int depth, Move move, double alpha, double beta) {
    const bool ours = board.red == bot;
    auto visit = [&](Kind kind, double lo, double hi) {
      if ((report.nodes & 31) == 0 && expired()) throw TimeUp{};
      Path path;
      const auto child = advance(board, history, move, kind, &path);
      ++report.nodes;
      if (depth <= 0) ++report.tacticalNodes;
      furthest = std::max(furthest, ply + 1);
      auto next = pools;
      next.reveal(ours, kind, board.board[move.to].hidden);
      return solve(child, path, next, ply + 1, depth - 1, lo, hi);
    };
    if (!board.board[move.from].hidden) return visit(Empty, alpha, beta);
    const Bag& bag = ours ? pools.own : pools.enemy;
    // Chance window. Counts are integer weights. If even the most optimistic
    // value of every unvisited outcome cannot reach alpha (or the converse
    // for beta), the caller only needs a bound. Never average a cutoff as
    // though it were an exact branch score.
    int left = bag.size;
    double sum = 0;
    for (auto kind : {Pawn, Rook, Horse, Elephant, Advisor, Cannon}) {
      const int n = bag.counts[kind];
      if (!n) continue;
      left -= n;
      const double lo = std::max(-double(Win), (alpha * bag.size - sum - left * Win) / n - Epsilon);
      const double hi = std::min(double(Win), (beta * bag.size - sum + left * Win) / n + Epsilon);
      const double value = visit(kind, lo, hi);
      if (value <= lo || value >= hi) {
        if (left) ++report.chanceCuts;
        return value <= lo ? alpha : beta;
      }
      sum += n * value;
      if (left && (sum + left * Win <= alpha * bag.size || sum - left * Win >= beta * bag.size)) {
        ++report.chanceCuts;
        return sum + left * Win <= alpha * bag.size ? alpha : beta;
      }
    }
    return sum / bag.size;
  }

  double solve(const Position& board, const Path& history, const Pools& pools, int ply,
               int depth, double alpha, double beta, Move* reply = nullptr,
               const std::vector<Move>* prepared = nullptr) {
    const auto stand = [&] { return evaluate(board, bot, ply).value(pools.own.mean(), pools.enemy.mean()); };
    if (board.result != Playing || depth <= -plan.extra) return stand();
    const bool ours = board.red == bot;
    const bool tactical = depth <= 0;
    const bool mayPass = tactical && !board.check;
    const auto key = keyOf(board, history, pools, ply);
    auto& slot = table[key % table.size()];
    const bool match = slot.key == key && slot.depth != -100;
    if (match && slot.depth == depth && (slot.bound == Exact ||
        (slot.bound == Lower && slot.score >= beta) || (slot.bound == Upper && slot.score <= alpha))) {
      ++report.ttHits;
      if (reply) *reply = slot.move;
      return slot.score;
    }
    const double startAlpha = alpha, startBeta = beta;
    Move best;
    double score = ours ? -Win : Win;
    if (!ours && pools.enemy.counts != pools.visible.counts) {
      // First choose the opponent's policy in a completely public tree. Only
      // then price that same move with our private captures. The public tree
      // includes kinds which are impossible from our perspective.
      auto publicView = pools;
      publicView.enemy = pools.visible;
      solve(board, history, publicView, ply, depth, -Win, Win, &best, prepared);
      score = best ? play(board, history, pools, ply, depth, best, alpha, beta) : stand();
    } else {
      if (mayPass) {
        score = stand();
        if (ours) alpha = std::max(alpha, score);
        else beta = std::min(beta, score);
        if (alpha >= beta) return score;
      }
      // On a face-up board only sound Alpha-Beta bounds may remove a move.
      // In quiescence keep every capture, and every legal evasion when in check.
      auto moves = prepared ? *prepared : plan.full ? orderedMoves(board, 0, tactical && !board.check)
          : selectMoves(board, ours ? pools.enemy.mean() : pools.own.mean(), tactical, plan.width);
      // A shallower TT entry may order the selected moves but never exclude a
      // different candidate or return an unverified value at a deeper depth.
      if (match && !prepared && slot.move) {
        const auto it = std::find_if(moves.begin(), moves.end(), [&](Move m) {
          return m.from == slot.move.from && m.to == slot.move.to;
        });
        if (it != moves.end()) std::rotate(moves.begin(), it, it + 1);
      }
      for (const auto m : moves) {
        const double value = play(board, history, pools, ply, depth, m, alpha, beta);
        if (ours ? value > score + Epsilon : value < score - Epsilon) { best = m; score = value; }
        if (ours) alpha = std::max(alpha, score);
        else beta = std::min(beta, score);
        if (alpha >= beta) { ++report.cutoffs; break; }
      }
    }
    if (reply) *reply = best;
    slot = {key, best, score, depth, score <= startAlpha ? Upper : score >= startBeta ? Lower : Exact};
    return score;
  }

public:
  Tree(bool red, Plan p, Analysis& report, const Cancelled& expired)
      : bot(red), plan(p), report(report), expired(expired), table(1 << 16) {}

  void run(const Input& input, std::vector<Line>& lines) {
    std::vector<std::size_t> active(report.candidates.size());
    std::iota(active.begin(), active.end(), 0);
    if (!plan.full) {
      std::stable_sort(active.begin(), active.end(), [&](auto i, auto j) {
        return report.candidates[i].score > report.candidates[j].score;
      });
      if (active.size() > static_cast<std::size_t>(plan.roots)) active.resize(plan.roots);
      std::sort(active.begin(), active.end());
    }
    std::vector<Line*> work;
    for (auto& line : lines) {
      if (!plan.full && !std::binary_search(active.begin(), active.end(), line.root)) continue;
      std::stable_sort(line.ranked.begin(), line.ranked.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
      line.replies.clear();
      for (auto& item : line.ranked) {
        if (!plan.full && !line.board.check && static_cast<int>(line.replies.size()) == plan.replies) break;
        line.replies.push_back(item.second);
      }
      work.push_back(&line);
    }
    const auto& board = input.position.board;
    const int hiddenEnemy = std::count_if(board.begin(), board.end(), [&](Piece p) { return p.hidden && p.red != bot; });
    const Pools start{Bag(input.own), Bag(input.enemy), Bag(input.enemyPublic), hiddenEnemy};
    for (int depth = 3; depth <= input.depth; ++depth) {
      // The entire iteration is transactional. A timeout can only change
      // instrumentation, never the reported move, probability or reply.
      auto next = report.candidates;
      furthest = 0;
      for (auto* line : work) {
        if (expired()) return;
        auto& branch = next[line->root].branches[line->branch];
        auto pools = start;
        pools.reveal(true, branch.revealed, board[next[line->root].move.to].hidden);
        branch.score = solve(line->board, line->history, pools, 1, depth - 1,
                             -Win, Win, &branch.reply, &line->replies);
      }
      if (furthest < depth || expired()) return;
      double score = -Win;
      Move best;
      for (auto i : active) {
        auto& c = next[i];
        c.score = 0;
        for (const auto& b : c.branches) c.score += b.probability * b.score;
        c.depth = depth;
        if (c.score > score + Epsilon) { best = c.move; score = c.score; }
      }
      report.best = best;
      report.score = score;
      report.candidates = std::move(next);
      report.depth = depth;
      report.complete = plan.full;
      if (plan.full) {
        report.fullDepth = depth;
        if (std::abs(score) >= Win - depth) return;
        // Reorder, never discard, the opponent's legal replies on the next iteration.
        for (auto* line : work) {
          const auto reply = report.candidates[line->root].branches[line->branch].reply;
          auto& moves = line->replies;
          const auto it = std::find_if(moves.begin(), moves.end(), [&](Move m) {
            return m.from == reply.from && m.to == reply.to;
          });
          if (it != moves.end()) std::rotate(moves.begin(), it, it + 1);
        }
      }
    }
  }
};
}  // namespace

void deepen(const Input& input, Analysis& result, std::vector<Line>& lines, const Cancelled& expired) {
  const auto& board = input.position.board;
  const int hidden = std::count_if(board.begin(), board.end(), [](Piece p) { return p.hidden; });
  Tree tree(input.position.red, Plan(hidden), result, expired);
  try { tree.run(input, lines); } catch (const TimeUp&) { /* Retain the last finished iteration. */ }
}
}  // namespace jieqi
