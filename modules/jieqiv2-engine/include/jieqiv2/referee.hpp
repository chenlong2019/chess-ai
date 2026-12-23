#pragma once
#include "types.hpp"

namespace jq2 {
struct Piece {
  int square = -1;
  PieceType type = jieqi::Empty;
  bool revealed = false;
  bool alive() const { return OnBoard(square); }
};
using Deal = std::array<PieceType, 30>;
struct FullGameState {
  RuleConfig config;
  Color turn = Color::Red;
  std::array<Piece, Pieces> pieces{};
  Cells board{};
  std::vector<Event> moves;
  int quiet = 0;
  TerminalResult result;
  bool check = false;
  bool open = false;  // Starting mode, never inferred from the number of live backs.
  Hash worldHash = 0;
  FullGameState() { board.fill(None); }
};
struct UndoState {
  Event event;
  Hash before = 0, after = 0;
  int quiet = 0;
  std::size_t ply = 0;
  bool check = false;
};
struct TransitionResult {
  bool accepted = false;
  UndoState undo;
  TerminalResult result;
};
// Trusted save data. Never pass this record to the search or another player.
struct Record {
  RuleConfig config;
  Deal deal;
  std::vector<Action> actions;
  bool open = false;
  Reason end = Reason::Playing;
};

FullGameState CreateInitialState(const RuleConfig&, Hash seed, bool open = false);
FullGameState CreateFromDeal(const RuleConfig&, const Deal&, bool open = false);
// Rebuild derived fields for a trusted, manually composed position or sampled world.
void InitializePosition(FullGameState&);
Hash RuleHash(const FullGameState&);
bool InCheck(const FullGameState&, Color);
bool ValidateTrueAction(const FullGameState&, Action);
std::vector<Action> GenerateLegalActionsForWorld(const FullGameState&);
TerminalResult CheckTerminal(const FullGameState&);
TransitionResult ApplyAction(FullGameState&, Action);
TerminalResult EndGame(FullGameState&, Reason);
void UndoAction(FullGameState&, const UndoState&);
Observation BuildObservation(const FullGameState&, Color viewer);
Record SaveGame(const FullGameState&);
FullGameState Replay(const Record&);
}  // namespace jq2
