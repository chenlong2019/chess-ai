#include "jieqiv2/referee.hpp"
#include "common.hpp"
#include <algorithm>
#include <utility>

namespace jq2 {
using detail::require;
namespace {
constexpr Hash TurnKey = 0x7bdd9a8c9657857bULL;
Hash tileKey(PieceId id, const Piece& piece) {
  // A removed face still belongs to this deal. Its slot is never included in
  // an observation hash unless the player can see the corresponding information.
  if (!piece.alive()) return Mix(0x40000000u + id + Pieces * (int(piece.type) + 7 * piece.revealed));
  const int role = piece.revealed ? 0 : 1 + int(Origin(id));
  return Mix(1 + piece.square + Squares * (int(piece.type) + 7 * (Red(Side(id)) + 2 * role)));
}
jieqi::Position position(const FullGameState& g) {
  jieqi::Position pos;
  pos.red = Red(g.turn);
  pos.quiet = g.quiet;
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto& p = g.pieces[i];
    if (p.alive()) pos.board[p.square] = detail::movement(g.config, i, p.type, !p.revealed);
  }
  return pos;
}
bool legal(jieqi::Board& board, int king, Color turn, Action a) {
  if (!OnBoard(a.from) || !OnBoard(a.to) || a.from == a.to) return false;
  const auto man = board[a.from], target = board[a.to];
  if (!man || man.red != Red(turn) || (target && man.red == target.red) || target.kind == jieqi::King ||
      !jieqi::reaches(board, man, a.from, a.to))
    return false;
  board[a.from] = {};
  board[a.to] = man;
  const bool safe = !detail::attacked(board, turn, man.kind == jieqi::King ? a.to : king);
  board[a.from] = man;
  board[a.to] = target;
  return safe;
}
bool hasMove(jieqi::Board& board, int king, Color turn) {
  for (int from = 0; from < Squares; ++from) {
    const auto p = board[from];
    if (p && p.red == Red(turn)) {
      for (const int to : jieqi::steps(p, from))
        if (legal(board, king, turn, {from, to})) return true;
    }
  }
  return false;
}
TerminalResult repetition(const FullGameState& g) {
  // Captures and reveals cannot be reversed. In the remaining suffix the backs,
  // their owners and identities never change. Compare every cell, not a hash.
  if (g.moves.size() < 8 || g.quiet < 8) return {};
  std::array<unsigned char, Squares> now{};
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto p = g.pieces[i];
    if (p.alive()) now[p.square] = 1 + int(p.type) + 7 * (Red(Side(i)) + 2 * !p.revealed);
  }
  auto old = now;
  int occurrences = 1;
  bool checks[2] = {true, true};
  for (auto it = g.moves.rbegin(); it != g.moves.rend() && !it->irreversible(); ++it) {
    const auto side = Side(it->mover);
    checks[Red(side)] &= it->check.value_or(false);
    old[it->action.from] = std::exchange(old[it->action.to], 0);
    if (side != g.turn || old != now || ++occurrences != 3) continue;
    if (g.config.perpetualLoses && checks[0] != checks[1])
      return {Reason::Perpetual, checks[1] ? Color::Black : Color::Red};
    return {Reason::Repetition, {}};
  }
  return {};
}
TerminalResult judge(const FullGameState& g, jieqi::Board& board, bool check) {
  for (auto side : {Color::Red, Color::Black})
    if (!g.pieces[Id(side, 15)].alive()) return {Reason::MissingKing, Other(side)};
  if (!hasMove(board, g.pieces[Id(g.turn, 15)].square, g.turn))
    return {check ? Reason::Mate : Reason::Stalemate, Other(g.turn)};
  if (auto r = repetition(g)) return r;
  if (std::none_of(g.pieces.begin(), g.pieces.end(),
                   [](Piece p) { return p.alive() && p.type != jieqi::King; }))
    return {Reason::BareKings, {}};
  if (g.quiet >= g.config.quietLimit) return {Reason::QuietLimit, {}};
  return {};
}
}  // namespace

