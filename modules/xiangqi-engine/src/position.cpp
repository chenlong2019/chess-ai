#include "xiangqi.hpp"
#include "attack_geometry.hpp"
#include "square_values.hpp"
#include <algorithm>
#include <cstdlib>
#include <stdexcept>

namespace xiangqi {
namespace {
bool inside(int x,int y) { return x>=0 && x<9 && y>=0 && y<10; }
bool palace(int x,int y,int color) { return x>=3 && x<=5 && (color ? y<=2 : y>=7); }
constexpr int directions[][2]={{1,0},{-1,0},{0,1},{0,-1}};
constexpr int diagonals[][2]={{1,1},{-1,1},{1,-1},{-1,-1}};
constexpr int horses[][2]={{-2,-1},{-2,1},{2,-1},{2,1},{-1,-2},{1,-2},{-1,2},{1,2}};
int signedValue(int p,int s) { return (side(p)?-1:1)*squareValue[p][s]; }

constexpr auto squareBits=[] {
    std::array<Bitboard,90> bits{};
    for(int s=0;s<90;++s) (s<64?bits[s].lo:bits[s].hi)=std::uint64_t{1}<<(s%64);
    return bits;
}();

void toggleOccupiedSquare(Position& pos,int square) {
    const int x=square%9,y=square/9;
    pos.ranks[y]^=1u<<x;
    pos.files[x]^=1u<<y;
}

// The same XOR delta makes and unmakes a move. A capture changes ownership of
// the target square, but leaves that square occupied in its rank and file.
void toggleMoveBits(Position& pos,Move move,int moving,int captured) {
    const Bitboard destination=squareBits[move.to];
    const Bitboard displacement=squareBits[move.from]|destination;
    pos.pieces[moving]^=displacement;
    pos.own[side(moving)]^=displacement;
    toggleOccupiedSquare(pos,move.from);
    if(captured) {
        pos.pieces[captured]^=destination;
        pos.own[side(captured)]^=destination;
    } else {
        toggleOccupiedSquare(pos,move.to);
    }
}
}
Geometry::Geometry() {
    std::uint64_t seed=0x72b51a09;
    auto next=[&]() {
        auto z=(seed+=0x9e3779b97f4a7c15ULL);
        z=(z^(z>>30))*0xbf58476d1ce4e5b9ULL;
        z=(z^(z>>27))*0x94d049bb133111ebULL;
        return z^(z>>31);
    };
    for(int s=0;s<90;++s) {
        int x=s%9,y=s/9;
        for(int d=0;d<4;++d) {
            auto [dx,dy]=directions[d];
            for(int a=x+dx,b=y+dy;inside(a,b);a+=dx,b+=dy) rays[s][d].push_back(b*9+a);
        }
        for(int p=0;p<15;++p) {
            keys[s][p]=next();
            int k=kind(p), c=side(p);
            auto add=[&](int dx,int dy) {
                int a=x+dx,b=y+dy;
                if(!inside(a,b) || ((k==4||k==5)&&!palace(a,b,c)) || (k==3 && (c?b>4:b<5))) return;
                steps[p][s].push_back({9*b+a,k==2||k==3?s+9*(dy/2)+dx/2:-1});
            };
            if(k==2) for(const auto& [dx,dy]:horses) add(dx,dy);
            if(k==3||k==4) for(const auto& [dx,dy]:diagonals) add(dx*(k==3?2:1),dy*(k==3?2:1));
            if(k==5) for(const auto& [dx,dy]:directions) add(dx,dy);
            if(k==7) {
                add(0,c?1:-1);
                if(c?y>=5:y<=4) { add(-1,0); add(1,0); }
            }
        }
    }
    turnKey=next();
}
const Geometry& geometry() { static const Geometry g; return g; }
std::string Move::code() const {
    if(from<0) return "none";
    return std::to_string(from%9)+std::to_string(from/9)+std::to_string(to%9)+std::to_string(to/9);
}
Position Position::parse(const std::string& board,int color) {
    if(board.size()!=99 || (color!=0 && color!=1)) throw std::invalid_argument("invalid board or turn");
    Position pos;
    pos.turn=color;
    pos.hash=color?0:geometry().turnKey;
    for(int s=0;s<90;++s) {
        int i=s+s/9;
        if(s && s%9==0 && board[i-1]!='/') throw std::invalid_argument("invalid rank");
        char ch=board[i];
        int p= ch>='0'&&ch<='9'?ch-'0':ch>='a'&&ch<='e'?10+ch-'a':-1;
        if(p<0) throw std::invalid_argument("invalid piece");
        if(!p) continue;
        pos.cells[s]=p;
        pos.attackingPieces+=attackingPiece(p);
        pos.hash^=geometry().keys[s][p];
        pos.pieces[p]|=squareBits[s];
        pos.own[side(p)]|=squareBits[s];
        toggleOccupiedSquare(pos,s);
        if(kind(p)==5) {
            if(pos.king[side(p)]>=0 || !palace(s%9,s/9,side(p))) throw std::invalid_argument("invalid king");
            pos.king[side(p)]=s;
        }
        pos.base+=signedValue(p,s);
    }
    if(pos.king[0]<0 || pos.king[1]<0) throw std::invalid_argument("missing king");
    return pos;
}
int Position::make(Move m) {
    int p=cells[m.from], cap=cells[m.to];
    toggleMoveBits(*this,m,p,cap);
    const auto& g=geometry();
    hash^=g.keys[m.from][p]^g.keys[m.to][p]^g.turnKey;
    if(cap) {
        hash^=g.keys[m.to][cap];
        attackingPieces-=attackingPiece(cap);
    }
    base+=signedValue(p,m.to)-signedValue(p,m.from)-signedValue(cap,m.to);
    cells[m.from]=0; cells[m.to]=p;
    if(kind(p)==5) king[turn]=m.to;
    turn^=1;
    return cap;
}
void Position::undo(Move m,int cap) {
    int p=cells[m.to];
    toggleMoveBits(*this,m,p,cap);
    turn^=1;
    const auto& g=geometry();
    hash^=g.keys[m.from][p]^g.keys[m.to][p]^g.turnKey;
    if(cap) {
        hash^=g.keys[m.to][cap];
        attackingPieces+=attackingPiece(cap);
    }
    base-=signedValue(p,m.to)-signedValue(p,m.from)-signedValue(cap,m.to);
    cells[m.from]=p; cells[m.to]=cap;
    if(kind(p)==5) king[turn]=m.from;
}
namespace {
template<bool kingTarget,bool afterMove>
bool squareAttacked(const Position& pos,int s,int enemy,Move m={}) {
    const int x=s%9,y=s/9,offset=7*enemy;
    unsigned rank=pos.ranks[y], file=pos.files[x];
    if constexpr(afterMove) {
        if(m.from/9==y) rank&=~(1u<<(m.from%9));
        if(m.from%9==x) file&=~(1u<<(m.from/9));
        if(m.to/9==y) rank|=1u<<(m.to%9);
        if(m.to%9==x) file|=1u<<(m.to/9);
    }
    const auto reach=attack::lineReach(s,rank,file);
    if constexpr(kingTarget) {
        const int other=pos.king[enemy];
        if(other%9==x && reach.direct.has(other)) return true;
    }
    auto attackers=(reach.direct & pos.pieces[offset+1]) | (reach.beyond & pos.pieces[offset+6])
                  | (attack::pawnSources(s,enemy) & pos.pieces[offset+7]);
    if constexpr(afterMove) attackers.reset(m.to);
    if(attackers.any()) return true;

    auto occupied=[&](int square) {
        if constexpr(afterMove) {
            if(square==m.to) return true;
            if(square==m.from) return false;
        }
        return pos.cells[square]!=0;
    };
    auto horses=attack::horseSources(s) & pos.pieces[offset+2];
    if constexpr(afterMove) horses.reset(m.to);
    while(horses.any()) {
        const int h=horses.pop();
        const int leg=h+9*((y-h/9)/2)+(x-h%9)/2;
        if(!occupied(leg)) return true;
    }
    if constexpr(!kingTarget) {
        // Advisors, elephants and the general use reversible steps within
        // their own half or palace. Only the elephant eye can be obstructed.
        for(int k:{3,4,5}) {
            if(k==3 ? (enemy?y>4:y<5) : !palace(x,y,enemy)) continue;
            const int defender=k+offset;
            for(auto step:geometry().steps[defender][s])
                if(pos.cells[step.to]==defender && (step.block<0 || !occupied(step.block))) return true;
        }
    }
    return false;
}
}
bool Position::check(int color) const {
    return squareAttacked<true,false>(*this,king[color],1-color);
}
bool Position::captureTargetDefended(Move m) const {
    return squareAttacked<false,true>(*this,m.to,1-turn,m);
}
namespace {
// Enumerate the ascending ray followed by the descending ray, each nearest
// square first. This is also the historical tie-break for equal search scores.
struct BitIndices {
    std::uint8_t lowest[1024]{}, highest[1024]{};
    constexpr BitIndices() {
        for(unsigned i=1;i<1024;++i) {
            lowest[i]=i&1u?0:lowest[i>>1]+1;
            highest[i]=i>1?highest[i>>1]+1:0;
        }
    }
};
constexpr BitIndices bitIndices;

template<class Visitor>
bool visitLine(unsigned targets,int index,int base,int step,Visitor&& visit) {
    const unsigned lowerMask=(1u<<index)-1;
    for(unsigned upper=targets & ~lowerMask;upper;upper&=upper-1)
        if(visit(base+step*bitIndices.lowest[upper])) return true;
    for(unsigned lower=targets & lowerMask;lower;) {
        const int bit=bitIndices.highest[lower];
        if(visit(base+step*bit)) return true;
        lower^=1u<<bit;
    }
    return false;
}

template<class Visitor>
bool visitLegal(const Position& pos,bool capturesOnly,bool inCheck,Visitor visit) {
    const int turn=pos.turn;
    const int king=pos.king[turn], kx=king%9, ky=king/9;
    const auto& g=geometry();
    auto targets=capturesOnly ? pos.own[1-turn] : ~pos.own[turn];
    targets.reset(pos.king[1-turn]);
    auto sources=pos.own[turn];
    while(sources.any()) {
        const int s=sources.pop(), p=pos.cells[s], k=kind(p);
        // Emptying a square can expose a rook, cannon, flying general or horse leg.
        const int dx=std::abs(s%9-kx), dy=std::abs(s/9-ky);
        const bool sensitive=inCheck || !dx || !dy || (dx==1 && dy==1);
        auto add=[&](int to) {
            Move m{s,to};
            // A capture leaves its target occupied. A quiet move onto a king
            // ray could instead supply a new cannon screen.
            if(!sensitive && (pos.cells[to] || (to%9!=kx && to/9!=ky))) return visit(m);
            return !squareAttacked<true,true>(pos,s==king?to:king,1-turn,m) && visit(m);
        };
        if(k==1 || k==6) {
            const int x=s%9,y=s/9;
            const unsigned rank=pos.ranks[y],file=pos.files[x];
            const auto reach=attack::linePatterns(s,rank,file);
            auto lineTargets=[&](attack::LinePattern line,unsigned occupied) {
                return ((k==6?line.beyond:line.direct)&occupied) |
                       (capturesOnly?0u:line.direct & ~occupied);
            };
            auto trySquare=[&](int to) { return targets.has(to) && add(to); };
            if(visitLine(lineTargets(reach.rank,rank),x,9*y,1,trySquare) ||
               visitLine(lineTargets(reach.file,file),y,x,9,trySquare)) return true;
        } else {
            const auto steps=attack::stepAttacks(pos,s) & targets;
            if(steps.any()) for(auto st:g.steps[p][s])
                if(steps.has(st.to) && add(st.to)) return true;
        }
    }
    return false;
}
}
Move Position::firstLegalMove(bool inCheck) const {
    Move first;
    visitLegal(*this,false,inCheck,[&](Move m){ first=m; return true; });
    return first;
}
// Validate a single hash move using the same reach tables and post-move
// king safety as the full generator. Repetition is still checked in visit().
bool Position::isLegal(Move m) const {
    if(unsigned(m.from)>=90 || unsigned(m.to)>=90 || !own[turn].has(m.from) ||
       own[turn].has(m.to) || m.to==king[1-turn]) return false;
    const int k=kind(cells[m.from]);
    if(k==1 || k==6) {
        const auto reach=attack::lineReach(m.from,ranks[m.from/9],files[m.from%9]);
        if(!(k==6 && cells[m.to]?reach.beyond:reach.direct).has(m.to)) return false;
    } else if(!attack::stepAttacks(*this,m.from).has(m.to)) return false;
    return !squareAttacked<true,true>(*this,k==5?m.to:king[turn],1-turn,m);
}
bool Position::hasLegalMove() const {
    // With unknown check status, verify the witness directly.
    return hasLegalMove(true);
}
bool Position::hasLegalMove(bool inCheck) const {
    if(!inCheck) {
        // A pawn away from its own general's lines and horse legs can move
        // straight ahead without exposing check or adding a cannon screen.
        static constexpr auto safeSources=[] {
            std::array<std::array<Bitboard,90>,2> masks{};
            for(int side=0;side<2;++side) for(int general=0;general<90;++general) {
                if(general%9<3 || general%9>5 || (side ? general/9>2 : general/9<7)) continue;
                for(int from=0;from<90;++from) {
                    const int x=from%9,y=from/9;
                    const int dx=x-general%9,dy=y-general/9;
                    const int nextRank=y+(side?1:-1);
                    if(nextRank<0 || nextRank>=10 || !dx || !dy || nextRank==general/9 ||
                       ((dx==1 || dx==-1) && (dy==1 || dy==-1))) continue;
                    auto& mask=masks[side][general];
                    (from<64?mask.lo:mask.hi)|=std::uint64_t{1}<<(from%64);
                }
            }
            return masks;
        }();
        auto pawns=pieces[7+7*turn]&safeSources[turn][king[turn]];
        while(pawns.any()) {
            const int to=pawns.pop()+(turn?9:-9);
            if(!own[turn].has(to) && to!=king[1-turn]) return true;
        }
    }
    // A single legal move is sufficient.
    return visitLegal(*this,false,inCheck,[](Move){return true;});
}
void Position::legal(std::vector<Move>& out,bool capturesOnly) const {
    legal(out,capturesOnly,check(turn));
}
void Position::legal(std::vector<Move>& out,bool capturesOnly,bool inCheck) const {
    out.clear();
    visitLegal(*this,capturesOnly,inCheck,[&](Move m){out.push_back(m); return false;});
}
bool Position::hasLegalCaptureTo(int target,bool inCheck) const {
    return visitLegal(*this,true,inCheck,[&](Move m){return m.to==target;});
}
void Position::legalCapturesTo(std::vector<Move>& out,int target) const {
    out.clear();
    if(unsigned(target)>=90 || !own[1-turn].has(target) || target==king[1-turn]) return;
    // SEE asks about a single occupied square. Look out from that square and
    // check the few possible sources in the same order as full generation.
    const auto* us=pieces.data()+7*turn;
    const auto reach=attack::lineReach(target,ranks[target/9],files[target%9]);
    const auto sources=(reach.direct & us[1]) | (reach.beyond & us[6]) |
        (attack::horseSources(target) & us[2]) | (attack::pawnSources(target,turn) & us[7]) |
        (attack::palaceSources(target) & (us[3]|us[4]|us[5]));
    sources.forEach([&](int from) {
        const Move move{from,target};
        if(isLegal(move)) out.push_back(move);
    });
}
std::vector<Move> Position::legal(bool capturesOnly) const {
    std::vector<Move> out;
    out.reserve(48);
    legal(out,capturesOnly);
    return out;
}
std::uint64_t perft(Position& p,int depth) {
    if(!depth) return 1;
    auto moves=p.legal();
    if(depth==1) return moves.size();
    std::uint64_t sum=0;
    for(Move m:moves) { int cap=p.make(m); sum+=perft(p,depth-1); p.undo(m,cap); }
    return sum;
}
}

