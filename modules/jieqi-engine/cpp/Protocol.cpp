#include "Model.hpp"
#include <cmath>
#include <iomanip>
#include <locale>
#include <numeric>
#include <sstream>
#include <stdexcept>

namespace jieqi {
namespace {
void require(bool valid) {
  if (!valid) throw std::invalid_argument("Invalid JQ1 position");
}

Input parse(const std::string& request) {
  require(request.size() <= 16384);
  std::istringstream stream(request);
  stream.imbue(std::locale::classic());
  auto integer = [&](int low, int high) {
    int value;
    require((stream >> value) && value >= low && value <= high);
    return value;
  };
  auto red = [&] {
    std::string side;
    require((stream >> side) && (side == "red" || side == "black"));
    return side == "red";
  };
  std::string version;
  require((stream >> version) && version == "JQ1");
  Input input;
  input.timeMs = integer(0, 60000);
  input.depth = integer(1, MaxDepth);
  auto& pos = input.position;
  pos.red = red();
  pos.result = integer(0, 1) ? Draw : Playing;
  pos.quiet = integer(0, 120);
  int kings[2]{}, hidden[2]{}, pieces[2]{};
  for (auto& piece : pos.board) {
    const int code = integer(-13, 13);
    if (!code) continue;
    piece = {static_cast<Kind>((std::abs(code) - 1) % 7), code > 0, std::abs(code) > 7};
    if (piece.kind == King) ++kings[piece.red];
    if (piece.hidden) ++hidden[piece.red];
    ++pieces[piece.red];
  }
  for (int side = 0; side < 2; ++side) require(kings[side] == 1 && pieces[side] <= 16);
  for (auto bag : {&input.own, &input.enemy, &input.enemyPublic}) {
    for (int i = 0; i < 6; ++i) (*bag)[i] = integer(0, i == Pawn ? 5 : 2);
  }
  for (int i = 0; i < 6; ++i) require(input.enemy[i] <= input.enemyPublic[i]);
  auto count = [](const Counts& bag) { return std::accumulate(bag.begin(), bag.end(), 0); };
  require(count(input.own) >= hidden[pos.red] && count(input.enemy) >= hidden[!pos.red]);
  const int length = integer(0, 121);
  for (int i = 0; i < length; ++i) {
    std::string key;
    require(static_cast<bool>(stream >> key));
    const bool isRed = key.compare(0, 3, "red") == 0;
    require(isRed || key.compare(0, 5, "black") == 0);
    require(key.size() == Squares + (isRed ? 3U : 5U));
    require(key.find_first_not_of(".xXrheacpkRHEACPK", isRed ? 3 : 5) == std::string::npos);
    input.history.keys.push_back(key);
    if (i) {
      const bool mover = red();
      require(mover != isRed);
      input.history.checks.push_back({mover, integer(0, 1) != 0});
    }
  }
  stream >> std::ws;
  require(stream.eof());
  return input;
}

void writeMove(std::ostream& out, Move m) {
  if (!m) out << "null";
  else out << "{\"from\":" << m.from << ",\"to\":" << m.to << '}';
}

void writeReport(std::ostream& out, const Analysis& result) {
  constexpr const char* names[] = {"rook", "horse", "elephant", "advisor", "cannon", "pawn"};
  out << std::setprecision(16) << std::boolalpha << "{\"best\":";
  writeMove(out, result.best);
  out << ",\"score\":";
  if (result.depth) out << result.score;
  else out << "null";
  out << ",\"version\":2,\"engineVersion\":\"2.2.0\",\"fullDepth\":" << result.fullDepth
      << ",\"stats\":{\"ttHits\":" << result.ttHits << ",\"cutoffs\":" << result.cutoffs
      << ",\"chanceCuts\":" << result.chanceCuts << ",\"tacticalNodes\":" << result.tacticalNodes << '}'
      << ",\"depth\":" << result.depth << ",\"complete\":" << result.complete << ",\"nodes\":" << result.nodes
      << ",\"elapsedMs\":" << result.elapsedMs << ",\"candidates\":[";
  for (const auto& c : result.candidates) {
    if (&c != &result.candidates.front()) out << ',';
    out << "{\"from\":" << c.move.from << ",\"to\":" << c.move.to << ",\"depth\":" << c.depth << ",\"score\":" << c.score << ",\"branches\":[";
    for (const auto& b : c.branches) {
      if (&b != &c.branches.front()) out << ',';
      out << "{\"revealed\":";
      if (b.revealed == Empty) out << "null";
      else out << '"' << names[b.revealed] << '"';
      out << ",\"probability\":" << b.probability << ",\"check\":" << b.check << ",\"score\":" << b.score << ",\"reply\":";
      writeMove(out, b.reply);
      out << '}';
    }
    out << "]}";
  }
  out << "]}";
}
}  // namespace

std::string analyze(const std::string& input, bool detailed, const Cancelled& cancelled) {
  const auto result = search(parse(input), cancelled);
  if (cancelled && cancelled()) return "null";
  std::ostringstream output;
  output.imbue(std::locale::classic());
  if (detailed) writeReport(output, result);
  else writeMove(output, result.best);
  return output.str();
}
}  // namespace jieqi