Hash RuleHash(const FullGameState& g) {
  Hash value = (Red(g.turn) ? TurnKey : 0) ^ g.config.key();
  for (PieceId i = 0; i < Pieces; ++i) value ^= tileKey(i, g.pieces[i]);
  return value;
}
void InitializePosition(FullGameState& g) {
  g.config.key();
  require(g.turn == Color::Red || g.turn == Color::Black, "Invalid side");
  require(g.quiet >= 0 && g.quiet <= g.config.quietLimit, "Invalid quiet clock");
  g.board.fill(None);
  std::array<Inventory, 2> counts{Stock, Stock};
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto& p = g.pieces[i];
    if (General(i))
      require(p.type == jieqi::King && p.revealed, "Invalid general");
    else
      require(p.type < jieqi::King && --counts[Red(Side(i))][p.type] >= 0, "Invalid inventory");
    require(p.square == -1 || OnBoard(p.square), "Invalid square");
    if (!p.alive()) continue;
    if (General(i))
      require(
          p.square % 9 >= 3 && p.square % 9 <= 5 && (Red(Side(i)) ? p.square / 9 >= 7 : p.square / 9 <= 2),
          "General outside palace");
    require(g.board[p.square] == None, "Duplicate square");
    require(p.revealed || p.square == Start(Side(i), i % 16), "Back moved without revealing");
    g.board[p.square] = i;
  }
  g.worldHash = RuleHash(g);
  auto pos = position(g);
  g.check = detail::attacked(pos.board, g.turn, g.pieces[Id(g.turn, 15)].square);
  g.result = judge(g, pos.board, g.check);
}
FullGameState CreateFromDeal(const RuleConfig& config, const Deal& deal, bool open) {
  FullGameState g;
  g.config = config;
  g.open = open;
  for (Color c : {Color::Black, Color::Red}) {
    for (int j = 0; j < 15; ++j) g.pieces[Id(c, j)] = {Start(c, j), deal[Red(c) * 15 + j], open};
    g.pieces[Id(c, 15)] = {Red(c) ? 85 : 4, jieqi::King, true};
  }
  InitializePosition(g);
  if (open) {
    auto board = position(g).board;
    require(!g.check && !g.result && !InCheck(g, Color::Black) && hasMove(board, 4, Color::Black),
            "Face-up deals must start with both kings safe and mobile");
  }
  return g;
}
FullGameState CreateInitialState(const RuleConfig& config, Hash seed, bool open) {
  Random rng(seed);
  Deal deal{};
  for (int shift : {0, 15}) {
    std::copy(Roles.begin(), Roles.end(), deal.begin() + shift);
    for (int j = 14; j > 0; --j) std::swap(deal[shift + j], deal[shift + rng.below(j + 1)]);
    // As in createOpenGame, a cannon on the center pawn slot checks at setup.
    // Swap with a uniformly chosen non-cannon, preserving uniform valid deals.
    if (open && deal[shift + 12] == jieqi::Cannon) {
      int ticket = int(rng.below(13));
      for (int i = 0; i < 15; ++i)
        if (deal[shift + i] != jieqi::Cannon && !ticket--) {
          std::swap(deal[shift + i], deal[shift + 12]);
          break;
        }
    }
  }
  return CreateFromDeal(config, deal, open);
}
bool InCheck(const FullGameState& g, Color c) {
  return detail::attacked(position(g).board, c, g.pieces[Id(c, 15)].square);
}
bool ValidateTrueAction(const FullGameState& g, Action a) {
  if (g.result) return false;
  auto board = position(g).board;
  return legal(board, g.pieces[Id(g.turn, 15)].square, g.turn, a);
}
std::vector<Action> GenerateLegalActionsForWorld(const FullGameState& g) {
  if (g.result) return {};
  return jieqi::orderedMoves(position(g), 0);
}
TerminalResult CheckTerminal(const FullGameState& g) {
  if (g.result.reason == Reason::Resign || g.result.reason == Reason::Agreement) return g.result;
  auto board = position(g).board;
  return judge(g, board, detail::attacked(board, g.turn, g.pieces[Id(g.turn, 15)].square));
}
TransitionResult ApplyAction(FullGameState& g, Action a) {
  if (!ValidateTrueAction(g, a)) return {};
  const auto mover = g.board[a.from], victim = g.board[a.to];
  auto& p = g.pieces[mover];
  Event event{a, mover, victim, !p.revealed, victim != None && !g.pieces[victim].revealed, {}};
  UndoState undo{event, g.worldHash, 0, g.quiet, g.moves.size(), g.check};
  g.moves.push_back(event);
  g.worldHash ^= TurnKey ^ tileKey(mover, p);
  if (victim != None) {
    auto& target = g.pieces[victim];
    g.worldHash ^= tileKey(victim, target);
    target.square = -1;
    g.worldHash ^= tileKey(victim, target);
  }
  p.square = a.to;
  p.revealed = true;
  g.worldHash ^= tileKey(mover, p);
  g.board[a.to] = std::exchange(g.board[a.from], None);
  g.quiet = victim == None ? g.quiet + 1 : 0;
  g.turn = Other(g.turn);
  auto board = position(g).board;
  g.check = detail::attacked(board, g.turn, g.pieces[Id(g.turn, 15)].square);
  g.moves.back().check = g.check;
  g.result = judge(g, board, g.check);
  undo.after = g.worldHash;
  return {true, undo, g.result};
}
TerminalResult EndGame(FullGameState& g, Reason why) {
  require(!g.result && (why == Reason::Resign || why == Reason::Agreement), "Invalid end of game");
  g.result.reason = why;
  if (why == Reason::Resign) g.result.winner = Other(g.turn);
  return g.result;
}
void UndoAction(FullGameState& g, const UndoState& u) {
  const auto& e = u.event;
  require(g.result.reason != Reason::Resign && g.result.reason != Reason::Agreement && !g.moves.empty() &&
              u.ply == g.moves.size() - 1 && g.worldHash == u.after &&
              Same(g.moves.back().action, e.action) && g.moves.back().mover == e.mover &&
              g.moves.back().captured == e.captured && g.moves.back().revealed == e.revealed &&
              g.moves.back().capturedHidden == e.capturedHidden,
          "Not the most recent transition");
  auto original = g.pieces[e.mover];
  original.square = e.action.from;
  original.revealed = !e.revealed;
  Hash previous = g.worldHash ^ TurnKey ^ tileKey(e.mover, g.pieces[e.mover]) ^ tileKey(e.mover, original);
  if (e.captured != None) {
    auto victim = g.pieces[e.captured];
    previous ^= tileKey(e.captured, victim);
    victim.square = e.action.to;
    previous ^= tileKey(e.captured, victim);
  }
  require(previous == u.before, "Undo belongs to another position");
  g.board[e.action.from] = e.mover;
  g.board[e.action.to] = e.captured;
  auto& p = g.pieces[e.mover];
  p.square = e.action.from;
  p.revealed = !e.revealed;
  if (e.captured != None) g.pieces[e.captured].square = e.action.to;
  g.moves.pop_back();
  g.turn = Side(e.mover);
  g.quiet = u.quiet;
  g.check = u.check;
  g.worldHash = u.before;
  g.result = {};
}
Observation BuildObservation(const FullGameState& g, Color viewer) {
  Observation view;
  view.config = g.config;
  view.viewer = viewer;
  view.turn = g.turn;
  view.quiet = g.quiet;
  view.result = g.result;
  view.board = g.board;
  view.moves = g.moves;
  if (g.config.announceCheck)
    view.check = g.check;
  else
    for (auto& m : view.moves) m.check.reset();
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto& p = g.pieces[i];
    auto& q = view.pieces[i];
    q.square = p.square;
    // A captured back is private until the game ends. A live back stays covered.
    if (p.revealed || (!p.alive() && (viewer != Side(i) || g.result))) q.visibleType = p.type;
  }
  return view;
}
Record SaveGame(const FullGameState& g) {
  Record record{g.config, {}, {}, g.open, g.result.reason};
  for (int j = 0; j < 30; ++j) record.deal[j] = g.pieces[j + j / 15].type;
  for (const auto& m : g.moves) record.actions.push_back(m.action);
  return record;
}
FullGameState Replay(const Record& record) {
  auto g = CreateFromDeal(record.config, record.deal, record.open);
  for (auto move : record.actions) require(ApplyAction(g, move).accepted, "Invalid replay action");
  if (record.end == Reason::Agreement || record.end == Reason::Resign) EndGame(g, record.end);
  require(g.result.reason == record.end, "Replay result mismatch");
  return g;
}
}  // namespace jq2
