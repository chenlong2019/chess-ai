#include "test.hpp"
#include "jieqiv2/sampling.hpp"
#include <cmath>
namespace test {
// Independently enumerate small masked multisets. Repeated faces are deliberately
// indistinguishable. This catches weighted-sampling bugs that uniform tests miss.
static void enumerateMasks(const Observation& o) {
  Random random(21983);
  constexpr std::array<int, 7> slots{0, 1, 6, 7, 9, 10, 11};
  for (const auto color : {B, R})
    for (int trial = 0; trial < 24; ++trial) {
      Constraints constraints;
      std::array<PieceType, 7> kinds{};
      for (int j = 0; j < 15; ++j) constraints.allowed[Id(color, j)] = Bit(Roles[j]);
      for (int j = 0; j < 7; ++j) {
        const auto id = Id(color, slots[j]);
        kinds[j] = Roles[slots[j]];
        constraints.allowed[id] |= Mask(random.below(1u << Kinds));
      }
      std::sort(kinds.begin(), kinds.end());
      int accepted = 0;
      int counts[7][Kinds]{};
      do {
        bool ok = true;
        for (int j = 0; j < 7; ++j)
          if (!(constraints.allowed[Id(color, slots[j])] & Bit(kinds[j]))) ok = false;
        if (!ok) continue;
        ++accepted;
        for (int j = 0; j < 7; ++j) ++counts[j][kinds[j]];
      } while (std::next_permutation(kinds.begin(), kinds.end()));
      CHECK(accepted > 0);
      const auto b = BuildBelief(o, constraints);
      CHECK(std::abs(b.entropy(color) - std::log2(double(accepted))) < 1e-12);
      for (int j = 0; j < 7; ++j) {
        const auto& slot = b[Id(color, slots[j])];
        for (int k = 0; k < Kinds; ++k) {
          CHECK(std::abs(slot.probabilities[k] - double(counts[j][k]) / accepted) < 1e-12);
          CHECK(bool(slot.possible & (1u << k)) == bool(counts[j][k]));
        }
      }
      WorldSampler sampler(o, b);
      for (int i = 0; i < 64; ++i) {
        const auto w = sampler.sample(random);
        Inventory inventory{};
        for (int j = 0; j < 15; ++j) {
          const auto id = Id(color, j);
          CHECK(constraints.allowed[id] & Bit(w.pieces[id].type));
          ++inventory[w.pieces[id].type];
        }
        CHECK(inventory == Stock);
      }
    }
}
void probability() {
  auto g = CreateFromDeal({}, ordered());
  const auto o = BuildObservation(g, R);
  const auto b = BuildBelief(o);
  enumerateMasks(o);
  for (PieceId i = 0; i < Pieces; ++i)
    if (!General(i)) {
      CHECK(b[i].possible == AllKinds);
      for (int k = 0; k < Kinds; ++k) CHECK(std::abs(b[i].probabilities[k] - Stock[k] / 15.) < 1e-12);
    }
  auto actions = GenerateCandidateActions(o, b);
  CHECK(actions.size() == 44);
  CHECK(PosteriorForAction(o, b, {64, 1}) == b[24].probabilities);
  CHECK(PosteriorForAction(o, b, {64, 19}) == Distribution{});
  CHECK(SaveGame(SampleWorld(o, b, 123)).deal == SaveGame(SampleWorld(o, b, 123)).deal);
  int pawn = 0, horse = 0, doubleHorse = 0;
  Random rng(444);
  WorldSampler s(o, b);
  constexpr int n = 50000;
  for (int i = 0; i < n; ++i) {
    auto w = s.sample(rng);
    for (auto c : {R, B}) {
      Inventory stock{};
      for (int j = 0; j < 15; ++j) ++stock[w.pieces[Id(c, j)].type];
      CHECK(stock == Stock);
    }
    pawn += w.pieces[1].type == jieqi::Pawn;
    horse += w.pieces[1].type == jieqi::Horse;
    doubleHorse += w.pieces[1].type == jieqi::Horse && w.pieces[2].type == jieqi::Horse;
    if (i % 101 == 0) CHECK(view(w, R) == view(g, R));
  }
  CHECK(std::abs(double(pawn) / n - 5. / 15) < 0.009);
  CHECK(std::abs(double(horse) / n - 2. / 15) < 0.007);
  CHECK(std::abs(double(doubleHorse) / n - 2. / 15 / 14) < 0.002);
  std::cout << n << " samples, first pawn " << double(pawn) / n << ", consecutive horses "
            << double(doubleHorse) / n << '\n';
  Constraints limits;
  limits.allowed[0] = Bit(jieqi::Rook) | Bit(jieqi::Pawn);
  limits.allowed[1] = Bit(jieqi::Rook);
  auto constrained = BuildBelief(o, limits);
  CHECK(constrained.fingerprint() != b.fingerprint());
  CHECK(constrained.entropy(B) < b.entropy(B));
  CHECK(std::abs(constrained[0].probabilities[jieqi::Rook] - 1. / 6) < 1e-10);
  CHECK(constrained[0].probabilities[jieqi::Horse] == 0);
  CHECK(constrained[1].probabilities[jieqi::Rook] == 1);
  CHECK(std::abs(constrained[2].probabilities[jieqi::Rook] - 5. / 6 / 13) < 1e-10);
  WorldSampler conditional(o, constrained);
  int rook = 0;
  for (int i = 0; i < 20000; ++i) {
    const auto sample = conditional.sample(rng);
    CHECK(sample.pieces[1].type == jieqi::Rook);
    CHECK(Bit(sample.pieces[0].type) & limits.allowed[0]);
    rook += sample.pieces[0].type == jieqi::Rook;
  }
  CHECK(std::abs(rook / 20000. - 1. / 6) < 0.009);
  limits.allowed[0] = limits.allowed[2] = Bit(jieqi::Rook);
  rejects([&] { BuildBelief(o, limits); });
  move(g, {64, 1});
  const auto red = BuildObservation(g, R), black = BuildObservation(g, B);
  const auto r = UpdateBelief(o, {64, 1}, red, b), k = BuildBelief(black);
  CHECK(r.remaining(B)[jieqi::Horse] == 1 && k.remaining(B)[jieqi::Horse] == 2);
  CHECK(k[1].possible == AllKinds && !black.pieces[1].alive());
  CHECK(r.remaining(R)[jieqi::Cannon] == 1 && k.remaining(R)[jieqi::Cannon] == 1);
  CHECK(r[1].possible == Bit(jieqi::Horse));
  CHECK(r[24].possible == Bit(jieqi::Cannon));
  CHECK(r.entropy(B) < k.entropy(B));
  CHECK(r.fingerprint() != k.fingerprint());
  auto conflict = o;
  conflict.board[0] = None;
  rejects([&] { GenerateCandidateActions(conflict, b); });
  rejects([&] { SampleWorld(conflict, b, 15); });
  auto invalid = red;
  invalid.pieces[2].visibleType = jieqi::Pawn;
  rejects([&] { UpdateBelief(o, {64, 1}, invalid, b); });
  invalid = red;
  invalid.moves.back().revealed = false;
  rejects([&] { UpdateBelief(o, {64, 1}, invalid, b); });
  invalid = black;
  invalid.moves.clear();
  rejects([&] { BuildBelief(invalid); });
  invalid = red;
  invalid.pieces[31].square = 84;
  invalid.board[85] = None;
  invalid.board[84] = 31;
  rejects([&] { UpdateBelief(o, {64, 1}, invalid, b); });
  rejects([&] { GenerateCandidateActions(black, r); });
  rejects([&] { UpdateBelief(o, {64, 19}, red, b); });
  rejects([&] { UpdateBelief(o, {64, 1}, red, constrained); });
  for (int i = 0; i < 300; ++i) {
    auto wr = SampleWorld(red, r, i);
    CHECK(wr.pieces[1].type == jieqi::Horse && wr.pieces[24].type == jieqi::Cannon);
    CHECK(view(wr, B) == view(g, B));
    CHECK(view(wr, R) == view(g, R));
    auto wb = SampleWorld(black, k, i);
    CHECK(view(wb, B) == view(g, B));
    CHECK(BuildObservation(wb, R).pieces[1].visibleType == wb.pieces[1].type);
  }
  auto openGame = CreateInitialState({}, 1234, true);
  const auto openObs = BuildObservation(openGame, R);
  const auto openBelief = BuildBelief(openObs);
  CHECK(openBelief.entropy(R) == 0 && openBelief.entropy(B) == 0);
  auto openWorld = SampleWorld(openObs, openBelief, 12432);
  CHECK(openWorld.open && view(Replay(SaveGame(openWorld)), B) == view(openGame, B));
  int positions = 0;
  for (int seed = 0; seed < 24; ++seed) {
    RuleConfig cfg;
    cfg.announceCheck = seed % 2 != 0;
    auto game = CreateInitialState(cfg, seed);
    for (int ply = 0; !game.result && ply < 100; ++ply) {
      auto obs = BuildObservation(game, game.turn);
      auto belief = BuildBelief(obs);
      auto candidate = GenerateCandidateActions(obs, belief);
      const auto legal = GenerateLegalActionsForWorld(game);
      CHECK(std::equal(legal.begin(), legal.end(), candidate.begin(), candidate.end(), Same));
      const auto m = candidate[rng.below(candidate.size())];
      const auto sim = SampleWorld(obs, belief, rng.next());
      CHECK(view(sim, game.turn) == view(game, game.turn));
      CHECK(ValidateTrueAction(sim, m));
      move(game, m);
      const auto after = BuildObservation(game, obs.viewer);
      CHECK(UpdateBelief(obs, m, after, belief).fingerprint() == BuildBelief(after).fingerprint());
      ++positions;
    }
  }
  std::cout << positions << " views versus referee\n";
}
}  // namespace test
