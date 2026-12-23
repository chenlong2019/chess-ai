#include "jieqiv2/types.hpp"
#include "common.hpp"
#include "observed_position.hpp"
#include <algorithm>
#include <locale>
#include <sstream>
#include <utility>

namespace jq2 {
using detail::require;
Hash Mix(Hash z) {
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
  return z ^ (z >> 31);
}
Hash Random::below(Hash bound) {
  require(bound > 0, "Empty random interval");
  const Hash low = -bound % bound;
  Hash n;
  do {
    n = next();
  } while (n < low);
  return n % bound;
}
namespace {
int flags(const RuleConfig& c) {
  return int(c.announceCheck) | (c.unrestrictedAdvisor << 1) | (c.elephantCanCross << 2) |
         (c.perpetualLoses << 3);
}
int notice(std::optional<bool> c) { return c ? int(*c) : -1; }
int status(TerminalResult r) { return r.winner ? int(*r.winner) : -1; }
int code(const PieceView& p) { return p.visibleType ? int(*p.visibleType) : -1; }
bool valid(Color c) { return c == Color::Red || c == Color::Black; }
}  // namespace
Hash RuleConfig::key() const {
  require(quietLimit >= 1 && quietLimit <= 240, "Invalid no-capture limit");
  return Mix(0x4a51320000010000ULL | (quietLimit << 4) | flags(*this));
}
Hash ObservationHash(const Observation& o) {
  Hash h = o.config.key();
  detail::combine(h, int(o.turn) | (int(o.viewer) << 1) | ((notice(o.check) + 1) << 2) |
                         (int(o.result.reason) << 4) | ((status(o.result) + 1) << 8));
  detail::combine(h, o.quiet);
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto& p = o.pieces[i];
    h ^= Mix(1 + i + Pieces * ((p.square + 1) + (Squares + 1) * (code(p) + 1)));
  }
  for (const auto& m : o.moves) detail::combine(h, detail::eventCode(m));
  return h;
}
FullGameState detail::refereeProjection(const Observation& o) {
  FullGameState base;
  base.config = o.config;
  base.turn = o.turn;
  base.quiet = o.quiet;
  base.result = o.result;
  base.moves = o.moves;
  base.board = o.board;
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto& p = o.pieces[i];
    base.pieces[i] = {p.square, p.visibleType.value_or(jieqi::Empty), bool(p.visibleType)};
  }
  for (const auto& m : o.moves)
    if (m.capturedHidden) base.pieces[m.captured].revealed = false;
  base.open =
      std::all_of(base.pieces.begin(), base.pieces.end(), [](const Piece& p) { return p.revealed; }) &&
      std::none_of(o.moves.begin(), o.moves.end(), [](const Event& e) { return e.revealed; });
  auto projected = detail::projection(o);
  base.check = projected.check;
  // If the UI suppresses check indicators, the reversible suffix is still fully
  // knowable from public geometry. Rebuild it for long-check adjudication.
  if (!o.config.announceCheck) {
    int kings[] = {o.pieces[15].square, o.pieces[31].square};
    for (auto it = base.moves.rbegin(); it != base.moves.rend(); ++it) {
      it->check = detail::attacked(projected.board, Other(Side(it->mover)), kings[!Red(Side(it->mover))]);
      if (it->irreversible()) break;
      if (General(it->mover)) kings[Red(Side(it->mover))] = it->action.from;
      projected.board[it->action.from] = std::exchange(projected.board[it->action.to], jieqi::Piece{});
    }
  }
  return base;
}
void ValidateObservation(const Observation& o) {
  o.config.key();
  require(valid(o.viewer) && valid(o.turn), "Invalid viewer or turn");
  require(o.quiet >= 0 && o.quiet <= o.config.quietLimit && o.moves.size() <= 31u * o.config.quietLimit,
          "Invalid move counters");
  require(o.check.has_value() == o.config.announceCheck, "Invalid check visibility");
  const auto reason = o.result.reason;
  require(reason <= Reason::Agreement && (!o.result.winner || valid(*o.result.winner)) &&
              ((reason >= Reason::MissingKing && reason <= Reason::Perpetual) || reason == Reason::Resign) ==
                  o.result.winner.has_value(),
          "Inconsistent winner");
  if (reason == Reason::Resign || reason == Reason::Mate || reason == Reason::Stalemate)
    require(o.result.winner == Other(o.turn), "Incorrect winning side");
  if (reason == Reason::QuietLimit) require(o.quiet == o.config.quietLimit, "Incorrect no-capture result");
  if (!o.result) require(o.quiet < o.config.quietLimit, "Expired quiet clock");
  std::array<Inventory, 2> left{Stock, Stock};
  Cells cells;
  cells.fill(None);
  std::array<bool, Pieces> faceUp{};
  for (PieceId i = 0; i < Pieces; ++i) {
    const auto& p = o.pieces[i];
    require(p.square == -1 || OnBoard(p.square), "Invalid square");
    if (General(i)) {
      require(p.visibleType == jieqi::King && (p.alive() || reason == Reason::MissingKing),
              "Invalid general");
      if (p.alive())
        require(
            p.square % 9 >= 3 && p.square % 9 <= 5 && (Red(Side(i)) ? p.square / 9 >= 7 : p.square / 9 <= 2),
            "General outside palace");
    } else if (p.visibleType) {
      require(*p.visibleType < jieqi::King && --left[Red(Side(i))][*p.visibleType] >= 0,
              "Inventory exceeded");
    } else if (p.alive()) {
      require(p.square == Start(Side(i), i % 16), "Invalid covered slot");
    } else
      require(Side(i) == o.viewer && !o.result, "Missing captured face");
    if (p.alive()) {
      require(cells[p.square] == None, "Duplicate square");
      cells[p.square] = i;
    }
    faceUp[i] = p.visibleType.has_value();
  }
  require(cells == o.board, "Occupancy mismatch");
  const auto projected = detail::projection(o);
  auto board = projected.board;
  int kings[] = {o.pieces[15].square, o.pieces[31].square};
  auto mover = Other(o.turn);
  int suffix = 0;
  bool captureSeen = false;
  for (auto it = o.moves.rbegin(); it != o.moves.rend(); ++it) {
    const auto& e = *it;
    const auto a = e.action;
    require(e.mover < Pieces && OnBoard(a.from) && OnBoard(a.to) && a.from != a.to &&
                e.check.has_value() == o.config.announceCheck && cells[a.to] == e.mover &&
                cells[a.from] == None && Side(e.mover) == mover && faceUp[e.mover],
            "Invalid observation history");
    // Reconstruct the previous public board. A hidden victim's identity is
    // neither required nor consulted to verify move geometry or check notices.
    require(!detail::attacked(board, mover, kings[Red(mover)]), "History leaves own king in check");
    if (e.check)
      require(*e.check == detail::attacked(board, Other(mover), kings[!Red(mover)]), "Invalid check history");
    if (e.revealed) {
      require(!General(e.mover) && a.from == Start(mover, e.mover % 16), "Invalid reveal history");
      faceUp[e.mover] = false;
    }
    if (e.captured != None) {
      captureSeen = true;
      require(e.captured < Pieces && !General(e.captured) && Side(e.captured) != mover &&
                  !o.pieces[e.captured].alive() &&
                  std::find(cells.begin(), cells.end(), e.captured) == cells.end(),
              "Invalid capture history");
      if (e.capturedHidden) require(a.to == Start(Other(mover), e.captured % 16), "Moved covered victim");
      const bool known = !e.capturedHidden || o.viewer == mover || o.result;
      require(o.pieces[e.captured].visibleType.has_value() == known, "Invalid private capture");
      faceUp[e.captured] = !e.capturedHidden;
    } else {
      require(!e.capturedHidden, "Missing captured slot");
      if (!captureSeen) ++suffix;
    }
    board[a.from] = detail::movement(o.config, e.mover, *o.pieces[e.mover].visibleType, e.revealed);
    board[a.to] = e.captured == None
                      ? jieqi::Piece{}
                      : detail::movement(o.config, e.captured,
                                         o.pieces[e.captured].visibleType.value_or(Origin(e.captured)),
                                         e.capturedHidden);
    if (General(e.mover)) {
      kings[Red(mover)] = a.from;
      require(a.from % 9 >= 3 && a.from % 9 <= 5 && (Red(mover) ? a.from / 9 >= 7 : a.from / 9 <= 2),
              "King left palace");
    }
    require(jieqi::reaches(board, board[a.from], a.from, a.to), "Invalid historical move geometry");
    cells[a.from] = e.mover;
    cells[a.to] = e.captured;
    mover = Other(mover);
  }
  // Standard games have a complete, all-covered or all-open initial deal.
  // Composed positions may instead start with captured pieces and a prior clock.
  bool standard = true;
  for (PieceId i = 0; i < Pieces; ++i) {
    const int at = General(i) ? (Red(Side(i)) ? 85 : 4) : Start(Side(i), i % 16);
    if (cells[at] != i) standard = false;
    if (!o.pieces[i].alive() && !o.pieces[i].visibleType)
      require(cells[at] == i, "Missing private capture history");
  }
  if (standard) {
    require(mover == Color::Black, "Expected red first");
    require(!detail::attacked(board, Color::Black, 4) && !detail::attacked(board, Color::Red, 85),
            "Invalid starting check");
    for (PieceId i = 0; i < Pieces; ++i)
      if (!General(i)) require(faceUp[i] == faceUp[0], "Inconsistent starting faces");
  }
  require((captureSeen || standard) ? o.quiet == suffix : o.quiet >= suffix, "Invalid quiet history");
  if (o.check)
    require(*o.check == projected.check && (o.moves.empty() || o.moves.back().check == o.check),
            "Invalid check signal");
  // Derive the result from visible geometry, including the reversible history.
  // A caller cannot bypass a terminal result by clearing the status field.
  auto state = detail::refereeProjection(o);
  state.result = {};
  const auto expected = CheckTerminal(state);
  if (reason == Reason::Resign || reason == Reason::Agreement)
    require(!expected, "Cannot end an already finished position");
  else
    require(expected.reason == reason && expected.winner == o.result.winner, "Incorrect terminal result");
}

