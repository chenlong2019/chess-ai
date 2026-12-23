#include "test.hpp"
#include "JQ2Core.hpp"
#include "jieqiv2/report.hpp"

int main() {
  using namespace test;
  try {
    const auto game = CreateInitialState({}, 158911);
    const auto line = view(game, R);
    for (const std::string profile : {"basic", "static", "tactical"}) {
      const auto result = jieqi::analyzeV2(line, profile, 50, {});
      CHECK(result.find("\"engine\":\"jieqiv2\"") != std::string::npos);
      CHECK(result.find("\"profile\":\"" + profile + "\"") != std::string::npos);
      CHECK(result.find("\"best\":{\"from\":") != std::string::npos);
      CHECK(result.find("\"candidates\":[{") != std::string::npos);
      CHECK(result.find("\"cancelled\":false") != std::string::npos);
      int polls = 0;
      CHECK(jieqi::analyzeV2(line, profile, 1000, [&] { return ++polls == 5; }) == "null");
      CHECK(polls == 5);
    }
    CHECK(jieqi::analyzeV2(line, "basic", 1001, {}) == "null");
    CHECK(jieqi::analyzeV2(line, "static", 0, {}) == "null");
    CHECK(jieqi::analyzeV2("", "tactical", 200, [] { return true; }) == "null");
    rejects([&] { jieqi::analyzeV2(line, "unknown", 200, {}); });
    rejects([&] { jieqi::analyzeV2("JQ1", "basic", 200, {}); });
    rejects([&] { jieqi::analyzeV2(view(game, B), "basic", 200, {}); });
  } catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
