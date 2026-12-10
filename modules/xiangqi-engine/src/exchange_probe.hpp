#pragma once
#include "endgame.hpp"
#include <algorithm>
#include <chrono>
#include <utility>

namespace xiangqi::detail {
// The main thread prepares the graph before starting the helpers. During
// alpha-beta search all threads only read it, even on a cache miss.
class ExchangeProbe {
    EndgameSolver solver{true}; // Apply the mobile graph size limit on all platforms.
    std::vector<std::pair<endgame_key::Key,int>> confirmed;
public:
    std::optional<int> lookup(const Position& child) const {
        const auto key=endgame_key::pack(child);
        for(const auto& entry:confirmed) if(entry.first==key) return entry.second;
        return solver.freshCaptureScore(key);
    }

    static std::unique_ptr<ExchangeProbe> prepare(const Position& root,const std::vector<Move>& legalRoot,
        const Options& options,std::chrono::steady_clock::time_point searchDeadline,std::uint64_t& attempts) {
        using Clock=std::chrono::steady_clock;
        using Ms=std::chrono::milliseconds;
        if(!options.exchangeProbe || (!options.fixedDepth && options.milliseconds<200) || (root.own[0]|root.own[1]).count()!=5) return {};
        const int budget=options.fixedDepth ? 500 : std::min(500,options.milliseconds/10);
        const auto deadline=std::min(searchDeadline,Clock::now()+Ms(budget));
        struct Seed {Position child; int victimValue;};
        std::vector<Seed> seeds;
        auto collect=[&](Position& parent,const std::vector<Move>& moves) {
            for(Move move:moves) {
                if(!parent.cells[move.to]) continue;
                const int captured=parent.make(move);
                // The main search already adjudicates positions with no attacking pieces.
                if(parent.attackingPieces) seeds.push_back({parent,value[kind(captured)]});
                parent.undo(move,captured);
            }
        };
        Position p=root;
        collect(p,legalRoot);
        if(seeds.empty() && options.quietPlies<nonCaptureLimit-1) {
            // Also cover an offered exchange when we cannot capture immediately.
            std::vector<Move> replies;
            for(Move move:legalRoot) {
                if(p.cells[move.to]) continue;
                p.make(move);
                p.legal(replies,true);
                collect(p,replies);
                p.undo(move,0);
            }
        }
        if(seeds.empty()) return {};
        std::stable_sort(seeds.begin(),seeds.end(),[](const Seed& a,const Seed& b){return a.victimValue>b.victimValue;});
        const size_t count=std::min<size_t>(2,seeds.size());
        auto result=std::make_unique<ExchangeProbe>();
        for(size_t i=0;i<count;++i) {
            if(options.cancel && options.cancel->load(std::memory_order_relaxed)) break;
            const auto& child=seeds[i].child;
            if(result->lookup(child)) continue;
            const int remaining=int(std::chrono::duration_cast<Ms>(deadline-Clock::now()).count());
            const int slice=remaining/int(count-i);
            if(slice<=0) break;
            ++attempts;
            // Every seed follows a legal capture. Its reversible history and clock are empty.
            std::vector<StepRecord> clean;
            if(auto answer=result->solver.solve(child,clean,{},slice,options.cancel))
                result->confirmed.emplace_back(endgame_key::pack(child),answer->score);
        }
        if(result->confirmed.empty()) return {};
        return result;
    }
};
}
