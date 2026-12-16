#include "xiangqi.hpp"
#include "score.hpp"
#include <algorithm>
#include "endgame.hpp"
#include "endgame_key.hpp"
#include "search_history.hpp"
#include "search_tactics.hpp"
#include "search_strategy.hpp"
#include <chrono>
#include <thread>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
using namespace xiangqi;
void require(bool ok,const std::string& message) { if(!ok) throw std::runtime_error(message); }
// Short enough that neither the 60-ply clock nor threefold repetition can
// intervene from a fresh board. No TT, static scores, reductions or pruning.
bool blackWinsWithin(Position& p,int plies) {
    if(!plies) return !p.turn && !p.hasLegalMove();
    const auto moves=p.legal();
    if(moves.empty()) return !p.turn;
    if(!p.attackingPieces) return false;
    for(Move move:moves) {
        const int captured=p.make(move);
        const bool wins=blackWinsWithin(p,plies-1);
        p.undo(move,captured);
        if(p.turn && wins) return true;
        if(!p.turn && !wins) return false;
    }
    return !p.turn;
}
void checkShortMate() {
    auto p=Position::parse("000bcba00/000000000/0090a0009/00e0e0e0e/000200000/007000707/000070000/000000008/000086000/600005000",1);
    for(const Move move : {Move{71,65},Move{71,64},Move{71,67}}) {
        require(p.isLegal(move),"mate test legal rook move");
        const int captured=p.make(move);
        require(!blackWinsWithin(p,2),"no win in three plies");
        require(blackWinsWithin(p,4)==(move.code()!="8747"),"shortest rook win: "+move.code());
        p.undo(move,captured);
    }
}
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
Position swapColours(std::string board,int turn=0) {
    std::reverse(board.begin(),board.end());
    for(char& piece:board) if(piece!='/' && piece!='0') {
        const int code=piece<='9'?piece-'0':piece-'a'+10;
        piece="0123456789abcde"[code<=7?code+7:code-7];
    }
    return Position::parse(board,1-turn);
}
void checkEndgameRookExchange() {
    // a6b098f. E6-E2 gives the F2 rook a choice to exchange. Red can
    // recapture with the G4 elephant only if its eye at F3 is clear.
    const std::string board="000c0ba00/0000b0000/0000a0000/000010000/000000000/000000300/000000000/000008000/00000e000/000050060";
    const Move offer{31,67};
    auto exchange=[&](const std::string& code,bool expected,const char* label) {
        const auto pos=Position::parse(code,0);
        require(pos.isLegal(offer) && detail::endgameRookExchange(pos,offer)==expected,label);
    };
    exchange(board,true,"rook exchange with a legal recapture");
    auto blocked=board;
    blocked[65]='7';
    exchange(blocked,false,"blocked elephant cannot recapture");
    auto exposed=board;
    exposed[56]='0';
    exchange(exposed,false,"rook offer without support");
    auto busy=board;
    busy[60]=busy[62]='7';
    exchange(busy,true,"six attacking pieces");
    busy[68]='7';
    exchange(busy,false,"seven attacking pieces disable the exchange exception");
    const auto black=swapColours(board);
    require(black.isLegal({58,22}) && detail::endgameRookExchange(black,{58,22}),"black rook exchange");
}
void checkRootTactics() {
    auto red=Position::parse("00ab0c000/0006b0600/080d00000/e000e0000/000100a0e/021000e00/700070007/000020d00/000050000/003008000",1);
    const auto cannon=[](const Position& pos,Move move,bool expected,const char* description) {
        require(pos.isLegal(move) && detail::rookBackedCannonReply(pos,move)==expected,description);
    };
    cannon(red,{21,25},true,"D7-H7 keeps the B7 rook behind the cannon");
    cannon(red,{21,20},true,"D7-C7 moves towards its supporting rook");
    cannon(red,{21,30},false,"D7-D6 leaves the B7 rook's line");
    cannon(red,{69,68},false,"the other cannon is not attacked by a rook");
    const auto swapped=Position::parse("000100a00/0000c0000/006090000/e000e000e/007000890/703008000/000070007/000006010/00d04d000/000504300",0);
    cannon(swapped,{68,64},true,"the same counter against a black rook");
    const auto advanced=Position::parse("080bcba80/000000000/0d90a0900/e1e0e000e/000000e00/007000000/7000707d7/602600200/000000000/003454310",1);
    cannon(advanced,{61,34},false,"3a59529: an advanced cannon returning along the rook file");
    cannon(advanced,{19,18},false,"B7-A7 loses the B9 rook's support");
    cannon(advanced,{19,10},true,"B7-B8 stays on the B9 rook's file");
    const auto crossed=Position::parse("000bc0a00/0080b0000/a000d0009/e16000e0e/00e000000/000d60000/707070087/200030000/000040000/003450001",0);
    cannon(crossed,{29,30},false,"3ecb6d7: a red cannon across the river is already active");
    const auto river=Position::parse("0000c0000/000000000/000000000/000000000/80d00e070/000000000/000000000/001000000/000000000/000500000",1);
    cannon(river,{38,39},true,"the last home rank is eligible");
    cannon(river,{38,43},false,"C5-H5 is a capture over the F5 pawn");
    const auto beyond=Position::parse("0000c0000/000000000/000000000/000000000/000000000/80d00e070/000000000/001000000/000000000/000500000",1);
    cannon(beyond,{47,48},false,"the first rank beyond the river is excluded");
    const auto unsupported=Position::parse("0000c0000/000000000/000000000/000000000/00d00e070/000000000/000000000/001000000/000000000/000500000",1);
    cannon(unsupported,{38,39},false,"no friendly rook behind the cannon");
    const auto unthreatened=Position::parse("0000c0000/000000000/000000000/000000000/80d00e070/000000000/000000000/000000000/000000000/000500000",1);
    cannon(unthreatened,{38,39},false,"no opposing rook attacking the cannon");
    require(!detail::adjacentEnemyRook(red),"black king has no adjacent red rook");
    const Move check{86,77};
    require(red.isLegal(check),"F0-F1 is a legal check");
    std::vector<Move> evasions;
    require(detail::quietThreat(red,check,evasions)==detail::QuietThreat::check && evasions.size()==1,
            "a quiet check with just one escape should break a tie");
    red.make(check);
    require(detail::adjacentEnemyRook(red) && red.check(0),"rook gives a contact check");
    require(red.legal()==std::vector<Move>{{76,85}},"only E1-E0 evades the check");
    red.make({76,85});
    require(!detail::adjacentEnemyRook(red),"no contact with black king after forced escape");
    require(red.isLegal({77,68}),"F1-F2 is a legal follow-up");
    red.make({77,68});
    require(detail::rookTargetsMinor(red,68),"rook follows up by attacking the horse on E2");

    const auto threat=[](const char* board,int turn,Move move,bool expected) {
        const auto pos=Position::parse(board,turn);
        require(pos.isLegal(move) && detail::generalSupportsRookThreat(pos,move)==expected,
                "general-backed rook threat: "+move.code());
    };
    threat("0000cb000/000000000/000000000/000000000/000000000/000000000/010000000/000000000/000005000/000000000",
           0,{55,59},true);
    threat("000000000/000c00000/000000000/000000080/000000000/000000000/000000000/000000000/000000000/000450000",
           1,{34,30},true);
    threat("0000cb000/000000000/000000000/000000000/000000000/000000000/010000000/000007000/000005000/000000000",
           0,{55,59},false); // Blocked support.
    threat("0000cb000/000000000/000000000/00000e000/000000000/000000000/010000000/000000000/000005000/000000000",
           0,{55,59},false); // Blocked attack.
    threat("0000cb000/000000000/000000000/000000000/000000000/000000000/010000000/000000000/000500000/000000000",
           0,{55,59},false); // General on another file.

    require(detail::crossedPawn(river,43,0) && !detail::crossedPawn(beyond,52,0),"red river boundary");
    require(detail::crossedPawn(beyond,50,1) && !detail::crossedPawn(river,41,1),"black river boundary");
    require(!detail::crossedPawn(beyond,47,1),"a crossed cannon is not a pawn");
    const auto forcing=[](const char* board,Move move,bool expected) {
        const auto pos=Position::parse(board,1);
        require(pos.isLegal(move) && detail::forcingRootMove(pos,move)==expected,
                "forcing root challenge " + move.code());
    };
    // 3da9e94. H3-H8 creates an attack on the loose C8 cannon.
    forcing("00ab0b000/006000000/00d00cd00/e00000100/000000000/007070700/700000087/000030000/000000000/000454300",
            {61,16},true);
    forcing("0000c0000/000000000/000000000/000000000/000008000/000000000/000000000/000000000/000000000/120500000",
            {41,37},false); // The A0 rook defends B0.
    forcing("0000c0000/000000000/000000000/080000000/000000000/000000000/000000000/000000000/000000000/020500000",
            {28,37},false); // Same file, no new attack.
    forcing("0000c0000/000000000/000000000/080000000/000000000/000000000/000000000/000000000/000000000/020500000",
            {28,82},true); // Capture.
    forcing("0000c0000/000000000/000000000/080000000/000000000/000000000/000000000/000000000/000000000/020500000",
            {28,30},true); // Check.
    // 6201e3c. A quiet pawn shuffle cannot expand the verification budget.
    forcing("000600000/000700000/0000c020a/000000700/000008000/000000000/0000e0007/000000000/000040000/000054300",
            {58,59},false);
    require(detail::needsRootConfirmation(12,1,true,true),"threat without enough main support");
    require(detail::needsRootConfirmation(13,1,false,true),"can afford to confirm a close threat");
    require(!detail::needsRootConfirmation(13,1,true,true),"completed forcing win with little budget");

    // 5071255. A 7-point main lead and a 21-point cold lead at depth 7
    // used to hold back the winning comparison until after the budget ran out.
    DiagnosticIteration row;
    row.depth=7;
    row.mainLead=7;
    row.previousScore=70;
    row.challengerScore=91;
    for(auto status:{Verification::partial,Verification::timeout,Verification::budget,
                     Verification::time,Verification::aborted,Verification::shallow,Verification::none}) {
        row.verification=status;
        require(!detail::supportedPairedWin(row),"both independent scores are mandatory");
    }
    row.verification=Verification::completed;
    require(detail::supportedPairedWin(row),"5071255: releasable completed win");
    row.depth=8;
    require(!detail::supportedPairedWin(row),"dynamic iterations retain their margin");
    row.depth=7;
    row.mainLead=5;
    row.challengerScore=90;
    require(!detail::supportedPairedWin(row),"3ecb6d7: insufficient main support");
    row.mainLead=7;
    row.challengerScore=88;
    require(!detail::supportedPairedWin(row),"weak verification lead");
    row.challengerScore=89;
    require(detail::supportedPairedWin(row),"both minimum integer margins");
    row.mainLead=6;
    require(!detail::supportedPairedWin(row),"below the main threshold");
    row.mainLead=7;
    row.checkingIncumbent=true;
    require(!detail::supportedPairedWin(row),"protect the checking line at depth seven");

    // Main and isolated scores from the old depth-seven failure on 6bb9035.
    require(!detail::needsRootConfirmation(368-315,329-315),"two supporting searches suffice");
    require(!detail::needsRootConfirmation(25,1),"clear main advantage at boundary");
    require(!detail::needsRootConfirmation(1,25),"clear verification advantage at boundary");
    require(detail::needsRootConfirmation(24,24),"two narrow wins can still require confirmation");
    require(detail::needsRootConfirmation(5,20,true),"3ecb6d7: a weak main lead cannot release 0220");
    require(detail::needsRootConfirmation(20,5,true),"a weak recheck cannot waive the wait");
    require(detail::needsRootConfirmation(12,13,true),"below half a margin");
    require(!detail::needsRootConfirmation(13,13,true),"both leads at half a margin with little budget");
    require(detail::needsRootConfirmation(16,16) && !detail::needsRootConfirmation(16,16,true),
            "two concordant wins when a second comparison may not fit");
    require(detail::needsRootConfirmation(0,1),"missing main line gives no support");
    require(!detail::needsRootConfirmation(70,0) && !detail::needsRootConfirmation(70,-2),
            "no delay when recheck retains the incumbent");
}
void checkPairedPublication() {
    Options options;
    options.rootVerification=true;
    options.threads=2;
    options.depth=32;
    const Move oldMove{31,28},newMove{31,67};
    DiagnosticIteration row;
    row.depth=7;
    row.verification=Verification::completed;
    row.parallelVerification=true;
    row.mainLead=7;
    row.previousScore=70;
    row.challengerScore=91;
    row.verifyUs=20000;
    row.verifyBudgetUs=149000;
    auto publishes=[&](DiagnosticIteration step) {
        detail::RootPublication state;
        state.completed={oldMove,step.previousScore,step.depth-1,0};
        state.publish(options,{newMove,step.challengerScore,step.depth,0},false,true,step);
        return !step.deferred && state.completed.best==newMove && state.completed.depth==step.depth;
    };
    require(publishes(row),"publish the 5071255 comparison before the next round");
    row.parallelVerification=false;
    require(!publishes(row),"serial comparisons retain their confirmation policy");
    row.parallelVerification=true;
    options.threads=3;
    require(!publishes(row),"only the classical paired workers use the exception");
    options.threads=2;
    // ddf857d. The same full comparison got deferred when the two probes
    // ran in parallel and used less than half the available wall time.
    row.depth=8;
    row.mainLead=17;
    row.previousScore=-644;
    row.challengerScore=-624;
    require(!publishes(row),"normal dynamic comparisons still need confirmation");
    row.pairedEndgame=true;
    require(publishes(row),"corroborated endgame switch with time left");
    row.checkingIncumbent=true;
    require(!publishes(row),"do not relax confirmation against a check");
    row.checkingIncumbent=false;
    row.mainLead=12;
    require(!publishes(row),"less than half the main margin");
    row.mainLead=13;
    row.challengerScore=-626;
    require(!publishes(row),"less than three quarters of the verification margin");
    row.challengerScore=-625;
    require(publishes(row),"two sufficient endgame leads");
    row.depth=9;
    row.mainLead=21;
    row.previousScore=-254;
    row.challengerScore=-248;
    require(!publishes(row),"a quiet alternative still needs confirmation");
    row.rookExchange=true;
    require(publishes(row),"a6b098f: publish the verified exchange");
    row.checkingIncumbent=true;
    require(!publishes(row),"an exchange cannot displace a check on a narrow lead");
    row.checkingIncumbent=false;
    row.depth=10;
    require(!publishes(row),"dynamic searches retain their confirmation policy");
    row.depth=8;
    row.mainLead=18;
    row.challengerScore=-245;
    require(!publishes(row),"exchange with too little main support");
    row.mainLead=19;
    row.challengerScore=-249;
    require(!publishes(row),"combined exchange lead below the margin");
    row.challengerScore=-248;
    require(publishes(row),"combined exchange lead at the margin");
    for(auto status:{Verification::partial,Verification::timeout,Verification::time,
                     Verification::budget,Verification::aborted}) {
        row.verification=status;
        require(!publishes(row),"both scores are mandatory for an exchange");
    }
}
void checkEndgameConfirmation() {
    // 11cbff1. The rook threat H1-H7 wins one comparison, but the
    // checking horse E2-C1 is back on top on the next iteration.
    auto root=Position::parse("000bc0000/000000000/000b60000/000000000/000001700/000000000/000000000/000090000/000000080/000050000",1);
    const Move check{67,74},threat{79,25};
    require(root.isLegal(check) && root.isLegal(threat) && detail::forcingRootMove(root,threat),
            "legal checking horse and rook threat");
    DiagnosticIteration row;
    row.depth=8;
    row.verification=Verification::completed;
    row.previousMove=check;
    row.challenger=threat;
    row.checkingIncumbent=true;
    row.forcingChallenge=true;
    row.parallelVerification=true;
    row.mainLead=26;
    row.previousScore=90;
    row.challengerScore=122;
    row.confirmCheckingLine=detail::confirmEndgameCheck(root,row);
    require(row.confirmCheckingLine,"a threat is not itself a check");
    Options options;
    options.depth=32;
    options.threads=2;
    options.rootVerification=true;
    detail::RootPublication state;
    state.completed={check,68,7,0};
    state.publish(options,{threat,122,8,0},false,true,row);
    require(row.deferred && state.completed.best==check && state.completed.depth==7,
            "one completed comparison retains the checking horse");
    row.depth=9;
    state.publish(options,{threat,122,9,0},false,true,row);
    require(!row.deferred && state.completed.best==threat,"the same threat can win twice");
    row.depth=10;
    require(!detail::confirmEndgameCheck(root,row),"dynamic depths use normal confirmation");
    row.depth=7;
    require(!detail::confirmEndgameCheck(root,row),"the first comparison keeps its usual margin");
    row.depth=9;
    row.mainLead=50;
    require(!detail::confirmEndgameCheck(root,row),"half a pawn in main search");
    row.mainLead=49;
    row.challengerScore=140;
    require(!detail::confirmEndgameCheck(root,row),"half a pawn in verification");
    row.challengerScore=139;
    require(detail::confirmEndgameCheck(root,row),"below both margins");
    row.checkingIncumbent=false;
    require(!detail::confirmEndgameCheck(root,row),"only protect a check");
    row.checkingIncumbent=true;
    row.challenger={79,88};
    require(root.isLegal(row.challenger) && !detail::confirmEndgameCheck(root,row),
            "a checking rook move is exempt");
    row.challenger=threat;
    auto capture=Position::parse("000bc0000/000000000/000b60070/000000000/000001700/000000000/000000000/000090000/000000080/000050000",1);
    require(capture.isLegal(threat) && !detail::confirmEndgameCheck(capture,row),
            "a legal capture is exempt");
}
void checkVerificationBudget() {
    using namespace std::chrono_literals;
    using Budget=detail::VerificationBudget;
    Options options;
    options.setGameplayPreset(true);
    require(!Budget::measure(options,false),"the gameplay preset keeps the regular budget");
    options.adaptiveVerification=true;
    require(Budget::measure(options,false) && !Budget::measure(options,true),"only classical evaluation opts in");
    options.threads=2;
    require(!Budget::measure(options,false),"parallel pairs keep the regular budget");
    options.threads=1;
    options.fixedDepth=true;
    require(!Budget::measure(options,false),"depth and node limits never use time allocation");
    options.fixedDepth=false;
    options.rootVerification=false;
    require(!Budget::measure(options,false),"allocation cannot enable root verification");

    Budget budget;
    DiagnosticIteration row;
    require(budget.window(1000ms,800ms,0ms,row)==150ms && !row.verifyExtended,"regular first allowance");
    budget.charge(60ms);
    require(budget.window(1000ms,401ms,200ms,row)==90ms && !row.verifyExtended,"time to try another iteration");
    budget.charge(20ms);
    row.forcingChallenge=true;
    require(budget.window(1000ms,400ms,200ms,row)==320ms && row.verifyExtended,"late pair shares the reserve");
    budget.charge(160ms);
    row={};
    require(budget.window(1000ms,160ms,95ms,row)<=0ms && !row.verifyExtended,"borrowed time cannot be renewed");

    Budget limited;
    require(limited.window(500ms,110ms,60ms,row)==110ms && row.verifyExtended,"cap at the actual deadline");
    row={};
    Budget longer;
    require(longer.window(5000ms,1300ms,700ms,row)==450ms,"extra allowance is capped at 300 ms");
    row={};
    row.forcingChallenge=true;
    Budget tactical;
    require(tactical.window(5000ms,3000ms,0ms,row)==600ms,"keep the original first forcing ceiling");
    tactical.charge(90ms);
    row={};
    require(tactical.window(5000ms,2000ms,0ms,row)==150ms,"quiet pairs retain the ordinary limit");
    require(tactical.window(5000ms,120ms,70ms,row)==120ms && !row.verifyExtended,"no extra usable time");
}
void checkRootPublication() {
    // 6201e3c. After 8260, the main search repeatedly preferred 4656, but
    // ran out of time to compare both moves. Keep the published score too.
    Options options;
    options.rootVerification=true;
    options.threads=2;
    options.depth=14;
    const Result oldMove{{26,6},-470,10,0};
    const Move challenger{58,59};
    detail::RootPublication state;
    DiagnosticIteration first;
    state.publish(options,oldMove,false,false,first);
    auto next=[&](int depth,Verification status,bool proven=false) {
        DiagnosticIteration row;
        row.verification=status;
        if(status==Verification::completed) {
            row.previousScore=-470;
            row.challengerScore=-460;
            row.mainLead=12;
        }
        state.publish(options,{challenger,-460,depth,0},proven,true,row);
        return row.deferred;
    };
    for(auto interrupted:{Verification::partial,Verification::timeout,Verification::aborted}) {
        state.completed=oldMove;
        require(!next(11,interrupted) && !next(12,Verification::budget) &&
                !next(13,Verification::budget) && !next(14,Verification::time),"only a complete pair may defer");
        require(state.completed.best==oldMove.best && state.completed.depth==10 && state.completed.score==-470,
                "neither repeated skips nor target depth may authorize a change");
    }
    require(next(11,Verification::completed) && !next(12,Verification::budget) &&
            next(13,Verification::completed) && state.completed.best==oldMove.best,
            "a skip must break consecutive close wins");
    require(!next(14,Verification::completed) && state.completed.best==challenger,"complete target comparison");
    state.completed=oldMove;
    require(next(11,Verification::completed) && !next(12,Verification::completed) &&
            state.completed.depth==12,"consecutive complete close wins before target");
    state.completed=oldMove;
    require(!next(14,Verification::completed) && state.completed.depth==14,"no extra wait at target");
    state.completed=oldMove;
    next(11,Verification::budget);
    state.publish(options,{oldMove.best,-475,12,0},false,true,first);
    require(state.completed.depth==12 && state.completed.score==-475,"incumbent can still deepen");
    next(13,Verification::none,true);
    require(state.completed.best==challenger && state.completed.proven,"a proof needs no comparison");
    state.completed=oldMove;
    DiagnosticIteration close;
    close.verifyBudgetUs=100000;
    close.verifyUs=50000;
    close.mainLead=16;
    close.previousScore=-470;
    close.challengerScore=-454;
    close.forcingChallenge=true;
    close.verification=Verification::partial;
    state.publish(options,{challenger,-454,11,0},false,true,close);
    require(state.completed.best==oldMove.best,"the budget rule cannot waive the comparison");
    close.verification=Verification::completed;
    state.publish(options,{challenger,-454,12,0},false,true,close);
    require(state.completed.best==challenger && !close.deferred,"a verified win may publish with low budget");
    state.completed=oldMove;
    // 7cb9e42. A quiet alternative narrowly beat a checking continuation
    // at depth nine. A second complete win can still displace the check.
    close.checkingIncumbent=true;
    close.forcingChallenge=false;
    close.mainLead=18;
    close.previousScore=557;
    close.challengerScore=572;
    state.publish(options,{challenger,572,11,0},false,true,close);
    require(close.deferred && state.completed.best==oldMove.best,"keep the checking line on one narrow result");
    state.publish(options,{challenger,572,12,0},false,true,close);
    require(!close.deferred && state.completed.best==challenger,"two comparisons still displace a check");
    state.completed=oldMove;
    close.forcingChallenge=true;
    state.publish(options,{challenger,572,11,0},false,true,close);
    require(!close.deferred && state.completed.best==challenger,"a counter-threat keeps the budget waiver");
    state.completed=oldMove;
    options.rootVerification=false;
    next(11,Verification::none);
    require(state.completed.best==challenger,"verification disabled");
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
    // A fresh candidate namespace must not inherit even a move-order hint
    // from the warmed main TT. At depth one the child is a qsearch node.
    QStats stats;
    options.stats=&stats;
    options.depth=1;
    options.ttIsolation=true;
    search(position,options);
    require(stats.ttProbes>0 && stats.ttHits==0,"isolated roots inherited main TT moves");
    // An explicit v1 file with all zero deltas still has a different baseline.
    options.ttIsolation=false;
    options.explicitWeights=true;
    search(position,options);
    require(stats.ttProbes>0 && stats.ttHits==0,"zero v1 weights reused calibrated TT entries");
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
    const auto beforePass=history.signature();
    history.pushNull();
    require(!history.hasDoubles() && !history.mayRepeat(p.hash) && history.signature()==0 &&
            history.classify(p)==Repetition::none,"a null move must isolate previous game repetitions");
    for(const auto& step:line) history.push(step.before,step.move);
    require(history.classify(p)==Repetition::draw,"new repetitions inside a null subtree still count");
    for(std::size_t i=0;i<line.size();++i) history.pop();
    history.pop();
    require(history.signature()==beforePass && history.classify(p)==Repetition::draw,
            "undoing a null move must restore the parent's history");
    history.init({});
    require(!history.hasDoubles() && history.signature()==0,"empty history must reset previous cycles");
}
void checkThreatOrdering() {
    using Threat=detail::QuietThreat;
    std::vector<Move> evasions;
    const auto test=[&](const char* board,Move move,Threat expected) {
        const auto pos=Position::parse(board,1);
        require(pos.isLegal(move) && !pos.cells[move.to],"expected quiet move "+move.code());
        require(detail::quietThreat(pos,move,evasions)==expected,"quiet threat from "+std::string(board));
    };
    // A rook attacking a loose horse, then a protected horse, then a rook
    // that can be taken immediately. A shuffle on the same line is neutral.
    test("0000c0000/000000000/000000000/000000000/000008000/000000000/000000000/000000000/000000000/020500000",
         {41,37},Threat::material);
    test("0000c0000/000000000/000000000/000000000/000008000/000000000/000000000/000000000/000000000/120500000",
         {41,37},Threat::none);
    test("0000c0000/000000000/000000000/000000000/000008010/000000000/000000000/000000000/000000000/020500000",
         {41,37},Threat::none);
    test("0000c0000/000000000/000000000/080000000/000000000/000000000/000000000/000000000/000000000/020500000",
         {28,37},Threat::none);
    // The horse needs an open leg. The cannon needs exactly one screen.
    test("09000c000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000500000",
         {1,20},Threat::material);
    test("09000c000/000000000/000700000/000010000/000000000/000000000/000000000/000000000/000000000/000500000",
         {1,20},Threat::none);
    test("0000c0000/000000000/000000000/000000000/00000d000/000000000/000000000/0e0000000/000000000/010500000",
         {41,37},Threat::material);
    test("0000c0000/000000000/000000000/000000000/00000d000/000000000/000000000/000000000/000000000/010500000",
         {41,37},Threat::none);
}
void checkDiscountWindows() {
    // An exhaustive small domain includes ordinary losses, draws, both
    // plateaus, exact mate scores and the outer search sentinels.
    for(int cost:{0,1,24,36,97}) {
        constexpr int mate=97;
        const detail::CheckDiscount discount{cost,mate};
        for(int raw=-110;raw<=110;++raw) {
            const int adjusted=discount.score(raw);
            if(!raw || std::abs(raw)>=mate) require(adjusted==raw,"changed an exact result");
            else require(adjusted<=raw && (adjusted>0)==(raw>0) && std::abs(adjusted)<mate,
                         "check discount changed the outcome class");
            for(int bound=-109;bound<=109;++bound) {
                require((adjusted>=bound)==(raw>=discount.threshold(bound)),"inconsistent check cutoff");
                require((adjusted>bound)==(raw>discount.threshold(bound+1)-1),"inconsistent check improvement");
            }
        }
    }
}
void checkReturningChecks() {
    auto p=Position::parse("000c00000/000000000/000000000/000010000/000000000/000000000/000000000/000000000/000000000/000005000",0);
    const Move check{31,30},escape{3,4},back{30,31},restore{4,3};
    const auto original=p.hash;
    auto options=replay(p,{check,escape});
    const auto cycle=checkingCycle(p,options.reversibleHistory);
    require(cycle.check==back && !cycle.resumed,"the second check can lead straight back");
    detail::SearchHistory history;
    history.init(options.reversibleHistory);
    const auto key=history.ruleKey(false,true);
    require(key!=0 && !history.ruleKey(false,false),"history separates early check extensions");
    history.pushNull();
    require(!history.ruleKey(false,true),"speculative pass cannot inherit a checking line");
    history.pop();
    require(history.ruleKey(false,true)==key,"restoring the line restores its TT key");
    history.push(p,back);
    p.make(back);
    require(history.returnCheck(p) && !history.closedCheckLoop(p.hash),"the defender has yet to choose");
    require(history.ruleKey(true,false)==history.signature(),"returning checks retain history past the extension limit");
    history.push(p,restore);
    p.make(restore);
    require(p.hash==original && history.closedCheckLoop(p.hash),"quiet evasion completes the check loop");
    require(history.loopStart(p.hash)==check && history.loopStart(p.hash^1).from<0,
            "only the restored board may defer the old check");
    require(!history.hasDoubles() && !history.ruleKey(false,false) &&
            history.ruleKey(false,false,true)==history.signature() && history.signature(),
            "distinguish a completed checking cycle before pushing its final board");
    require(history.classify(p)==Repetition::none,"a second occurrence is not a formal ban");
    history.pushNull();
    require(!history.closedCheckLoop(p.hash) && history.loopStart(p.hash).from<0,"a pass breaks a completed loop");
    history.pop();
    history.pop();
    p.undo(restore,0);
    require(history.returnCheck(p) && !history.closedCheckLoop(p.hash),"undo must restore the pending reply");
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
    require(p.searchScore()==attacks.searchScore(p),label+" incremental classical search score");
    const auto full=p.evalSample(),incremental=attacks.evalSample(p);
    require(full.base==expected && incremental.base==expected && full.features==incremental.features,
            label+" incremental model features");
}

