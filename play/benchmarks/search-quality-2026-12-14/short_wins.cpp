// Exhaustive, bounded wins on fresh diagrams, including stalemate. A diagram
// with the same player to move needs at least four plies to recur. A third
// occurrence and a 60-ply draw are both impossible within this horizon.
#include "xiangqi.hpp"
#include <array>
#include <iostream>
#include <stdexcept>

using namespace xiangqi;
namespace {
constexpr int horizon=7;
std::array<std::vector<Move>,horizon+1> stack;
struct Memo {
    std::uint64_t key=0;
    int remaining=-1, turn=-1;
    bool win=false;
    decltype(Position::cells) cells{};
};
std::array<Memo,1<<17> cache;

// Odd remaining depths belong to the attacker. Any winning continuation
// suffices on their turn. Every legal defense has to lose on the other turn.
bool win(Position& p,int remaining) {
    const bool attacker=remaining%2;
    if(!remaining || !p.attackingPieces) return !attacker && !p.hasLegalMove();
    auto& slot=cache[p.hash&(cache.size()-1)];
    if(slot.key==p.hash && slot.turn==p.turn && slot.remaining==remaining && slot.cells==p.cells)
        return slot.win;
    auto& moves=stack[remaining];
    p.legal(moves,false);
    bool outcome=!attacker;
    for(Move move:moves) {
        const int captured=p.make(move);
        const bool succeeds=win(p,remaining-1);
        p.undo(move,captured);
        if(succeeds==attacker) {
            outcome=attacker;
            break;
        }
    }
    slot={p.hash,remaining,p.turn,outcome,p.cells};
    return outcome;
}
}

int main() {
    for(auto& v:stack) v.reserve(64);
    std::string id,board;
    int turn;
    while(std::cin>>id>>turn>>board) {
        Position p=Position::parse(board,turn);
        const auto moves=p.legal();
        if(p.check(1-turn) || !p.attackingPieces || moves.size()<2) {
            std::cout<<id<<" 0\n";
            continue;
        }
        std::cout<<id<<' '<<moves.size();
        for(Move move:moves) {
            const int captured=p.make(move);
            for(int depth=1;depth<=horizon;depth+=2) {
                if(win(p,depth-1)) {
                    std::cout<<' '<<move.code()<<','<<depth;
                    break;
                }
            }
            p.undo(move,captured);
        }
        std::cout<<'\n';
    }
}
