#include "xiangqi.hpp"
#include "score.hpp"
#include <algorithm>
#include "endgame.hpp"
#include "endgame_key.hpp"
#include "search_history.hpp"
#include "search_tactics.hpp"
#include <chrono>
#include <thread>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
using namespace xiangqi;
void require(bool ok,const std::string& message) { if(!ok) throw std::runtime_error(message); }
void checkFlyingGeneralPins() {
    auto check=[](const char* board,int turn,Move move,bool expected,const char* description) {
        const auto position=Position::parse(board,turn);
        const auto legal=position.legal();
        require(std::find(legal.begin(),legal.end(),move)!=legal.end(),description);
        require(detail::createsFlyingGeneralPin(position,move)==expected,description);
    };
    const Move blackLeft{13,12}; // E8-D8 in ICCS notation.
    check("000000000/0000c0000/000000000/000000000/000000000/000000000/000000000/000400000/000500000/000000000",
          1,blackLeft,true,"black general pins a red advisor");
    check("000000000/000c00000/000b00000/000000000/000000000/000000000/000000000/000000000/000050000/000000000",
          0,{76,75},true,"red general pins a black advisor");
    check("000000000/0000c0000/000000000/000000000/000000000/000000000/000e00000/000400000/000500000/000000000",
          1,blackLeft,false,"two blockers keep the advisor mobile");
    check("000000000/0000c0000/000b00000/000000000/000000000/000000000/000000000/000000000/000500000/000000000",
          1,blackLeft,false,"a general pinning its own advisor gains no such threat");
    const Move blackToCentre{12,13};
    check("000000000/000c00000/000000000/000000000/000070000/000000000/000000000/000000000/000050000/000000000",
          1,blackToCentre,true,"a crossed pawn loses its horizontal moves");
    check("000000000/000c00000/000000000/000000000/000000000/000070000/000000000/000000000/000050000/000000000",
          1,blackToCentre,false,"an uncrossed pawn can already only move along its file");
}
void checkLooseRookThreats() {
    auto check=[](const char* board,int turn,Move move,bool expected,const char* description) {
        const auto pos=Position::parse(board,turn);
        const auto legal=pos.legal();
        require(std::find(legal.begin(),legal.end(),move)!=legal.end(),description);
        require(detail::newlyAttacksLooseRook(pos,move)==expected,description);
    };
    const Move blackRook{41,37}; // F5-B5 threatens the rook on B0.
    check("000000000/0000c0000/000000000/000000000/000008000/000000000/000000000/000000000/000000000/010500000",
          1,blackRook,true,"quiet rook move attacks a loose rook");
    check("080c00000/000000000/000000000/000000000/000000000/000001000/000000000/000000000/000050000/000000000",
          0,{50,46},true,"red can also threaten a loose rook");
    check("000000000/0000c0000/000000000/000000000/000008000/000000000/000000000/070000000/000000000/010500000",
          1,blackRook,false,"blocker on B2 screens the rook on B0");
    check("000000000/0000c0000/000000000/000000000/000008000/000000000/000000000/000000000/000000000/110500000",
          1,blackRook,false,"second red rook defends B0");
    check("000000000/0000c0000/000000000/080000000/000000000/000000000/000000000/000000000/000000000/010500000",
          1,{28,37},false,"sliding down the same open file adds no threat");
}
void checkPalaceCongestion() {
    const auto open=Position::parse(
        "000bc0000/000000000/0090d0000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",0);
    const auto blocked=Position::parse(
        "0000c0000/0000b0000/0090d0000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",0);
    require(detail::blockedPalaceExits(open,1)==0,"open palace center has no blocked exits");
    require(detail::blockedPalaceExits(blocked,1)==3,"center advisor must report king, cannon and horse exits");
}
void checkTranspositionPersistence() {
    auto position=Position::parse(
        "80abcba08/000000000/0d90009d0/e0e0e000e/000000e00/007200000/700070707/060000260/000000000/103454301",1);
    Options options;
    options.depth=6;
    options.milliseconds=30000;
    options.setGameplayPreset(true);
    const auto first=search(position,options);
    const auto second=search(position,options);
    require(first.best==second.best,"persistent TT changed the selected move");
    require(second.nodes*2<first.nodes,"persistent TT did not retain useful depth");
}
void checkHistoryReload() {
    auto p=Position::parse(initial,0);
    const std::vector<Move> cycle={{82,65},{1,20},{65,82},{20,1}};
    std::vector<StepRecord> line;
    detail::SearchHistory history;
    for(int lap=0;lap<2;++lap) {
        for(Move move:cycle) {
            line.push_back({p,move});
            p.make(move);
        }
        history.init(line);
        const auto signature=history.signature();
        history.init(line);
        require(history.signature()==signature,"reloading the same reversible line changed its signature");
        require(history.classify(p)==(lap==0?Repetition::none:Repetition::draw),"wrong repetition after reload");
    }
    history.init({});
    require(!history.hasDoubles() && history.signature()==0,"empty history must reset previous cycles");
}
void checkEndgameKeys(Position& p,endgame_key::Key parent,int depth,int& captures) {
    for(Move move:p.legal()) {
        const auto child=endgame_key::afterMove(parent,move,p.cells[move.from]);
        const int captured=p.make(move);
        captures+=captured!=0;
        require(child==endgame_key::pack(p),"endgame child key for "+move.code());
        if(depth>1) checkEndgameKeys(p,child,depth-1,captures);
        p.undo(move,captured);
        require(parent==endgame_key::pack(p),"restored endgame key for "+move.code());
    }
}
void requireAttackScore(const Position& p,const AttackState& attacks,const std::string& label) {
    const auto attackers=std::count_if(p.cells.begin(),p.cells.end(),[](int piece) {
        return piece==1 || piece==2 || piece==6 || piece==7 || piece==8 || piece==9 || piece==13 || piece==14;
    });
    require(attackers==p.attackingPieces,label+" incremental attacking material");
    const int expected=p.evaluate(),actual=attacks.evaluate(p);
    if(actual!=expected) throw std::runtime_error(label+" hash "+std::to_string(p.hash)+
        " incremental score "+std::to_string(actual)+" expected "+std::to_string(expected));
    const auto full=p.evalSample(),incremental=attacks.evalSample(p);
    require(full.base==expected && incremental.base==expected && full.features==incremental.features,
            label+" incremental model features");
}