void checkEvaluationPhases() {
    auto expect=[](const Position& p,int opening,int middle,int ending) {
        const auto phase=classicalPhase(p);
        require(phase.opening==opening && phase.middlegame()==middle && phase.endgame==ending,
                "classical phase weights");
        requireAttackScore(p,AttackState(p),"phase parity");
    };
    auto start=Position::parse(initial,0);
    expect(start,16,0,0);
    // CCPD 33f3f88. Develop a rook with all twelve major pieces still on
    // the board. Four are at home before the move, three afterwards.
    auto startOfTurn=Position::parse("08abcba08/000000000/0090dd900/e0e0e000e/000000e00/007200000/700070707/000630260/000000000/103454001",0);
    expect(startOfTurn,16,0,0);
    const Move develop{81,72};
    require(startOfTurn.isLegal(develop),"opening rook development");
    const int prior=startOfTurn.searchScore(),captured=startOfTurn.make(develop);
    expect(startOfTurn,15,1,0);
    startOfTurn.undo(develop,captured);
    expect(startOfTurn,16,0,0);
    require(startOfTurn.searchScore()==prior,"restored opening evaluation");
    // Both sides still have all six major pieces but none is at home.
    auto developed=Position::parse("00abcba00/0000d0000/089000900/e010e0e0e/0d0000800/007000600/700070707/002060200/000000000/013454300",1);
    expect(developed,0,16,0);
    // Early exchange caps development even with eleven pieces at home.
    std::string early=initial;
    early[0]='0';
    expect(Position::parse(early,0),12,4,0);

    // CCPD f328586. Capturing the cannon crosses the former 6 to 5 switch.
    const char* board="00abc0a00/0000b0000/0000d0000/e0000000e/007000000/000000e07/700010780/000030006/000040000/003054000";
    auto p=Position::parse(board,0);
    expect(p,0,15,1);
    AttackState attacks(p);
    const Move capture{58,22};
    require(p.isLegal(capture),"phase transition capture");
    const int score=p.searchScore(),victim=p.make(capture);
    attacks.markChanged(capture);
    expect(p,0,9,7);
    requireAttackScore(p,attacks,"transition after capture");
    p.undo(capture,victim);
    attacks.markChanged(capture);
    requireAttackScore(p,attacks,"transition after undo");
    require(p.searchScore()==score,"transition score restored");
    // Hold major pieces constant and thin out the remaining material.
    std::string thin=board;
    for(char& piece:thin) if(piece=='7' || piece=='e') piece='0';
    expect(Position::parse(thin,0),0,8,8);
    for(char& piece:thin) if(piece=='3' || piece=='4' || piece=='a' || piece=='b') piece='0';
    expect(Position::parse(thin,0),0,4,12);
    expect(Position::parse("0000c0000/000000000/000000000/0000e0000/000000000/000000000/000070000/000000000/000000000/000050000",0),0,0,16);
    const auto swapped=swapColours(board);
    expect(swapped,0,15,1);
    require(swapped.searchScore()==-score,"phase colour symmetry");
    // A pawn blocks only the leg from 49 to 66.
    const char* horses="000c00000/000000000/000000000/000000000/000000000/000020000/000070000/000200000/000000000/000050000";
    const auto pair=Position::parse(horses,0),oppositePair=swapColours(horses);
    require(pair.searchScore()==-oppositePair.searchScore(),"one-way horse protection colour symmetry");
    requireAttackScore(pair,AttackState(pair),"one-way horse protection parity");
    // Isolate the calibrated offsets against the unchanged v1 endpoints.
    // The black general is off-centre in both positions. Only the horse
    // ending permits the 24-point reduction in its 30-point penalty.
    const auto rookEnd=Position::parse("000c00000/000000000/000000000/000000000/000000000/000000000/100000000/000000000/000000000/000050000",0);
    const auto horseEnd=Position::parse("000c00000/000000000/000000000/000000000/000000000/000000000/000000000/002000000/000000000/000050000",0);
    expect(rookEnd,0,0,16);
    expect(horseEnd,0,0,16);
    require(rookEnd.searchScore()-rookEnd.evaluate()==100+30,"rook keeps full king safety penalty");
    require(horseEnd.searchScore()-horseEnd.evaluate()==-40+6,"king mobility in rookless ending");
    const auto guardEnd=Position::parse("0000c0000/000000000/000000000/000000000/000000000/000000000/000070000/000000000/000000000/003050000",0);
    require(guardEnd.searchScore()-guardEnd.evaluate()==-90-32,"reduced elephant value in pawn ending");
    const EvalPhase half{0,8};
    require(half.adjustment(0,-1)==-1 && half.adjustment(0,1)==1,"symmetric phase rounding");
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

    // Remove one piece at a time, or advance the general one square. The
    // calibration must have opposite signs for the two sides, even on turn changes.
    constexpr int change[]={0,100,-40,-90,-70,30,-40,0};
    for(int c=0;c<2;++c) for(int k=1;k<=7;++k) {
        std::string board=initial;
        const auto square=board.find("0123456789abcde"[k+c*7]);
        if(k==5) board[c?14:84]=board[square];
        board[square]='0';
        for(int turn=0;turn<2;++turn) {
            const auto p=Position::parse(board,turn);
            require(p.searchScore()-p.evaluate()==(c?1:-1)*change[k],"classical piece adjustment");
            requireAttackScore(p,AttackState(p),"classical adjustment parity");
        }
    }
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
void checkHorsePawnShelter() {
    // Game at ply 128. Black's F2-H1+ used to score +759 at depth 12.
    const char* before="0000c0a00/0000b0000/0000ab000/000000000/000000007/000000000/000000000/000009000/000000000/000405000";
    const auto root=Position::parse(before,1);
    const Move check{68,79};
    Options options;
    options.fixedDepth=true;
    options.freshTable=true;
    options.depth=12;
    options.setGameplayPreset(true);
    auto holds=[](const Position& pos,Move move,Options limits) {
        require(pos.isLegal(move) && pos.searchScore()==0,"shelter before "+move.code());
        requireAttackScore(pos,AttackState(pos),"shelter before "+move.code());
        for(Move m:pos.legal()) if(!(m==move)) limits.banned.push_back(m);
        const auto result=search(pos,limits);
        require(result.best==move && result.score==0 && result.depth==limits.depth && !result.proven,
                "playable draw estimate after "+move.code());
    };
    holds(root,check,options);
    auto checked=root;
    const auto history=replay(checked,{check},options);
    require(checked.check(0) && checked.legal().size()==2 && checked.evaluate()==-1133,
            "two evasions and unchanged JS/v1 reference after F2-H1+");
    holds(checked,{86,85},history); // F0-E0
    holds(checked,{86,77},history); // F0-F1
    holds(swapColours(before,1),{89-check.from,89-check.to},options);

    // The horse on G6 attacks I5. Only the side to move can save or take it.
    const char* hanging="0000c0a00/0000b0000/0000ab000/000000900/000000007/000000000/000000000/000000000/000000000/000405000";
    auto escape=Position::parse(hanging,0);
    require(escape.searchScore()==0 && escape.isLegal({44,35}),"pawn can advance out of danger");
    escape.make({44,35});
    require(escape.searchScore()==0,"pawn can shuttle one step beyond the riverbank");
    checkAttackLine(hanging,{{44,35},{33,16},{35,34}});
    const auto take=Position::parse(hanging,1);
    options.depth=8;
    const auto capture=search(take,options);
    require(take.searchScore()<0 && capture.best==Move{33,44} && capture.score>0,
            "horse can take the pawn immediately");
    requireAttackScore(take,AttackState(take),"horse to capture");

    // F4-G6 would expose the two generals. A geometric attack is insufficient.
    const auto pinned=Position::parse("00000ca00/0000b0000/000ba0000/000000700/000000000/000009000/000000000/000000000/000000000/000405000",1);
    require(!pinned.isLegal({50,33}) && pinned.searchScore()==0,"pinned horse cannot capture the pawn");

    // E2-G3+ forks F1 and H5.
    const auto fork=Position::parse("0000c0a00/0000b0000/0000ab000/000000000/000000070/000000000/000000000/000090000/000005000/000400000",1);
    const auto win=search(fork,options);
    require(fork.searchScore()<0 && win.best==Move{67,60} && win.score>0,"checking fork wins the pawn");
    // The two red advisors block the general's escape, allowing E2-C1 mate.
    const auto blocked=Position::parse("000c00a00/0000b0000/0000ab000/000000000/000000007/000000000/000000000/000090000/000040000/000054000",1);
    const auto mate=search(blocked,options);
    require(blocked.searchScore()<0 && mate.proven && mate.score==998998,"blocked escape permits mate");
    const auto strongPawn=Position::parse("0000c0000/000000000/000000000/000000000/000000007/000000000/000000000/000000000/000040090/003405300",0);
    require(strongPawn.searchScore()>0,"shelter must not erase a pawn-side advantage");

    // Neither an uncrossed pawn nor a pawn on the last rank has this escape.
    for(int square:{53,8}) {
        auto board=std::string(before);
        std::swap(board[48],board[square+square/9]);
        require(Position::parse(board,1).searchScore()<0,"pawn outside the two safe ranks");
    }
    auto extra=std::string(before);
    extra[40]='7';
    require(Position::parse(extra,1).searchScore()<0,"two pawns use normal evaluation");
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
    for(int threads:{1,2,4}) {
        options.threads=threads;
        auto result=search(position,options);
        require(result.score==0 && result.proven && result.depth==1 && result.nodes==legal.size() &&
                result.workers==threads,"all clock-boundary moves proven after one iteration");
        options.cancel=&cancelled;
        auto immediate=search(position,options);
        require(immediate.best.from>=0 && immediate.score==0 && !immediate.depth && !immediate.proven,
                "interrupted clock-boundary fallback");
        options.cancel=nullptr;
    }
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

void checkEndgameFallbackHistory() {
    // Study 3: play E7-F7 instead of E7-D7 after Black's F9-E8, E8-F9.
    auto p=Position::parse("0000cb000/000000000/000000000/000070000/000000000/000000000/000000000/000030000/000000000/000500000",0);
    auto options=replay(p,{parseMove("4342"),parseMove("5041"),parseMove("3949")});
    EndgameSolver solver(true);
    auto proof=solver.solve(p,options.reversibleHistory,options.banned,5000);
    require(proof && proof->move.code()=="4150" && proof->distance==18,"study 3 before the pawn sidestep");
    options=replay(p,{proof->move,parseMove("4252")},options);
    const auto played=options.reversibleHistory;
    require(options.quietPlies==5 && played.size()==5,"study 3 clock after E7-F7");

    // The graph is already built. Interrupt the rule-dependent continuation
    // and pass the very same options to the ordinary search, as on mobile.
    std::atomic<bool> cancel{true};
    require(!solver.solve(p,options.reversibleHistory,options.banned,5000,&cancel),"cancelled graph result");
    cancel=false;
    auto result=solver.solve(p,options.reversibleHistory,options.banned,10,&cancel);
    require(options.reversibleHistory.size()==played.size(),"graph leaked hypothetical moves into game history");
    for(size_t i=0;i<played.size();++i) {
        const auto& step=options.reversibleHistory[i];
        require(step.move==played[i].move && step.before.hash==played[i].before.hash &&
                step.before.cells==played[i].before.cells,"graph changed a played move");
    }
    if(result) require(p.isLegal(result->move),"study 3 graph reply");
    options.setGameplayPreset(true);
    options.depth=3;
    require(p.isLegal(search(p,options).best),"study 3 fallback must return a legal black move");
}

void strategyTests() {
    Options o;
    const auto p=Position::parse(initial,0);
    const auto moves=p.legal();
    detail::RootStrategy strategy(p,o,0,moves);
    require(!strategy.report.ahead,"balanced material is not a conversion opportunity");
    strategy.report.previousPv=moves.back();
    strategy.focus=moves[5];
    auto order=moves;
    strategy.prioritize(order);
    require(order[0]==moves.front() && order[1]==moves.back() && order[2]==moves[5],
            "deep priority must leave current PV first, then test the plan and opportunity");
    for(auto m:moves) require(std::count(order.begin(),order.end(),m)==1,"candidate lost or duplicated");
    strategy.report.previousPv=moves.front();
    strategy.focus=moves.front();
    order=moves;
    strategy.prioritize(order);
    require(order==moves,"shared plan and PV must not disturb ordering");

    // A plan is private to the caller, remains untouched on cancel and cannot
    // be re-used when either the reply or the reversible history disagrees.
    GamePlan plan;
    o.plan=&plan;
    std::atomic<bool> cancel{true};
    o.cancel=&cancel;
    strategy.save({moves.front(),0,5});
    require(plan.sides[0].played.from<0,"cancelled plan escaped");
    cancel=false;
    Position after=p;
    auto first=moves.front();
    after.make(first);
    const auto second=after.legal().front();
    after.make(second);
    const auto third=after.legal().front();
    strategy.published={first,second,third};
    strategy.save({first,0,5});
    auto actual=p;
    auto live=replay(actual,{first,second},o);
    require(detail::RootStrategy(actual,live,0,actual.legal()).report.previousPv==third,"linked plan missing");
    require(!detail::RootStrategy(actual,live,1,actual.legal()).report.linked,"unrelated search mode");
    live.history[0]^=1;
    require(!detail::RootStrategy(actual,live,0,actual.legal()).report.linked,"conflicting hashes");
    live.history.clear();
    live.reversibleHistory[0].before.hash^=1;
    require(!detail::RootStrategy(actual,live,0,actual.legal()).report.linked,"conflicting suffix");
    strategy.published={first,second};
    strategy.save({first,0,2});
    require(plan.sides[0].continuation.from<0,"a short PV inherited a prior continuation");
}

int main(int argc,char** argv) {
    try {
        require(argc==2,"need fixtures");
        strategyTests();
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
        checkEndgameFallbackHistory();
        checkShortMate();
        checkFlyingGeneralPins();
        checkLooseRookThreats();
        checkEndgameRookExchange();
        checkRootTactics();
        checkPairedPublication();
        checkEndgameConfirmation();
        checkVerificationBudget();
        checkRootPublication();
        checkPalaceCongestion();
        checkEvaluationEdgeCases();
        checkHorsePawnShelter();
        checkEvaluationPhases();
        checkTranspositionPersistence();
        checkHistoryReload();
        checkThreatOrdering();
        checkDiscountWindows();
        checkReturningChecks();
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
        {
            const Result leader{{35,44},-527,9,100};
            const Move capture{88,84};
            auto gap=[&](int score,detail::RootBound bound,int depth=9) {
                const Result other{capture,score,depth,80};
                return detail::captureUpperGap({{other,bound}},capture,leader);
            };
            require(gap(-543,detail::RootBound::upper)==16,"495efe5: reconsider the displaced capture");
            require(gap(-552,detail::RootBound::upper)==25 && gap(-553,detail::RootBound::upper)<0,
                    "only a close capture upper bound qualifies");
            require(gap(-527,detail::RootBound::exact)<0 && gap(-527,detail::RootBound::lower)<0 &&
                    gap(-527,detail::RootBound::upper,8)<0 && detail::captureUpperGap({},capture,leader)<0,
                    "only a current completed fail-low can nominate a capture");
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
            auto colliding=rules.reversibleHistory;
            for(auto& step:colliding) step.before.hash=0;
            require(repetitionBans(start,colliding)==rules.banned,"hash collision changed exact repetition bans");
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

