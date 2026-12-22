#include "Jieqi.hpp"
#include <iostream>
#include <string>

int main(int argc, char** argv) {
  const bool detailed = argc == 2 && std::string(argv[1]) == "--analyze";
  if (argc > 1 && !detailed) return 2;
  try {
    std::string input;
    if (!std::getline(std::cin, input)) return 2;
    std::cout << jieqi::analyze(input, detailed) << '\n';
  } catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
