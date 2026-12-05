#include "xiangqi.hpp"
#include <algorithm>
#include <chrono>
#include <iostream>
#include <stdexcept>
using namespace xiangqi;
int main(int argc,char** argv) {
    try {
        std::string command=argc>1?argv[1]:"help";
        if(command=="help" || command=="--help") {
            std::cout<<"chess-cpp legal|eval|hash|perft|search [start|BOARD] [red|black] [depth] [ms] [threads] [--play XYXY] [--ban XYXY] [--history HEX] [--profile]\n";
            return 0;
        }
        std::string board=argc>2?argv[2]:"start", sideName=argc>3?argv[3]:"red";
        if(sideName!="red" && sideName!="black") throw std::invalid_argument("invalid side");
        Position p=Position::parse(board=="start"?initial:board,sideName=="black");
        if(command=="legal") { for(auto m:p.legal()) std::cout<<m.code()<<' '; std::cout<<'\n'; }
        else if(command=="eval") std::cout<<p.evaluate()<<'\n';
        else if(command=="hash") std::cout<<std::hex<<p.hash<<'\n';
        else if(command=="perft") {
            int d=argc>4?std::stoi(argv[4]):3;
            if(d<0 || d>8) throw std::invalid_argument("perft depth must be 0..8");
            std::cout<<perft(p,d)<<'\n';
        } else if(command=="search") {
            QStats stats;
            Options o;
            std::vector<Move> continuation;
            if(argc>4) o.depth=std::stoi(argv[4]);
            if(argc>5) o.milliseconds=std::stoi(argv[5]);
            if(argc>6) o.threads=std::stoi(argv[6]);
            for(int i=7;i<argc;i+=2) {
                if(std::string(argv[i])=="--profile") { o.stats=&stats; --i; continue; }
                if(i+1>=argc) throw std::invalid_argument("missing option value");
                std::string flag=argv[i],arg=argv[i+1];
                if(flag=="--history") o.history.push_back(std::stoull(arg,nullptr,16));
                else if(flag=="--ban" || flag=="--play") {
                    if(arg.size()!=4 || arg.find_first_not_of("0123456789")!=arg.npos || arg[0]>'8' || arg[2]>'8') throw std::invalid_argument("invalid move");
                    (flag=="--play"?continuation:o.banned).push_back({arg[0]-'0'+9*(arg[1]-'0'),arg[2]-'0'+9*(arg[3]-'0')});
                } else throw std::invalid_argument("unknown option");
            }
            o=replay(p,continuation,o);
            auto start=std::chrono::steady_clock::now();
            auto r=search(p,o);
            auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now()-start).count();
            std::cout<<"bestmove "<<r.best.code()<<" score "<<r.score<<" depth "<<r.depth<<" nodes "<<r.nodes<<" ms "<<ms<<" threads "<<r.workers<<'\n';
            if(o.stats) std::cout<<"qnodes "<<stats.nodes<<" capture_lists "<<stats.captureLists
                <<" legal_captures "<<stats.captures<<" stand_pat_cuts "<<stats.standPatCuts
                <<" unused_captures "<<stats.unusedCaptures<<" capture_ns "<<stats.captureNs
                <<" stand_pat_capture_ns "<<stats.unusedCaptureNs<<" qeval_calls "<<stats.evalCalls
                <<" qeval_ns "<<stats.evalNs<<'\n';
        } else throw std::invalid_argument("unknown command");
    } catch(const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; }
}
