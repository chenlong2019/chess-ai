#include "Jieqi.hpp"
#include <iostream>

// Keep both participants warm, without changing the existing one-shot CLI.
// The only input accepted here is the previous engine's filtered JQ1 request.
int main() {
  try {
    std::string line;
    while (std::getline(std::cin, line)) std::cout << jieqi::analyze(line, true) << '\n' << std::flush;
  } catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