void checkEvaluationEdgeCases() {
    auto check=[](const char* board,int expected,const char* description) {
        auto position=Position::parse(board,1);
        require(position.evaluate()==expected,description);
        requireAttackScore(position,AttackState(position),description);
    };
    check("0001c0000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000",
          1994,"two rooks of the same color both attack the general");
    // At phase one the blocked red pawn's -7.5 term rounds to -7.
    check("000c00000/000000000/000000000/000000000/000000000/00e000000/007000000/000000000/000000000/020050000",
          289,"negative half-point pawn term");
    const auto cannon=Position::parse("000c80000/000000000/0000e0000/000000000/107060e09/000000000/000000000/000000000/000000000/000050000",0);
    const auto sample=cannon.evalSample();
    require(sample.features[cannonRookTarget]==1 && sample.features[cannonMinorTarget]==2,
            "screened cannon threatens a defended enemy rook and an undefended enemy horse");
    requireAttackScore(cannon,AttackState(cannon),"mixed cannon targets");
}

void checkAttackLine(const char* board,const std::vector<Move>& line) {
    auto p=Position::parse(board,0);
    AttackState attacks(p);
    AttackState deferred(p);
    std::vector<int> captured(line.size());
    for(std::size_t i=0;i<line.size();++i) {
        auto moves=p.legal();
        require(std::find(moves.begin(),moves.end(),line[i])!=moves.end(),"attack line legality");
        captured[i]=p.make(line[i]);
        attacks.markChanged(line[i]);
        deferred.markChanged(line[i]);
        requireAttackScore(p,attacks,"attack line");
    }
    // Interior nodes need not be evaluated during search.
    requireAttackScore(p,deferred,"deferred attack line");
    for(std::size_t i=line.size();i>0;--i) {
        p.undo(line[i-1],captured[i-1]);
        attacks.markChanged(line[i-1]);
        deferred.markChanged(line[i-1]);
        requireAttackScore(p,attacks,"attack line undo");
    }
    requireAttackScore(p,deferred,"deferred attack line undo");
}
void checkLastAttacker() {
    // Game 27, before Red's 191st half-move: taking the last pawn draws.
    auto position=Position::parse("000b00000/00000c000/000ba0000/000000000/000000000/000000000/000000000/300000000/000000000/000e50000",0);
    const Move takePawn{85,84};
    Options options;
    options.depth=6;
    for(int threads:{1,2}) {
        options.threads=threads;
        auto result=search(position,options);
        require(result.best==takePawn && result.score==0,"game 27 can save the draw");
    }
    for(Move m:position.legal()) if(!(m==takePawn)) options.banned.push_back(m);
    options.depth=32;
    auto forced=search(position,options);
    require(forced.best==takePawn && forced.score==0 && forced.depth==1 && forced.nodes==1 && forced.proven,
            "immediate material draw needs only one child");
    std::atomic<bool> cancelled{true};
    options.cancel=&cancelled;
    require(search(position,options).score==0,"interrupted last-pawn capture still draws");

    int pawn=position.make(takePawn);
    options={};
    const auto drawn=search(position,options);
    require(position.attackingPieces==0 && drawn.best.from<0 && drawn.score==0 && !drawn.nodes && drawn.proven,
            "no attacking material at root");
    auto legal=position.legal();
    require(!legal.empty(),"game 27 still has legal moves on the board");
    options.banned=legal;
    require(search(position,options).score==-998999,"no playable move takes priority over material draw");
    bool rejected=false;
    try { replay(position,{legal.front()}); } catch(const std::invalid_argument&) { rejected=true; }
    require(rejected,"history must end at last-attacker capture");
    position.undo(takePawn,pawn);
    require(position.attackingPieces==1,"undo restores last pawn on back rank");

    // One ply earlier the last capture is only visible inside quiescence.
    auto previous=Position::parse("000b00000/00000c000/000ba0000/000000000/000000000/000000000/000000000/300000000/000e00000/000250000",1);
    options={};
    options.depth=1;
    const Move takeHorse{75,84};
    for(Move m:previous.legal()) if(!(m==takeHorse)) options.banned.push_back(m);
    auto horizon=search(previous,options);
    require(horizon.best==takeHorse && horizon.score==0,"game 27 material draw inside quiescence");
}
void checkNonCaptureClock() {
    const auto board="00000cd00/002000000/000000000/000200000/000000000/000000000/000000000/300030000/00e04e000/000450000";
    auto position=Position::parse(board,0);
    const auto legal=position.legal();
    require(legal.size()==20,"game 33 legal root moves");
    Options options;
    options.quietPlies=nonCaptureLimit-1;
    options.depth=12;
    for(Move selected:legal) {
        options.banned=legal;
        options.banned.erase(std::find(options.banned.begin(),options.banned.end(),selected));
        const auto result=search(position,options);
        require(result.best==selected && result.score==0 && result.depth==1,
                "game 33 immediate 60-ply draw after "+selected.code());
    }
    options.banned.clear();
    std::atomic<bool> cancelled{true};
    options.cancel=&cancelled;
    auto immediate=search(position,options);
    require(immediate.best.from>=0 && immediate.score==0,"interrupted clock-boundary fallback");
    options.cancel=nullptr;
    options.quietPlies=nonCaptureLimit;
    auto drawn=search(position,options);
    require(drawn.best.from<0 && drawn.score==0,"already drawn root");
    // A quiet child at clock 59 must actually play a move, even at depth zero.
    auto previous=Position::parse("0000c0d00/002000000/000000000/000200000/000000000/000000000/000000000/300030000/00e04e000/000450000",1);
    options.quietPlies=nonCaptureLimit-2;
    options.depth=1;
    for(Move m:previous.legal()) if(m.code()!="4050") options.banned.push_back(m);
    require(search(previous,options).score==0,"game 33 quiet horizon must respect draw clock");

    auto capture=Position::parse("0000c0000/000000000/000000000/000000000/800000000/000000000/700000000/000000000/600000000/000500000",0);
    options.banned.clear();
    options.quietPlies=nonCaptureLimit-1;
    for(int threads:{1,4}) {
        options.threads=threads;
        const auto result=search(capture,options);
        require(result.best.code()=="0804" && result.score>0,"a capture can avoid a clock draw");
    }
    const auto reset=replay(capture,{{72,36}},options);
    require(reset.quietPlies==0,"history capture resets clock");
    require(replay(capture,{capture.legal().front()},reset).quietPlies==1,"history updates clock after reset");
    auto mate=Position::parse("0000c0000/100000000/010000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",0);
    const auto win=search(mate,options);
    require(win.score==998998,"winning quiet move on 60th ply precedes draw");
    auto terminal=replay(mate,{win.best},options);
    require(terminal.quietPlies==nonCaptureLimit && search(mate,terminal).score==-998999,
            "no playable move takes precedence at root");
}

