#include "test.hpp"
int main(int argc, char** argv) {
  try {
    if (argc != 2) return 2;
    const std::string name = argv[1];
    if (name == "rules")
      test::rules();
    else if (name == "information")
      test::information();
    else if (name == "probability")
      test::probability();
    else if (name == "search")
      test::search();
    else
      return 2;
    std::cout << name << " OK\n";
  } catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}
