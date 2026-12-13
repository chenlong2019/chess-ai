#pragma once
#include "xiangqi.hpp"
namespace xiangqi::attack {
using Squares = Bitboard;

struct Reach { Squares direct, beyond; };
struct Dependencies { Squares line, horseLeg, elephantEye; };
struct LinePattern { std::uint16_t direct=0,beyond=0; };

namespace detail {
template<int Length>
struct LineTable {
    std::array<std::array<LinePattern,1<<Length>,Length> at{};

    LineTable() {
        for(int source=0;source<Length;++source) {
            for(int occupied=0;occupied<(1<<Length);++occupied) {
                auto& pattern=at[source][occupied];
                for(int delta:{-1,1}) {
                    int blockers=0;
                    for(int t=source+delta;t>=0 && t<Length;t+=delta) {
                        const unsigned bit=1u<<t;
                        (blockers?pattern.beyond:pattern.direct)|=bit;
                        if((occupied&bit) && ++blockers==2) break;
                    }
                }
            }
        }
    }
};

// Horse legs and elephant eyes each have at most four distinct blockers.
// At board edges, unused blocker slots point at the origin; their mask bits
// are ignored when filling the table.
struct Leaper {
    std::array<std::uint8_t,4> blockers{};
    std::array<Squares,16> steps{};

    void build(int source,const std::vector<Step>& moves) {
        blockers.fill(static_cast<std::uint8_t>(source));
        int size=0;
        for(auto move:moves) {
            int i=0;
            while(i<size && blockers[i]!=move.block) ++i;
            if(i==size) blockers[size++]=static_cast<std::uint8_t>(move.block);
            for(unsigned occupied=0;occupied<16;++occupied)
                if(!(occupied&(1u<<i))) steps[occupied].set(move.to);
        }
    }
    Squares attacks(const Position& pos) const {
        const unsigned mask=unsigned(pos.cells[blockers[0]]!=0) |
            (unsigned(pos.cells[blockers[1]]!=0)<<1) |
            (unsigned(pos.cells[blockers[2]]!=0)<<2) |
            (unsigned(pos.cells[blockers[3]]!=0)<<3);
        return steps[mask];
    }
};

struct Tables {
    LineTable<9> ranks;
    LineTable<10> files;
    std::array<std::array<Squares,1024>,9> fileSquares{};
    std::array<Dependencies,90> affected{};
    std::array<std::array<Squares,90>,15> unblockedSteps{};
    std::array<std::array<Leaper,90>,3> leapers{};
    std::array<Squares,90> horseSources{}, palaceSources{};
    std::array<std::array<Squares,90>,2> pawnSources{};

    Tables() {
        for(int x=0;x<9;++x)
            for(unsigned pattern=1;pattern<1024;++pattern) {
                auto bits=fileSquares[x][pattern>>1];
                // Move the shorter pattern down one rank, carrying across bit 63.
                bits={bits.lo<<9,(bits.hi<<9)|(bits.lo>>55)};
                if(pattern&1u) bits.set(x);
                fileSquares[x][pattern]=bits;
            }
        const auto& g=geometry();
        for(int s=0;s<90;++s) {
            leapers[0][s].build(s,g.steps[2][s]);
            leapers[1][s].build(s,g.steps[3][s]);
            leapers[2][s].build(s,g.steps[10][s]);
            for(const auto& ray:g.rays[s])
                for(int to:ray) affected[s].line.set(to);
            for(int p=1;p<=14;++p) {
                for(const auto& step:g.steps[p][s]) {
                    if(p==2) horseSources[step.to].set(s);
                    if(kind(p)>=3 && kind(p)<=5) palaceSources[step.to].set(s);
                    if(kind(p)==7) pawnSources[side(p)][step.to].set(s);
                    if(step.block<0) unblockedSteps[p][s].set(step.to);
                    else if(kind(p)==2) affected[step.block].horseLeg.set(s);
                    else if(kind(p)==3) affected[step.block].elephantEye.set(s);
                }
            }
        }
    }
};

inline const Tables& tables() {
    static const Tables value;
    return value;
}

inline Squares rankSquares(unsigned pattern,int y) {
    const int shift=y*9;
    if(shift>=64) return {0,std::uint64_t{pattern}<<(shift-64)};
    if(y==7) return {std::uint64_t{pattern}<<63,pattern>>1};
    return {std::uint64_t{pattern}<<shift,0};
}
}

struct LinePatterns { LinePattern rank, file; };
inline LinePatterns linePatterns(int s,unsigned rankOccupancy,unsigned fileOccupancy) {
    const auto& t=detail::tables();
    return {t.ranks.at[s%9][rankOccupancy],t.files.at[s/9][fileOccupancy]};
}

// Input masks have file x in bit x of the rank, rank y in bit y of the file.
// Each reach includes its endpoint, even when occupied. The origin is excluded.
inline Reach lineReach(int s,unsigned rankOccupancy,unsigned fileOccupancy) {
    const auto& t=detail::tables();
    const int x=s%9,y=s/9;
    const auto rank=t.ranks.at[x][rankOccupancy];
    const auto file=t.files.at[y][fileOccupancy];
    return {detail::rankSquares(rank.direct,y)|t.fileSquares[x][file.direct],
            detail::rankSquares(rank.beyond,y)|t.fileSquares[x][file.beyond]};
}

inline const Dependencies& dependencies(int s) { return detail::tables().affected[s]; }
inline Squares palaceSources(int s) { return detail::tables().palaceSources[s]; }
inline Squares horseSources(int s) { return detail::tables().horseSources[s]; }
inline Squares pawnSources(int s,int side) { return detail::tables().pawnSources[side][s]; }

// Flying-general contact is target-dependent and is handled by the evaluator.
inline Squares stepAttacks(const Position& pos,int s) {
    const int p=pos.cells[s],k=kind(p);
    if(k!=2 && k!=3) return detail::tables().unblockedSteps[p][s];
    return detail::tables().leapers[k==2?0:1+side(p)][s].attacks(pos);
}
}
