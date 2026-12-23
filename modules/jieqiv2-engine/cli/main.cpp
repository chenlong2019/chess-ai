#include "jieqiv2/report.hpp"
#include "jieqiv2/referee.hpp"
#include <charconv>
#include <cmath>
#include <iostream>
#include <stdexcept>
#include <string_view>

namespace {
using namespace jq2;
template <class T>
T integer(std::string_view text) {
  T n{};
  const char* end = text.data() + text.size();
  const auto parsed = std::from_chars(text.data(), end, n);
  if (parsed.ec != std::errc{} || parsed.ptr != end) throw std::invalid_argument("Expected integer");
  return n;
}
double decimal(const std::string& text) {
  std::size_t used = 0;
  const double v = std::stod(text, &used);
  if (used != text.size() || !std::isfinite(v)) throw std::invalid_argument("Expected finite number");
  return v;
}
}  // namespace
int main(int argc, char** argv) {
  using namespace jq2;
  try {
    SearchConfig c;
    bool analyze = false, batch = false, opening = false, ms = false;
    for (int i = 1; i < argc; ++i) {
      const std::string_view opt = argv[i];
      auto value = [&]() {
        if (++i >= argc) throw std::invalid_argument("Missing option value");
        return argv[i];
      };
      if (opt == "--analyze")
        analyze = true;
      else if (opt == "--batch")
        batch = true;
      else if (opt == "--opening")
        opening = true;
      else if (opt == "--profile")
        SetProfile(c, value());
      else if (opt == "--basic")
        c.policy = Policy::Basic;
      else if (opt == "--ms") {
        ms = true;
        c.timeMs = integer<int>(value());
      } else if (opt == "--iterations")
        c.iterations = integer<int>(value());
      else if (opt == "--seed")
        c.seed = integer<Hash>(value());
      else if (opt == "--local-depth")
        c.localDepth = integer<int>(value());
      else if (opt == "--quiescence")
        c.quiescence = integer<int>(value());
      else if (opt == "--tree-depth")
        c.maxTreeDepth = integer<int>(value());
      else if (opt == "--max-nodes")
        c.maxNodes = integer<int>(value());
      else if (opt == "--prior-weight")
        c.priorWeight = decimal(value());
      else if (opt == "--risk")
        c.risk = decimal(value());
      else if (opt == "--exploration")
        c.exploration = decimal(value());
      else if (opt == "--help") {
        std::cout << "jieqiv2-ai [--opening | --batch] [--analyze] [--profile basic|static|tactical] [--basic] [--ms 1000] [--iterations N] "
                     "[--seed N]\n"
                  << "  [--tree-depth 16] [--max-nodes 4096] [--local-depth 1] [--quiescence 2] [--risk 0] "
                     "[--prior-weight 8] [--exploration 0.30]\n"
                  << "Reads a JQ2 observation on stdin. --batch emits one compact report per line.\n";
        return 0;
      } else
        throw std::invalid_argument("Unknown option");
    }
    if (c.iterations > 0 && !ms) c.timeMs = 0;
    auto run = [&](const Observation& o) {
      auto r = GetBestAction(o, BuildBelief(o), c);
      if (analyze || batch)
        WriteReport(std::cout, r, c, analyze);
      else
        WriteMove(std::cout, r.best);
      std::cout << '\n' << std::flush;
    };
    if (opening) {
      if (batch) throw std::invalid_argument("Choose --batch or --opening");
      run(BuildObservation(CreateInitialState({}, 0), Color::Red));
    } else {
      std::string line;
      if (!std::getline(std::cin, line)) throw std::invalid_argument("Expected JQ2 observation");
      do {
        run(ParseObservation(line));
      } while (batch && std::getline(std::cin, line));
    }
  } catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