int main(int argc,char** argv) {
    try {
        require(argc==2,"need fixtures");
        std::ifstream in(argv[1]);
        std::string line;
        int rows=0;
        while(std::getline(in,line)) {
            std::istringstream row(line);
            std::string id,code,key;
            int turn,eval;
            require(bool(row>>id>>code>>turn>>key>>eval),"invalid fixture");
            auto p=Position::parse(code,turn);
            require(p.hash==std::stoull(key,nullptr,16),id+" hash");
            require(p.evaluate()==eval,id+" eval expected "+std::to_string(eval)+" got "+std::to_string(p.evaluate()));
            std::vector<std::string> expected,actual;
            std::string m;
            while(row>>m) expected.push_back(m);
            auto original=p;
            AttackState attacks(p);
            requireAttackScore(p,attacks,id);
            require(p.hasLegalMove()==!expected.empty(),id+" hasLegalMove");
            require(original.hash==p.hash && original.base==p.base && original.cells==p.cells &&
                    original.king==p.king && original.turn==p.turn,id+" early exit undo");
            for(auto move:p.legal()) {
                actual.push_back(move.code());
                int cap=p.make(move);
                attacks.markChanged(move);
                requireAttackScore(p,attacks,id);
                auto child=p;
                for(auto reply:p.legal()) {
                    int taken=p.make(reply);
                    attacks.markChanged(reply);
                    requireAttackScore(p,attacks,id);
                    p.undo(reply,taken);
                    attacks.markChanged(reply);
                    requireAttackScore(p,attacks,id);
                    require(child.hash==p.hash && child.base==p.base && child.cells==p.cells && child.king==p.king && child.turn==p.turn,id+" reply undo");
                }
                p.undo(move,cap);
                attacks.markChanged(move);
                requireAttackScore(p,attacks,id);
                require(original.hash==p.hash && original.base==p.base && original.cells==p.cells && original.king==p.king && original.turn==p.turn,id+" undo");
            }
            std::sort(actual.begin(),actual.end()); std::sort(expected.begin(),expected.end());
            require(expected==actual,id+" legal");
            ++rows;
        }
        require(rows>=24,"missing fixtures");
        checkLastAttacker();
        {
            // Both colours, rook captures, moves across other occupied squares
            // and successors that are reached through different move orders.
            for(int turn:{0,1}) {
                auto rooks=Position::parse("0000c0000/000000000/000000000/800000000/000000000/100000000/000000000/000000000/000000000/000500000",turn);
                int captures=0;
                checkEndgameKeys(rooks,endgame_key::pack(rooks),4,captures);
                require(captures>0,"test must exercise endgame captures");
            }
        }
        checkNonCaptureClock();
        checkFlyingGeneralPins();
        checkLooseRookThreats();
        checkPalaceCongestion();
        checkEvaluationEdgeCases();
        checkTranspositionPersistence();
        checkHistoryReload();
        {
            const Result failHigh{{9,10},-120,7,318};
            const Result shallower{{4,13},-90,6,215};
            const std::vector<detail::RootCandidate> partialWindow{{},{failHigh,detail::RootBound::lower},
                {shallower,detail::RootBound::exact},{}};
            require(detail::bestCompletedRoot(partialWindow,7).best==failHigh.best,
                    "unfinished candidates must not win a negative aspiration window");
            require(detail::bestCompletedRoot(partialWindow,8).depth==0,"no completed root at this depth");
        }
        {
            Options options;
            options.depth=20;
            const Result first{{8,7},125,1,0}, second{{75,25},104,2,0};
            options.rootVerification=false;
            require(detail::shouldPublishIteration(options,first,second,false),
                    "without verification a changed leader must publish at the completed depth");
            options.rootVerification=true;
            require(!detail::shouldPublishIteration(options,first,second,false),
                    "verification may hold an unconfirmed change of leader");
            require(detail::shouldPublishIteration(options,first,second,true),
                    "a confirmed change of leader must publish");
            options.depth=2;
            require(detail::shouldPublishIteration(options,first,second,false),
                    "an iteration at the requested depth must publish");
        }
        {
            // B raises alpha before A searches. Both report the same score,
            // but only B proved it. Iteration order still places A first.
            for(int score:{-120,100,998992}) {
                const Result a{{9,10},score,7,300}, b{{4,13},score,7,500};
                const int beta=score+1;
                const detail::RootCandidate bounded{a,detail::rootBound(score,score,beta)};
                const detail::RootCandidate exact{b,detail::rootBound(score,score-10,beta)};
                require(detail::bestCompletedRoot({bounded,exact},7).best==b.best &&
                        detail::bestCompletedRoot({exact,bounded},7).best==b.best,
                        "a tied fail-low cannot claim another root move's exact score");
                require(detail::rootBound(score,score-10,score)==detail::RootBound::lower,
                        "a fail-high at beta needs a wider root search");
            }
        }
        // Removing a cannon screen also uncovers a horse leg. The rook takes
        // the cannon and the horse recaptures; later both kings move.
        checkAttackLine("000c00000/000000000/00a000000/000000000/000000000/607008000/002000000/000000000/000000000/000050000",
                        {{47,38},{50,45},{56,45},{20,0},{85,76},{0,20},{38,29},{20,36},{45,64},{3,12}});
        // The two cannons cover the same palace exit through different screens.
        // Moving the vertical cannon away leaves the horizontal one in control.
        checkAttackLine("000060000/0000c0000/607000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",{{4,5}});
        // The pawn steps away from the black horse, leaving only a rook attacking it.
        checkAttackLine("000c00000/000000000/000000000/000790000/000000000/000000000/000010000/000000000/000000000/000050000",{{30,21}});
        // The last red pawn takes a guard on E8; the other guard recaptures.
        // Refreshing and undoing both moves must update the conversion score.
        checkAttackLine("00ab0c000/0007b0000/0000a0000/000000000/000000000/060000000/000000000/000000000/000000000/000050000",
                        {{12,13},{3,13}});
        const auto cannonOnly=Position::parse("00a00c000/0000b0000/0000a0000/000000000/000000000/060000000/000000000/000000000/000000000/000050000",0);
        require(std::abs(cannonOnly.evaluate())<150,
                "guards alone should not be valued as a winning material lead");
        auto p=Position::parse(initial,0);
        require(perft(p,3)==79666,"start perft 3");
        require(perft(p,4)==3290240,"start perft 4");
        {
            // The capturing rook vacates the sole intervening square.
            // This opens a rook's line, but removes a cannon's screen.
            const Move capture{38,40};
            auto rook=Position::parse("000c00000/000000000/000000000/000000000/8010e0000/000000000/000000000/000000000/000000000/000005000",0);
            auto cannon=Position::parse("000c00000/000000000/000000000/000000000/d010e0000/000000000/000000000/000000000/000000000/000005000",0);
            require(rook.captureTargetDefended(capture),"uncovered rook recapture");
            require(!cannon.captureTargetDefended(capture),"capture removes cannon screen");
            auto horse=Position::parse("000c00000/000000000/000000000/000000000/000000000/000000000/000000000/00000e000/000940000/000005000",0);
            require(horse.captureTargetDefended({76,68}),"capture unblocks defender's horse leg");
        }
        {
            // After D0-D1 the black rook has only two captures, both into squares
            // defended by the red horse. Neither can reach the late SEE cutoff.
            auto position=Position::parse("0000c0000/000000000/000000000/000000000/070080000/002000000/000070000/000000000/000000000/000500000",0);
            Options options;
            options.depth=1;
            for(Move move:position.legal())
                if(move.code()!="3938") options.banned.push_back(move);
            QStats stats;
            options.stats=&stats;
            const auto result=search(position,options);
            require(result.best.code()=="3938" && stats.captures>=2 && stats.seeCalls==0,
                    "quiescence skips exchange scoring for early capture alternatives");
        }
        {
            auto horseNet=Position::parse("00abc8000/0000b0000/a000d0000/e02000000/00e00000e/000060010/7000e0000/000000000/000040000/000054300",0);
            Options o;
            o.depth=6;
            o.milliseconds=60000;
            QStats stats;
            o.stats=&stats;
            auto r=search(horseNet,o);
            require(r.best.code()=="2311" && r.score==998999-5,"quiet horse move must retain the five-ply mate");
            require(stats.mateDistanceCutoffs>0 && stats.firstMoveCutoffs>0 &&
                    stats.firstMoveCutoffs<=stats.betaCutoffs && stats.sortedLists<stats.multiMoveLists,
                    "mate bounds and first-move cutoffs exercised at depth six");
        }
        // Legality can depend on a new cannon screen at the destination
        // or an uncovered horse leg at the source.
        auto cannotExposeKing=[](const char* board,Move move) {
            auto position=Position::parse(board,0);
            require(!position.check(0),"expected safe starting position");
            auto moves=position.legal();
            require(std::find(moves.begin(),moves.end(),move)==moves.end(),"unsafe move "+move.code());
            position.make(move);
            require(position.check(0),"expected check after "+move.code());
        };
        cannotExposeKing("000c00000/000000000/000000000/000000000/000000000/000000000/000000000/001000000/000000000/d00050000",{65,83});
        cannotExposeKing("000c00000/000000000/000000000/000000000/000000000/000000000/000000000/000000000/009100000/000050000",{75,57});
        auto cycle=[](const std::string& board,std::vector<Move> sequence,bool banned) {
            auto start=Position::parse(board,0);
            auto line=sequence;
            line.insert(line.end(),sequence.begin(),sequence.end());
            auto rules=replay(start,line);
            require((std::find(rules.banned.begin(),rules.banned.end(),line[0])!=rules.banned.end())==banned,"cycle adjudication");
            require(rules.history.size()==8,"cycle history");
        };
        cycle("000c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000",
              {{31,30},{3,4},{30,31},{4,3}},true);
        cycle("00000c000/000000000/009000000/000000000/000000000/000000000/000100000/000000000/000000000/000050000",
              {{57,56},{20,39},{56,57},{39,20}},true);
        cycle("00000c000/000000008/000000000/000000000/000000000/000000000/000000000/000000000/100000000/000050000",
              {{72,63},{17,26},{63,72},{26,17}},false);
        auto rookChecks=Position::parse("00ac00000/000910000/00000100a/000d00000/000000e0e/000000000/000070707/000030002/080050000/000000000",0);
        Options limits; limits.depth=11; limits.milliseconds=60000;
        const auto forced=search(rookChecks,limits);
        require(forced.best.code()=="4849" && forced.score>998900,"perpetual rook checks cannot save black");
        {
            std::atomic<bool> cancel{false};
            Options mobile;
            mobile.cancel=&cancel;
            mobile.threads=2;
            mobile.milliseconds=60000;
            std::thread abort([&] {std::this_thread::sleep_for(std::chrono::milliseconds(25));cancel=true;});
            auto start=std::chrono::steady_clock::now();
            search(p,mobile);
            abort.join();
            require(std::chrono::steady_clock::now()-start<std::chrono::seconds(5),"native search cancellation");
            mobile.fixedDepth=true;
            mobile.depth=64;
            mobile.milliseconds=0;
            mobile.setGameplayPreset(true);
            cancel=false;
            std::thread cancelHint([&] {std::this_thread::sleep_for(std::chrono::milliseconds(25)); cancel=true;});
            start=std::chrono::steady_clock::now();
            auto hint=search(p,mobile);
            cancelHint.join();
            require(hint.depth<64 && !hint.proven && std::chrono::steady_clock::now()-start<std::chrono::seconds(5),
                    "fixed-depth search and its root rechecks must respect cancellation");
            EndgameSolver solver(true);
            auto horse=Position::parse("000000000/0000c0000/00000b000/000000000/000000000/000000000/000000000/000000020/000000000/000500000",1);
            std::vector<StepRecord> suffix;
            require(!solver.solve(horse,suffix,{},60000,&cancel),"cancelled graph must not publish");
            cancel=false;
            auto answer=solver.solve(horse,suffix,{},5000,&cancel);
            require(answer && answer->distance==34,"mobile graph after cancellation");
            suffix.push_back({horse,answer->move});
            horse.make(answer->move);
            auto reply=solver.solve(horse,suffix,{},5000,&cancel);
            require(reply && reply->cached && reply->distance==33,"mobile graph reuse");
        }
        {
            auto position=Position::parse("000c00000/000000000/100000000/000000000/000000000/000000000/000000000/000000000/000000000/000050000",0);
            Options options;
            options.depth=1;
            // The first rook move sets a bound. The second wins by stalemate at the quiet horizon.
            for(Move m:position.legal())
                if(m.code()!="0222" && m.code()!="0201") options.banned.push_back(m);
            auto r=search(position,options);
            require(r.best.code()=="0201" && r.score==998998,"stand pat cannot hide stalemate");
            position.make(r.best);
            require(!position.check(position.turn) && !position.hasLegalMove(),"expected stalemate");
        }
        auto puzzle=Position::parse("0000c0000/100000000/010000000/000000000/000000000/000000000/000000000/000000000/000000000/000500000",0);
        for(int threads:{1,4}) {
            Options o; o.threads=threads; o.depth=4;
            // A repetition preference must never discount a terminal win.
            for(Move m:puzzle.legal()) {
                auto after=puzzle;
                after.make(m);
                for(int i=0;i<3;++i) o.history.push_back(after.hash);
            }
            auto r=search(puzzle,o);
            require(r.depth==1 && r.score==998998,"immediate win despite root history");
            int cap=puzzle.make(r.best);
            require(puzzle.legal().empty(),"expected terminal position");
            puzzle.undo(r.best,cap);
        }
        std::cout<<rows<<" JS positions passed; perft, undo, single and multi-thread mate passed\n";
    } catch(const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; }
}

