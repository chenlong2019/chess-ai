#pragma once
#include <cstddef>
#include <cstdint>

namespace xiangqi {
// Content identity for the process-local TT. Files may be reloaded at the same path.
inline std::uint64_t evalFingerprint(const void* data, std::size_t size) {
    const auto* bytes = static_cast<const unsigned char*>(data);
    std::uint64_t hash = 14695981039346656037ULL; // FNV-1a, 64-bit.
    for (std::size_t i = 0; i < size; ++i)
        hash = (hash ^ bytes[i]) * 1099511628211ULL;
    return hash;
}
}
