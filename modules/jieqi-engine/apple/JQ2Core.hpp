#pragma once
#include "../cpp/Jieqi.hpp"

namespace jieqi {
std::string analyzeV2(const std::string& observation, const std::string& profile, int timeMs,
                      const Cancelled& cancelled);
}
