#pragma once

#include <array>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <sstream>

namespace xiangqi::piece_profile {
using Clock = std::chrono::steady_clock;

inline Clock::time_point timestamp() {
    std::atomic_signal_fence(std::memory_order_seq_cst);
    const auto now = Clock::now();
    std::atomic_signal_fence(std::memory_order_seq_cst);
    return now;
}

struct Bucket {
    long long groups = 0;
    Clock::duration elapsed{};
};

struct Counters {
    long long evaluations = 0;
    bool sampling = false;
    // Index zero is an empty interval, measured once per sampled evaluation.
    std::array<Bucket, 8> buckets{};

    void beginEvaluation() {
        sampling = evaluations++ % 127 == 0;
        if (sampling) {
            const auto start = timestamp();
            const auto finish = timestamp();
            ++buckets[0].groups;
            buckets[0].elapsed += finish - start;
        }
    }

    ~Counters() {
        if (!evaluations) return;
        // One record per worker; each pair is group visits followed by raw ns.
        std::ostringstream line;
        line << "piece_profile " << evaluations;
        for (int kind : {0, 1, 2, 5, 6, 7}) {
            const auto& b = buckets[kind];
            const auto ns = std::chrono::duration_cast<std::chrono::nanoseconds>(b.elapsed).count();
            line << ' ' << b.groups << ' ' << ns;
        }
        line << '\n';
        std::fputs(line.str().c_str(), stderr);
    }
};

inline thread_local Counters counters;

class GroupTimer {
    const int kind;
    Clock::time_point start;
public:
    explicit GroupTimer(int k) : kind(k) {
        if (counters.sampling) start = timestamp();
    }
    ~GroupTimer() {
        if (!counters.sampling) return;
        const auto finish = timestamp();
        auto& bucket = counters.buckets[kind];
        ++bucket.groups;
        bucket.elapsed += finish - start;
    }
};
}
