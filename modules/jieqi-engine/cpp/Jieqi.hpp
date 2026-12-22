#pragma once
#include <functional>
#include <string>

namespace jieqi {
// JQ1 request in, JSON out. The short response is a single move or null.
// The caller owns the game and validates that move before exposing a piece.
using Cancelled = std::function<bool()>;
std::string analyze(const std::string& input, bool detailed = false, const Cancelled& cancelled = {});
}  // namespace jieqi
