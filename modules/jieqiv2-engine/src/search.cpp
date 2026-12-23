#include "jieqiv2/search.hpp"
#include "evaluator.hpp"
#include "simulation.hpp"
#include "belief_internal.hpp"
#include <algorithm>
#include <cmath>
#include <unordered_map>
#include <utility>

namespace jq2 {
using detail::require;
double ActionStats::deviation() const {
  return visits ? std::sqrt(std::max(0.0, squareSum / visits - mean() * mean())) : 0;
}
Hash InformationKey(const Observation& o, const BeliefState& b) {
  ValidateObservation(o);
  require(b.source() == ObservationHash(o), "Mismatched observation and belief");
  return detail::informationKey(b);
}
namespace {
struct Node {
  Color actor;
  int visits = 0, expanded = 0;
  std::vector<ActionStats> actions;
};
struct Step {
  Node* node;
  ActionStats* edge;
};
// A history key describes an observable action. The private face is never an index.
int feature(const Observation& o, Action a) {
  const int cls = Red(o.turn) + 2 * o.pieces[o.board[a.from]].covered() + 4 * (o.board[a.to] != None);
  return (cls * Squares + a.from) * Squares + a.to;
}
int prior(const Observation& o, const BeliefState& b, const jieqi::Position& board, Action a) {
  const auto target = o.board[a.to], man = o.board[a.from];
  const bool back = o.pieces[man].covered();
  const int gain = target == None ? 0 : int(b[target].expected);
  const int check = !back && jieqi::givesCheck(board, a) ? 180 : 0;
  return gain * 8 + check - (gain ? int(b[man].expected) : 0) + (back ? 8 : 0) - std::abs(a.to % 9 - 4);
}
struct Tree {
  const SearchConfig& config;
  SearchStats& stats;
  detail::Budget& budget;
  detail::Evaluator evaluator;
  const Color rootSide;
  const Constraints& rootLimits;
  Random random;
  WorldSampler sampler;
  std::unordered_map<Hash, Node> nodes;
  // A one-visit leaf needs no vector of actions. Each bit is just an expansion
  // hint. Collisions can only allocate an extra node, never share its statistics.
  std::vector<bool> seen;
  std::vector<int> history;
  Node* root;
  Tree(const Observation& o, const BeliefState& b, const SearchConfig& c, SearchResult& result,
       detail::Budget& clock)
      : config(c),
        stats(result.stats),
        budget(clock),
        evaluator(c, stats, budget),
        rootSide(o.turn),
        rootLimits(b.constraints()),
        random(c.seed),
        sampler(o, b),
        seen(1u << 18),
        history(8 * Squares * Squares) {
    nodes.reserve(std::min(config.maxNodes, 4096));
    root = insert(result.rootKey, o, b);
  }
  Node* insert(Hash key, const Observation& o, const BeliefState& b) {
    Node n{o.turn, 0, 0, {}};
    const auto pos = detail::projection(o);
    const auto moves = detail::candidateMoves(pos);
    n.actions.reserve(moves.size());
    for (Action m : moves) {
      ActionStats edge{m};
      if (config.policy == Policy::Tactical) {
        edge.observableFeature = feature(o, m);
        edge.priority = prior(o, b, pos, m) + history[edge.observableFeature];
      }
      n.actions.push_back(edge);
    }
    std::stable_sort(n.actions.begin(), n.actions.end(),
                     [](const auto& a, const auto& b) { return a.priority > b.priority; });
    stats.branches += int(n.actions.size());
    ++stats.nodes;
    return &nodes.emplace(key, std::move(n)).first->second;
  }
  ActionStats* select(Node& n) const {
    // Every child is available in every world in this information set, since
    // covered movement and king safety use the origin. Visits are ordinary UCT.
    // The root examines every action. Widen tactical reply nodes gradually so
    // good replies receive multiple trials even when reveals split the tree.
    const int width = &n == root || config.policy == Policy::Basic
                          ? int(n.actions.size())
                          : std::min(int(n.actions.size()), 1 + int(std::sqrt(2. * n.visits)));
    if (n.expanded < width) return &n.actions[n.expanded];
    double best = -1e100;
    ActionStats* choice = nullptr;
    const double explore = config.exploration * std::sqrt(std::log(double(n.visits)));
    for (int i = 0; i < width; ++i) {
      auto& a = n.actions[i];
      if (a.provenWin) return &a;
      // The prior decays with 1/sqrt(N); measured rewards and reported visit
      // counts stay independent of the prior and the exploration bonus.
      const double weight =
          &n == root && stats.priorDepth ? config.priorWeight * std::sqrt(double(a.visits)) : 0.;
      const double estimate = (a.valueSum + weight * a.priorValue) / (a.visits + weight);
      const double score =
          estimate - (config.risk ? config.risk * a.deviation() : 0) + explore / std::sqrt(double(a.visits));
      if (score > best) {
        best = score;
        choice = &a;
      }
    }
    return choice;
  }
  BeliefState beliefFor(const Observation& o) const {
    // Restrictions supplied by the root player are private, not an opponent prior.
    return detail::BeliefFactory::fromValidated(o, o.viewer == rootSide ? rootLimits : Constraints{});
  }
  void iterate() {
    detail::Simulation sim(sampler, random);
    ++stats.samples;
    Node* node = root;
    std::array<Step, 64> path{};
    int depth = 0;
    TerminalResult terminal;
    bool certainWin = false;
    while (depth < config.maxTreeDepth && !node->actions.empty()) {
      budget.poll();
      auto& edge = *select(*node);
      path[depth++] = {node, &edge};
      // Selection is over the information node only. A face is resolved *after* the move.
      terminal = sim.apply(edge.move);
      if (terminal) {
        // A single winning reveal cannot prove the move. A face-up mover cannot
        // change check or mate according to the sampled identity of its victim.
        certainWin = terminal.winner == node->actor && !sim.view(node->actor).moves.back().revealed;
        break;
      }
      if (depth >= config.maxTreeDepth) break;
      auto o = sim.view(sim.turn());
      auto b = beliefFor(o);
      const Hash key = detail::informationKey(b);
      auto found = nodes.find(key);
      if (found == nodes.end()) {
        if (stats.nodes >= config.maxNodes) break;
        const auto slot = key % seen.size();
        if (!seen[slot]) {
          seen[slot] = true;
          break;
        }
        node = insert(key, o, b);
      } else {
        node = &found->second;
        ++stats.treeHits;
      }
    }
    std::array<double, 2> rewards{};
    for (int i = 0; i < std::min(2, depth); ++i) {
      const auto player = path[i].node->actor;
      if (terminal)
        rewards[Red(player)] = terminal.winner ? (*terminal.winner == player ? 1. : -1.) : 0.;
      else {
        // Separate private-capture views, including when the player giving the
        // evaluation is not the player to move. Never negate a private evaluation.
        const auto o = sim.view(player);
        rewards[Red(player)] = evaluator.value(o, beliefFor(o));
      }
    }
    // Cancellation discards the incomplete simulation; no partial reward is posted.
    for (int i = 0; i < depth; ++i) {
      auto [parent, edge] = path[i];
      const double reward = rewards[Red(parent->actor)];
      ++parent->visits;
      if (!edge->visits) ++parent->expanded;
      ++edge->visits;
      edge->valueSum += reward;
      edge->squareSum += reward * reward;
      if (i == depth - 1 && certainWin) edge->provenWin = true;
      if (config.policy == Policy::Tactical && std::abs(reward) > 0.25) {
        auto& w = history[edge->observableFeature];
        w = std::clamp(w + (reward > 0 ? 1 : -1), -32, 32);
      }
    }
    stats.maxDepth = std::max(stats.maxDepth, depth);
    ++stats.simulations;
  }
};
}  // namespace
SearchResult GetBestAction(const Observation& o, const BeliefState& b, const SearchConfig& c) {
  SearchResult result;
  detail::Budget clock(c, result.stats);
  require(c.iterations >= 0 && c.iterations <= 10000000 && c.timeMs >= 0 && c.timeMs <= 60000 &&
              c.maxNodes >= 1 && c.maxNodes <= 65536 && c.maxTreeDepth >= 1 && c.maxTreeDepth <= 64 &&
              c.localDepth >= 0 && c.localDepth <= 5 && c.quiescence >= 0 && c.quiescence <= 5 &&
              c.exploration >= 0 && c.exploration <= 10 && c.priorWeight >= 0 && c.priorWeight <= 100 &&
              c.risk >= 0 && c.risk <= 5,
          "Invalid search budget or settings");
  require(o.viewer == o.turn, "A search requires the side-to-move observation");
  result.rootKey = InformationKey(o, b);
  if (o.result) return result;
  {
    Tree tree(o, b, c, result, clock);
    if (!tree.root->actions.empty()) {
      try {
        clock.poll();
        if (c.policy == Policy::Tactical && (c.localDepth || c.quiescence))
          tree.evaluator.checkRoot(o, b, tree.root->actions);
        while (!c.iterations || result.stats.simulations < c.iterations) {
          clock.poll();
          tree.iterate();
        }
      } catch (const detail::Interrupted&) {
      }
      result.candidates = std::move(tree.root->actions);
      std::stable_sort(result.candidates.begin(), result.candidates.end(), [](const auto& a, const auto& b) {
        if (a.provenWin != b.provenWin) return a.provenWin;
        if (a.provenLoss != b.provenLoss) return b.provenLoss;
        if (a.visits != b.visits) return a.visits > b.visits;
        if (a.mean() != b.mean()) return a.mean() > b.mean();
        return a.priority > b.priority;
      });
      result.best = result.candidates.front().move;
    }
  }
  result.stats.elapsedMs = clock.elapsed();
  return result;
}
}  // namespace jq2