std::string SerializeObservation(const Observation& o) {
  ValidateObservation(o);
  std::ostringstream out;
  out.imbue(std::locale::classic());
  out << "JQ2 " << flags(o.config) << ' ' << o.config.quietLimit << ' ' << int(o.viewer) << ' ' << int(o.turn)
      << ' ' << o.quiet << ' ' << int(o.result.reason) << ' ' << status(o.result) << ' ' << notice(o.check);
  for (const auto& p : o.pieces) out << ' ' << p.square << ' ' << code(p);
  out << ' ' << o.moves.size();
  for (const auto& e : o.moves)
    out << ' ' << e.action.from << ' ' << e.action.to << ' ' << int(e.mover) << ' '
        << (e.captured == None ? -1 : int(e.captured)) << ' ' << e.revealed << ' ' << e.capturedHidden << ' '
        << notice(e.check);
  return out.str();
}
Observation ParseObservation(const std::string& line) {
  require(line.size() <= 196608, "Observation too large");
  std::istringstream in(line);
  in.imbue(std::locale::classic());
  std::string tag;
  require((in >> tag) && tag == "JQ2", "Expected JQ2");
  auto read = [&](int low, int high) {
    int n;
    require((in >> n) && n >= low && n <= high, "Invalid JQ2 number");
    return n;
  };
  auto check = [&]() -> std::optional<bool> {
    const int n = read(-1, 1);
    if (n < 0) return {};
    return n != 0;
  };
  Observation o;
  const int f = read(0, 15);
  o.config = {read(1, 240), bool(f & 1), bool(f & 2), bool(f & 4), bool(f & 8)};
  o.viewer = Color(read(0, 1));
  o.turn = Color(read(0, 1));
  o.quiet = read(0, o.config.quietLimit);
  o.result.reason = Reason(read(0, int(Reason::Agreement)));
  int winner = read(-1, 1);
  if (winner >= 0) o.result.winner = Color(winner);
  o.check = check();
  for (PieceId i = 0; i < Pieces; ++i) {
    auto& p = o.pieces[i];
    p.square = read(-1, Squares - 1);
    const int k = read(-1, Kinds);
    if (k >= 0) p.visibleType = PieceType(k);
    if (p.alive()) o.board[p.square] = i;
  }
  o.moves.resize(read(0, 31 * o.config.quietLimit));
  for (auto& e : o.moves) {
    e.action = {read(0, Squares - 1), read(0, Squares - 1)};
    e.mover = PieceId(read(0, Pieces - 1));
    e.captured = PieceId(read(-1, Pieces - 1));
    e.revealed = read(0, 1);
    e.capturedHidden = read(0, 1);
    e.check = check();
  }
  in >> std::ws;
  require(in.eof(), "Trailing observation data");
  ValidateObservation(o);
  return o;
}
}  // namespace jq2
