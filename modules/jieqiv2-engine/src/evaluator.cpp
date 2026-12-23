#include "evaluator.hpp"
#include "Search.hpp"  // Existing V2.2 two-ply expectation and positional evaluation.
#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

namespace jq2::detail {
namespace {
// Recreate only the reversible public suffix. A capture or a reveal erases
// every earlier repetition candidate. No face is ever guessed for a back.
std::vector<jieqi::Path> suffix(const Observation& o, const jieqi::Position& pos) {
  std::size_t n = 0;
  while (n < o.moves.size() && !o.moves[o.moves.size() - 1 - n].irreversible()) ++n;
  std::vector<jieqi::Path> paths(n + 1);
  auto& key = paths.back().key;
  key[0] = pos.red ? 'r' : 'b';
  for (int i = 0; i < Squares; ++i) {
    const auto& p = pos.board[i];
    key[i + 1] = !p ? '.' : p.hidden ? (p.red ? 'X' : 'x') : (p.red ? "RHEACPK" : "rheacpk")[p.kind];
  }
  auto board = pos.board;
  int kings[] = {o.pieces[15].square, o.pieces[31].square};
  for (std::size_t i = n; i > 0; --i) {
    const auto& e = o.moves[o.moves.size() - n + i - 1];
    auto& after = paths[i];
    after.red = Red(Side(e.mover));
    after.check = o.config.perpetualLoses &&
                  (e.check ? *e.check : attacked(board, Other(Side(e.mover)), kings[!after.red]));
    auto& before = paths[i - 1].key;
    before = after.key;
    before[0] = after.red ? 'r' : 'b';
    before[e.action.from + 1] = std::exchange(before[e.action.to + 1], '.');
    board[e.action.from] = std::exchange(board[e.action.to], jieqi::Piece{});
    if (General(e.mover)) kings[after.red] = e.action.from;
  }
  for (std::size_t i = 0; i <= n; ++i) {
    auto& entry = paths[i];
    entry.generated = true;
    entry.link(i ? &paths[i - 1] : nullptr, entry.red, entry.check);
  }
  return paths;
}
struct Profile {
  bool red, open;
  int limit;
  bool perpetual;
  Hash key;
  double own, enemy;
};
Profile profile(const Observation& o, const BeliefState& b) {
  int covered[2] = {};
  double total[2] = {};
  for (PieceId i = 0; i < Pieces; ++i)
    if (o.pieces[i].covered()) {
      ++covered[Red(Side(i))];
      total[Red(Side(i))] += b[i].expected;
    }
  const bool red = Red(o.viewer);
  const bool open = !covered[0] && !covered[1];
  Hash key = o.config.key();
  combine(key, red);
  if (!open) combine(key, b.fingerprint());
  return {red,
          open,
          o.config.quietLimit,
          o.config.perpetualLoses,
          key,
          total[red] / std::max(1, covered[red]),
          total[!red] / std::max(1, covered[!red])};
}
jieqi::Position advance(const jieqi::Position& p, const jieqi::Path& path, const Profile& f, Action m,
                        PieceType reveal, jieqi::Path& next) {
  auto previous = p;
  previous.quiet = 0;  // Apply the configured limit after higher-priority results.
  auto q = jieqi::advance(previous, path, m, reveal, &next);
  if (!f.perpetual) next.check = false;
  q.quiet = p.board[m.to] ? 0 : p.quiet + 1;
  if (q.result == jieqi::Playing && q.quiet >= f.limit) q.result = jieqi::Draw;
  return q;
}
double evaluateBoard(const jieqi::Position& p, const Profile& f, int ply) {
  if (f.open) return jieqi::evaluateOpen(p, f.red, ply);
  return jieqi::revealValue(jieqi::evaluate(p, f.red, ply).value(f.own, f.enemy));
}
double material(const Observation& o, const BeliefState& b) {
  double score = 0;
  for (PieceId i = 0; i < Pieces; ++i)
    if (o.pieces[i].alive() && !General(i)) score += (Side(i) == o.viewer ? 1 : -1) * b[i].expected;
  return score;
}
}  // namespace

// Local minimax is restricted to face-up movers. Backs keep their public
// blocking and attack geometry. Their actions belong in the information tree.
// Only a scalar evaluation is returned, never an action from this search.
struct Evaluator::Tactical {
  enum class Bound { Empty, Exact, Lower, Upper };
  struct Entry {
    Hash key = 0;
    double score = 0;
    Action hint;
    Bound bound = Bound::Empty;
  };
  Evaluator& owner;
  std::vector<Entry> cache;
  std::array<std::array<Action, 2>, 12> killers{};
  std::array<std::array<int, Squares>, 2> history{};
  explicit Tactical(Evaluator& ev) : owner(ev), cache(16384) {}

