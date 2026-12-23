#include "test.hpp"
#include "jieqiv2/sampling.hpp"
namespace test {
void rules() {
  auto g = CreateInitialState({}, 37);
  CHECK(SaveGame(g).deal == SaveGame(CreateInitialState({}, 37)).deal);
  CHECK(SaveGame(g).deal != SaveGame(CreateInitialState({}, 38)).deal);
  CHECK(g.turn == R && !g.check && !g.result);
  CHECK(GenerateLegalActionsForWorld(g).size() == 44);
  const auto initial = view(g, R);
  for (Action bad :
       std::vector<Action>{{-1, 42}, {8, 90}, {85, 85}, {27, 36}, {81, 82}, {54, 55}, {64, 19}, {64, 10}}) {
    CHECK(!ValidateTrueAction(g, bad));
    CHECK(!ApplyAction(g, bad).accepted);
    CHECK(view(g, R) == initial);
  }
  for (int seed = 0; seed < 48; ++seed) {
    auto opened = CreateInitialState({}, seed, true);
    CHECK(opened.open && !InCheck(opened, R) && !InCheck(opened, B));
    for (auto p : opened.pieces) CHECK(p.revealed);
    for (int i = 0; i < 8 && !opened.result; ++i) move(opened, GenerateLegalActionsForWorld(opened).front());
    const auto saved = SaveGame(opened);
    CHECK(saved.open && view(Replay(saved), R) == view(opened, R));
  }
  auto illegalOpen = ordered();
  std::swap(illegalOpen[8], illegalOpen[12]);
  rejects([&] { CreateFromDeal({}, illegalOpen, true); });
  auto deal = ordered();
  std::swap(deal[29], deal[15]);
  g = CreateFromDeal({}, deal);
  CHECK(!ValidateTrueAction(g, {62, 44}) && ValidateTrueAction(g, {62, 53}));
  move(g, {62, 53});
  CHECK(g.moves.back().revealed && g.pieces[30].type == jieqi::Rook);
  move(g, {27, 36});
  CHECK(ValidateTrueAction(g, {53, 52}));
  CHECK(ValidateTrueAction(g, {53, 17}) == false);  // blocked by the pawn at 35
  deal[0] = jieqi::Pawn;
  rejects([&] { CreateFromDeal({}, deal); });

  // Fixed IDs 15/31 are the black and red generals. Stock is always conserved.
  g = position({{31, 85}, {15, 3}, {19, 41}, {18, 47}, {17, 72}, {10, 39}, {11, 63}});
  for (auto a : std::vector<Action>{{41, 31}, {41, 51}, {47, 27}, {72, 65}, {85, 84}})
    CHECK(ValidateTrueAction(g, a));
  CHECK(!ValidateTrueAction(g, {47, 31}) && !ValidateTrueAction(g, {72, 55}));
  g.config.unrestrictedAdvisor = false;
  g.config.elephantCanCross = false;
  InitializePosition(g);
  CHECK(!ValidateTrueAction(g, {41, 31}) && !ValidateTrueAction(g, {47, 27}));
  g = position({{31, 85}, {15, 3}, {26, 36}, {27, 53}, {10, 44}, {11, 45}});
  CHECK(ValidateTrueAction(g, {36, 37}) && ValidateTrueAction(g, {36, 27}));
  CHECK(!ValidateTrueAction(g, {36, 35}) && !ValidateTrueAction(g, {53, 52}) &&
        !ValidateTrueAction(g, {36, 45}));
  g = position({{31, 85}, {15, 4}, {16, 49}});
  CHECK(!ValidateTrueAction(g, {49, 48}) && !ValidateTrueAction(g, {49, 4}));
  CHECK(ValidateTrueAction(g, {49, 40}));
  g = position({{31, 85}, {15, 3}, {24, 64}, {26, 55}, {8, 19}, {1, 1}});
  CHECK(!ValidateTrueAction(g, {64, 1}) && ValidateTrueAction(g, {64, 19}));
  CHECK(!ValidateTrueAction(g, {64, 46}) && ValidateTrueAction(g, {64, 65}));
  g = position({{31, 66}, {15, 4}, {26, 40}});
  CHECK(!ValidateTrueAction(g, {66, 57}) && ValidateTrueAction(g, {66, 75}));
  g = position({{31, 86}, {15, 4}, {28, 58}});
  g.pieces[28].revealed = false;
  InitializePosition(g);
  auto other = g;
  std::swap(other.pieces[28].type, other.pieces[16].type);
  InitializePosition(other);
  CHECK(!InCheck(g, B) && !InCheck(other, B));
  move(g, {58, 49});
  move(other, {58, 49});
  CHECK(!g.check && other.check);
  // An undisclosed rook at the pawn slot cannot check along the file before it turns over.
  g = position({{31, 85}, {15, 5}, {12, 31}, {16, 48}});
  g.pieces[12].revealed = false;
  std::swap(g.pieces[12].type, g.pieces[0].type);
  InitializePosition(g);
  CHECK(!g.check);
  g.pieces[12].revealed = true;
  InitializePosition(g);
  CHECK(g.check && !ValidateTrueAction(g, {48, 39}));

  g = position({{31, 85}, {15, 4}, {26, 49}, {16, 10}, {23, 18}});
  g.quiet = 119;
  move(g, {18, 0});
  CHECK(g.result.reason == Reason::Mate && g.result.winner == R);
  CHECK(!ApplyAction(g, {4, 3}).accepted && GenerateLegalActionsForWorld(g).empty());
  g = position({{31, 85}, {15, 4}, {26, 22}, {16, 21}, {23, 23}}, B);
  CHECK(!g.check);
  CHECK(g.result.reason == Reason::Stalemate && g.result.winner == R);
  g = position({{31, 85}, {15, 3}, {10, 76}});
  move(g, {85, 76});
  CHECK(g.result.reason == Reason::BareKings && !g.result.winner);
  for (int limit : {120, 240}) {
    g = CreateInitialState({limit}, 29);
    g.quiet = limit - 1;
    const auto step = ApplyAction(g, {54, 45});
    CHECK(step.accepted && g.result.reason == Reason::QuietLimit);
    UndoAction(g, step.undo);
    CHECK(!g.result && g.quiet == limit - 1);
    move(g, {64, 1});
    CHECK(!g.result && g.quiet == 0);
  }
  g = CreateFromDeal({}, ordered());
  move(g, {81, 72});
  move(g, {8, 17});
  auto checking = position({{31, 86}, {16, 14}, {15, 4}});
  move(checking, {14, 13});
  for (int loop = 0; loop < 2; ++loop) {
    CHECK(!g.result && !checking.result);
    for (Action a : std::vector<Action>{{72, 81}, {17, 8}, {81, 72}, {8, 17}}) move(g, a);
    for (Action a : std::vector<Action>{{4, 3}, {13, 12}, {3, 4}, {12, 13}}) move(checking, a);
  }
  CHECK(g.result.reason == Reason::Repetition && !g.result.winner);
  CHECK(checking.result.reason == Reason::Perpetual && checking.result.winner == B);
  CHECK(view(Replay(SaveGame(g)), R) == view(g, R));
  auto cycle = position({{31, 86}, {16, 14}, {15, 4}});
  cycle.config.announceCheck = false;
  InitializePosition(cycle);
  move(cycle, {14, 13});
  for (Action a : std::vector<Action>{{4, 3}, {13, 12}, {3, 4}, {12, 13}, {4, 3}, {13, 12}, {3, 4}})
    move(cycle, a);
  const auto hiddenChecks = BuildObservation(cycle, cycle.turn);
  CHECK(!hiddenChecks.check.has_value());
  for (const auto& e : hiddenChecks.moves) CHECK(!e.check.has_value());
  auto restored = SampleWorld(hiddenChecks, BuildBelief(hiddenChecks), 4923);
  move(restored, {12, 13});
  CHECK(restored.result.reason == Reason::Perpetual && restored.result.winner == B);
  checking.config.perpetualLoses = false;
  CHECK(CheckTerminal(checking).reason == Reason::Repetition);
}
void information() {
  auto a = CreateFromDeal({}, ordered());
  auto deal = ordered();
  std::swap(deal[1], deal[0]);
  auto b = CreateFromDeal({}, deal);
  CHECK(a.worldHash != b.worldHash);
  for (auto side : {R, B}) {
    CHECK(view(a, side) == view(b, side));
    CHECK(ObservationHash(BuildObservation(a, side)) == ObservationHash(BuildObservation(b, side)));
  }
  auto first = ApplyAction(a, {64, 1});
  move(b, {64, 1});
  CHECK(first.accepted && a.moves.back().capturedHidden && a.moves.back().revealed);
  CHECK(view(a, B) == view(b, B) && view(a, R) != view(b, R));
  CHECK(!BuildObservation(a, B).pieces[1].visibleType &&
        BuildObservation(a, R).pieces[1].visibleType == jieqi::Horse);
  auto fake = BuildObservation(a, R);
  fake.result = {Reason::Mate, R};
  rejects([&] { ValidateObservation(fake); });
  fake.result = {Reason::Repetition, {}};
  rejects([&] { ValidateObservation(fake); });
  auto malformed = BuildObservation(a, B);
  malformed.pieces[1].visibleType = jieqi::Horse;
  rejects([&] { ValidateObservation(malformed); });
  rejects([&] { ParseObservation(view(a, R) + " 7"); });
  rejects([&] { ParseObservation("JQ2 15 -10"); });
  for (auto reason : {Reason::Resign, Reason::Agreement}) {
    auto copy = a;
    auto end = EndGame(copy, reason);
    CHECK(CheckTerminal(copy).reason == reason);
    CHECK(reason == Reason::Resign ? end.winner == R : !end.winner);
    CHECK(BuildObservation(copy, B).pieces[1].visibleType == jieqi::Horse);
    CHECK(!BuildObservation(copy, B).pieces[2].visibleType);
    CHECK(view(Replay(SaveGame(copy)), B) == view(copy, B));
    rejects([&] { EndGame(copy, reason); });
    rejects([&] { UndoAction(copy, first.undo); });
    auto record = SaveGame(copy);
    record.end = Reason::Mate;
    rejects([&] { Replay(record); });
  }
  auto invalid = first.undo;
  invalid.before ^= 1;
  rejects([&] { UndoAction(a, invalid); });
  CHECK(a.worldHash == RuleHash(a) && a.moves.size() == 1);
  auto next = ApplyAction(a, {0, 1});
  CHECK(next.accepted && !a.moves.back().capturedHidden);
  rejects([&] { UndoAction(a, first.undo); });
  UndoAction(a, next.undo);
  UndoAction(a, first.undo);
  CHECK(view(a, R) == view(CreateFromDeal({}, ordered()), R));
  a = CreateFromDeal({2}, ordered());
  move(a, {64, 1});
  move(a, {27, 36});
  move(a, {54, 45});
  CHECK(a.result && BuildObservation(a, B).pieces[1].visibleType == jieqi::Horse);
  CHECK(!BuildObservation(a, B).pieces[2].visibleType);
  int actions = 0;
  for (int seed = 1; seed <= 48; ++seed) {
    auto g = CreateInitialState({}, seed);
    auto backup = SaveGame(g);
    std::vector<UndoState> log;
    Random rng(seed + 83);
    while (!g.result && log.size() < 136) {
      const auto choices = GenerateLegalActionsForWorld(g);
      CHECK(!choices.empty());
      const auto chosen = choices[rng.below(choices.size())];
      CHECK(ValidateTrueAction(g, chosen));
      const auto step = ApplyAction(g, chosen);
      CHECK(step.accepted && step.result.reason == CheckTerminal(g).reason);
      CHECK(g.worldHash == RuleHash(g));
      log.push_back(step.undo);
      if (log.size() % 19 == 1)
        for (auto side : {R, B}) {
          auto s = view(g, side);
          CHECK(SerializeObservation(ParseObservation(s)) == s);
        }
      ++actions;
    }
    auto copy = Replay(SaveGame(g));
    for (auto side : {R, B}) CHECK(view(copy, side) == view(g, side));
    while (!log.empty()) {
      UndoAction(g, log.back());
      log.pop_back();
      CHECK(g.worldHash == RuleHash(g));
    }
    CHECK(view(g, R) == view(Replay(backup), R));
    CHECK(SaveGame(g).deal == backup.deal);
  }
  CHECK(actions > 2000);
  std::cout << actions << " actions replayed and undone\n";
}
}  // namespace test
