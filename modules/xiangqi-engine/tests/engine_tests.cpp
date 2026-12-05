#include "xiangqi.hpp"
#include <algorithm>
#include "endgame.hpp"
#include <chrono>
#include <thread>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
using namespace xiangqi;
void require(bool ok,const std::string& message) { if(!ok) throw std::runtime_error(message); }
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
            require(p.hasLegalMove()==!expected.empty(),id+" hasLegalMove");
            require(original.hash==p.hash && original.base==p.base && original.cells==p.cells &&
                    original.king==p.king && original.turn==p.turn,id+" early exit undo");
            for(auto move:p.legal()) {
                actual.push_back(move.code());
                int cap=p.make(move);
                auto child=p;
                for(auto reply:p.legal()) {
                    int taken=p.make(reply);
                    p.undo(reply,taken);
                    require(child.hash==p.hash && child.base==p.base && child.cells==p.cells && child.king==p.king && child.turn==p.turn,id+" reply undo");
                }
                p.undo(move,cap);
                require(original.hash==p.hash && original.base==p.base && original.cells==p.cells && original.king==p.king && original.turn==p.turn,id+" undo");
            }
            std::sort(actual.begin(),actual.end()); std::sort(expected.begin(),expected.end());
            require(expected==actual,id+" legal");
            ++rows;
        }
        require(rows>=24,"missing fixtures");
        auto p=Position::parse(initial,0);
        require(perft(p,3)==79666,"start perft 3");
        require(perft(p,4)==3290240,"start perft 4");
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