  double solve(const jieqi::Position& p, const jieqi::Path& path, const Profile& f, int depth, int ply,
               double alpha, double beta) {
    if ((owner.stats.localNodes++ & 15u) == 0) owner.budget.poll();
    const bool quiet = depth <= 0;
    if (quiet) ++owner.stats.quietNodes;
    if (p.result != jieqi::Playing || depth <= -owner.config.quiescence) return evaluateBoard(p, f, ply);
    Hash key = path.hash;
    combine(key, f.key);
    combine(key, Hash(p.quiet) * 512 + ply * 16 + depth + 5);
    auto& entry = cache[key % cache.size()];
    const bool hit = entry.bound != Bound::Empty && entry.key == key;
    if (hit && (entry.bound == Bound::Exact || (entry.bound == Bound::Lower && entry.score >= beta) ||
                (entry.bound == Bound::Upper && entry.score <= alpha))) {
      ++owner.stats.localHits;
      return entry.score;
    }
    const auto startAlpha = alpha, startBeta = beta;
    const bool ours = p.red == f.red;
    const bool capturesOnly = quiet && !p.check;
    const double target = ours ? f.enemy : f.own;
    auto moves = f.open ? jieqi::openMoves(p, capturesOnly) : jieqi::orderedMoves(p, target, capturesOnly);
    const auto end =
        std::remove_if(moves.begin(), moves.end(), [&](Action m) { return p.board[m.from].hidden; });
    // A possible reveal remains an unsearched alternative. Do not label a node
    // lost or a forced sequence proven just because local search omits it.
    const bool stand = capturesOnly || end != moves.end() || moves.empty();
    moves.erase(end, moves.end());
    double best = stand ? evaluateBoard(p, f, ply) : (ours ? -jieqi::Win : jieqi::Win);
    if (ours)
      alpha = std::max(alpha, best);
    else
      beta = std::min(beta, best);
    if (alpha >= beta || moves.empty()) return best;
    const auto& pair = killers[ply];
    auto priority = [&](Action a) -> int {
      if (hit && Same(a, entry.hint)) return 100000;
      const auto victim = p.board[a.to];
      if (victim)
        return 20000 + 10 * int(victim.hidden ? target : jieqi::Material[victim.kind]) -
               jieqi::Material[p.board[a.from].kind];
      if (Same(a, pair[0])) return 10000;
      if (Same(a, pair[1])) return 9000;
      return history[p.red][a.to];
    };
    std::stable_sort(moves.begin(), moves.end(),
                     [&](Action a, Action b) { return priority(a) > priority(b); });
    Action hint;
    for (Action m : moves) {
      jieqi::Path next;
      auto q = advance(p, path, f, m, jieqi::Empty, next);
      const auto value = solve(q, next, f, depth - 1, ply + 1, alpha, beta);
      if (ours ? value > best : value < best) {
        best = value;
        hint = m;
      }
      if (ours)
        alpha = std::max(alpha, best);
      else
        beta = std::min(beta, best);
      if (alpha >= beta) {
        ++owner.stats.cutoffs;
        if (!p.board[m.to] && depth > 0) {
          auto& k = killers[ply];
          if (!Same(k[0], m)) {
            k[1] = k[0];
            k[0] = m;
          }
          auto& weight = history[p.red][m.to];
          weight = std::min(8192, weight + depth * depth);
        }
        break;
      }
    }
    entry = {key, best, hint,
             best <= startAlpha  ? Bound::Upper
             : best >= startBeta ? Bound::Lower
                                 : Bound::Exact};
    return best;
  }
};
Evaluator::Evaluator(const SearchConfig& c, SearchStats& s, Budget& t) : config(c), stats(s), budget(t) {}
Evaluator::~Evaluator() = default;
// Only public geometry and the mover's marginal distribution are needed here.
// A single lucky determinization must never certify a root win or loss.
void Evaluator::checkRoot(const Observation& o, const BeliefState& b, std::vector<ActionStats>& edges) {
  if (!o.config.unrestrictedAdvisor || !o.config.elephantCanCross) return;
  const auto pos = projection(o);
  const auto history = suffix(o, pos);
  const auto f = profile(o, b);
  const jieqi::Bag own(b.remaining(o.turn));
  const bool standard = o.config.quietLimit == 120 && o.config.perpetualLoses &&
                        std::all_of(b.constraints().allowed.begin(), b.constraints().allowed.end(),
                                    [](Mask m) { return m == AllKinds; });
  const auto win = pos.red ? jieqi::RedWins : jieqi::BlackWins;
  const auto lose = pos.red ? jieqi::BlackWins : jieqi::RedWins;
  for (auto& e : edges) {
    const auto id = o.board[e.move.from];
    const bool covered = o.pieces[id].covered();
    bool allWin = true, allLose = true;
    double risk = 0, expected = 0;
    for (int k = 0; k < (covered ? Kinds : 1); ++k) {
      const double probability = covered ? b[id].probabilities[k] : 1;
      if (!probability) continue;
      if ((stats.threatProbes++ & 7) == 0) budget.poll();
      jieqi::Path next;
      auto q = advance(pos, history.back(), f, e.move, covered ? PieceType(k) : jieqi::Empty, next);
      allWin &= q.result == win;
      // hasMateThreat expects the side that might be mated, not the attacker.
      const bool nextRed = q.red;
      q.red = pos.red;
      const bool unsafe = q.result == lose || (q.result == jieqi::Playing && jieqi::hasMateThreat(q));
      if (unsafe) risk += probability;
      allLose &= unsafe;
      q.red = nextRed;
      if (standard && config.priorWeight > 0) {
        Profile child = f;
        if (covered) child.own = own.remaining(PieceType(k));
        expected += probability * (unsafe            ? -1.
                                   : q.result == win ? 1.
                                                     : std::tanh(evaluateBoard(q, child, 1) / 950.));
      }
    }
    e.priorValue = expected;
    e.provenWin = allWin;
    e.provenLoss = allLose;
    e.mateRisk = std::min(1., risk);
  }
  if (!standard || !config.priorWeight) return;
  stats.priorDepth = 1;
  // Reuse the old engine's two-ply expectation as a public, fading prior.
  // It marginalizes both reveals. No sampled world, preferred reply or principal
  // variation is passed to the tree. Non-standard priors bypass this shortcut.
  jieqi::Input input;
  input.position = pos;
  input.own = b.remaining(o.turn);
  input.enemy = input.enemyPublic = b.remaining(Other(o.turn));
  for (const auto& event : o.moves)
    if (event.capturedHidden && Side(event.mover) == o.turn)
      ++input.enemyPublic[*o.pieces[event.captured].visibleType];
  for (const auto& path : history) {
    input.history.keys.emplace_back(path.key.begin(), path.key.end());
    if (path.parent) input.history.checks.push_back({path.red, path.check});
  }
  input.depth = 2;
  input.timeMs = config.timeMs ? std::min(50, config.timeMs / 4) : 60000;
  if (!input.timeMs) return;
  int polls = 0;
  const auto prior = jieqi::search(input, [&] {
    if ((polls++ & 63) == 0) budget.poll();
    return false;
  });
  stats.priorNodes = prior.nodes;
  if (prior.depth < 2) return;
  stats.priorDepth = prior.depth;
  for (const auto& c : prior.candidates) {
    auto it = std::find_if(edges.begin(), edges.end(), [&](const auto& e) { return Same(e.move, c.move); });
    if (it != edges.end()) it->priorValue = std::min(1. - 2. * it->mateRisk, std::tanh(c.score / 950.));
  }
}
double Evaluator::value(const Observation& o, const BeliefState& b) {
  if (config.policy == Policy::Basic) return std::tanh(material(o, b) / 950.);
  auto pos = projection(o);
  const auto f = profile(o, b);
  double score;
  if (!o.config.unrestrictedAdvisor || !o.config.elephantCanCross) {
    // The shared geometry represents restricted diagonals with its covered bit.
    // Avoid treating a face-up, restricted piece as an unknown material value.
    score = material(o, b);
  } else if (!config.localDepth && !config.quiescence) {
    score = evaluateBoard(pos, f, 0);
  } else {
    if (!local) local = std::make_unique<Tactical>(*this);
    const auto path = suffix(o, pos);
    score = local->solve(pos, path.back(), f, config.localDepth, 0, -jieqi::Win, jieqi::Win);
  }
  // Reserve +/-1 for actual terminal results of the simulation.
  return std::clamp(std::tanh(score / 950.), -0.995, 0.995);
}
}  // namespace jq2::detail
