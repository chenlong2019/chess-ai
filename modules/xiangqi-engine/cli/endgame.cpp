#include "endgame.hpp"
#include <algorithm>
#include <iostream>
#include <sstream>
#include <chrono>
using namespace xiangqi;
using Clock=std::chrono::steady_clock;
// A line is one isolated request. Only the position graph survives requests.
int main() {
    EndgameSolver graph;
    std::string line;
    while(std::getline(std::cin,line)) {
        try {
            std::istringstream in(line);
            std::string board,past,seq; int turn,first,ms;
            if(!(in>>board>>turn>>ms>>past>>first>>seq) || ms<1 || ms>60000 ||
               (turn!=0 && turn!=1) || (first!=0 && first!=1)) throw std::invalid_argument("invalid request");
            Position p=Position::parse(board,turn), origin=Position::parse(past,first);
            if(std::count_if(p.cells.begin(),p.cells.end(),[](int v){return v!=0;})>5)
                throw std::invalid_argument("too many pieces");
            auto history=reversibleHistory(origin,p,seq);
            std::vector<Move> bans;
            std::string token;
            while(in>>token) bans.push_back(parseMove(token));
            auto start=Clock::now();

            auto result=graph.solve(p,history,bans,ms);
            if(!result) {std::cout<<"limit"<<std::endl;continue;}
            auto elapsed=std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now()-start).count();
            std::cout<<"ok "<<result->move.code()<<" "<<result->score<<" "<<result->distance<<" "<<elapsed<<" "<<result->positions<<" "<<result->cached<<std::endl;
        } catch(const std::exception& e) {std::cout<<"error "<<e.what()<<std::endl;}
    }
}
