#include "jieqiv2/sampling.hpp"
#include "jieqiv2/search.hpp"
#include <chrono>
#include <iomanip>
#include <iostream>
#include <stdexcept>
#include <string_view>

namespace {
using namespace jq2;
void verify(bool ok) {
  if (!ok) throw std::runtime_error("Invalid replay or benchmark invariant");
}
int read(int max) {
  int n;
  verify((std::cin >> n) && n >= 0 && n <= max);
  return n;
}
// Test-only trusted referee. Deals never enter the analysis process.
void replay() {
  const bool open = read(1);
  Deal deal;
  for (auto& k : deal) k = PieceType(read(Kinds - 1));
  auto game = CreateFromDeal({}, deal, open);
  auto emit = [&]() {
    verify(game.worldHash == RuleHash(game));
    for (auto color : {Color::Red, Color::Black})
      std::cout << SerializeObservation(BuildObservation(game, color)) << '\n';
  };
  emit();
  const int length = read(31 * game.config.quietLimit);
  for (int i = 0; i < length; ++i) {
    const Action action{read(Squares - 1), read(Squares - 1)};
    verify(ApplyAction(game, action).accepted);
    emit();
  }
  std::cin >> std::ws;
  verify(std::cin.eof());
  const auto restored = Replay(SaveGame(game));
  verify(SerializeObservation(BuildObservation(restored, game.turn)) ==
         SerializeObservation(BuildObservation(game, game.turn)));
}
template <class F>
double rate(int count, F operation) {
  const auto start = std::chrono::steady_clock::now();
  for (int i = 0; i < count; ++i) operation(i);
  return count / std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
}
void benchmark() {
  auto game = CreateInitialState({}, 1729);
  const auto hash = game.worldHash;
  const auto choices = GenerateLegalActionsForWorld(game);
  verify(choices.size() == 44);
  const auto observation = BuildObservation(game, game.turn);
  const auto belief = BuildBelief(observation);
  Random random(1201);
  const WorldSampler sampler(observation, belief);
  Constraints c;
  c.allowed[1] = Bit(jieqi::Rook);
  c.allowed[0] = Bit(jieqi::Rook) | Bit(jieqi::Pawn);
  const WorldSampler constrained(observation, BuildBelief(observation, c));
  Hash checksum = 0;
  auto rules = rate(60000, [&](int i) {
    const auto step = ApplyAction(game, choices[i % choices.size()]);
    verify(step.accepted);
    checksum += game.worldHash;
    UndoAction(game, step.undo);
    verify(hash == game.worldHash);
  });
  auto generation = rate(20000, [&](int) { checksum += GenerateLegalActionsForWorld(game).size(); });
  auto sampling = [&](const WorldSampler& s) {
    return rate(200000, [&](int) { checksum += s.sample(random).worldHash; });
  };
  auto uniform = sampling(sampler), conditional = sampling(constrained);
  std::cout << std::fixed << std::setprecision(0) << "{\"moveUndoPerSecond\":" << rules
            << ",\"legalListsPerSecond\":" << generation << ",\"worldsPerSecond\":" << uniform
            << ",\"constrainedWorldsPerSecond\":" << conditional << ",\"checksum\":\"" << checksum << "\"}\n";
}
}  // namespace
int main(int argc, char** argv) {
  try {
    if (argc == 1)
      benchmark();
    else if (argc == 2 && std::string_view(argv[1]) == "--replay")
      replay();
    else
      return 2;
  } catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
