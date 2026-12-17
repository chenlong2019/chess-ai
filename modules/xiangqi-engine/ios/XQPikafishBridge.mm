#import "XQPikafishBridge.h"

#include "../pikafish/engine.h"
#include "../pikafish/misc.h"
#include "../pikafish/score.h"
#include "../pikafish/search.h"
#include "../pikafish/types.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>

namespace {
using Clock = std::chrono::steady_clock;
namespace SF = Stockfish;

// Project board codes 1..7 are red, 8..14 black (kind = p > 7 ? p - 7 : p).
// Pikafish PieceToChar is " RACPNBK racpnbk", so the project kind order
// R N B A K C P maps onto R N B A K C P with the corresponding letter.
const char kPieceChar[15] = {'0', 'R', 'N', 'B', 'A', 'K', 'C', 'P',
                             'r', 'n', 'b', 'a', 'k', 'c', 'p'};

int pieceCode(char ch) {
    if (ch >= '0' && ch <= '9') return ch - '0';
    if (ch >= 'a' && ch <= 'e') return 10 + ch - 'a';
    return -1;
}

// The project's 10x9 hex board has rows top (black home rank, FEN rank 9)
// to bottom (red home rank, FEN rank 0), so FEN keeps the input row order.
// Pikafish counts 120 half-moves before the rule draw, the project 60, hence *2.
NSString *ucciFen(NSString *board, BOOL black, int quietPlies) {
    if (board.length != 99) return nil;
    const char *s = [board UTF8String];
    NSMutableString *fen = [NSMutableString string];
    for (int fy = 0; fy < 10; ++fy) {
        int empty = 0;
        for (int fx = 0; fx < 9; ++fx) {
            const int p = pieceCode(s[fy * 10 + fx]);
            if (p < 0 || p > 14) return nil;
            if (p == 0) { ++empty; continue; }
            if (empty) { [fen appendFormat:@"%d", empty]; empty = 0; }
            [fen appendFormat:@"%c", kPieceChar[p]];
        }
        if (empty) [fen appendFormat:@"%d", empty];
        if (fy != 9) [fen appendString:@"/"];
    }
    [fen appendFormat:@" %@ - - %d 1", black ? @"b" : @"w",
                      std::min(119, std::max(0, quietPlies) * 2)];
    return fen;
}

// UCCI "e2c0" -> project "fx fy tx ty", where fy/ty are zero-based rows
// from the top and UCCI ranks run 0..9 from the red home rank upwards.
NSString *projectMove(NSString *uci) {
    if (uci.length != 4) return nil;
    const int fx = [uci characterAtIndex:0] - 'a';
    const int r1 = [uci characterAtIndex:1] - '0';
    const int tx = [uci characterAtIndex:2] - 'a';
    const int r2 = [uci characterAtIndex:3] - '0';
    if (fx < 0 || fx > 8 || tx < 0 || tx > 8 || r1 < 0 || r1 > 9 || r2 < 0 || r2 > 9) return nil;
    return [NSString stringWithFormat:@"%d%d%d%d", fx, 9 - r1, tx, 9 - r2];
}

struct Snapshot {
    std::string bestmove;
    int score = 0;
    int depth = 0;
    std::uint64_t nodes = 0;
};

void setOption(SF::Engine &engine, const std::string &name, const std::string &value) {
    std::istringstream is("name " + name + " value " + value);
    engine.get_options().setoption(is);
}
}  // namespace

@implementation XQPikafishBridge {
    std::unique_ptr<SF::Engine> _engine;
    std::atomic<SF::Engine *> _enginePtr;
    std::mutex _serial;
    std::mutex _requests;
    std::atomic<NSInteger> _generation;
    std::shared_ptr<std::atomic<bool>> _active;
}

- (instancetype)init {
    if ((self = [super init])) {
        _generation.store(0);
        _enginePtr.store(nullptr);
    }
    return self;
}

- (NSInteger)beginRequest {
    std::lock_guard<std::mutex> lock(_requests);
    if (_active) {
        _active->store(true);
        if (auto *engine = _enginePtr.load()) engine->stop();
    }
    return ++_generation;
}

- (void)cancelAll { [self beginRequest]; }

- (void)cancelRequest:(NSInteger)request {
    std::lock_guard<std::mutex> lock(_requests);
    if (_generation.load() == request) {
        ++_generation;
        if (_active) _active->store(true);
        if (auto *engine = _enginePtr.load()) engine->stop();
    }
}

- (void)ensureEngine {
    if (_engine) return;
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *docs = NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES).firstObject;
    NSString *net = [docs stringByAppendingPathComponent:@"pikafish.nnue"];
    // A bundled network (B1-style build) is preferred when file sharing was skipped.
    if (![fm fileExistsAtPath:net]) {
        NSString *bundled = [NSBundle.mainBundle pathForResource:@"pikafish" ofType:@"nnue"];
        if (bundled) net = bundled;
    }
    if (![fm fileExistsAtPath:net]) {
        NSArray<NSString *> *entries = [fm contentsOfDirectoryAtPath:docs error:nil] ?: @[];
        NSMutableArray<NSString *> *listed = [NSMutableArray array];
        for (NSString *entry in entries) {
            if (listed.count >= 8) break;
            NSDictionary *attrs = [fm attributesOfItemAtPath:[docs stringByAppendingPathComponent:entry] error:nil];
            [listed addObject:[NSString stringWithFormat:@"%@ (%llu B)",
                               entry, [attrs[NSFileSize] unsignedLongLongValue]]];
        }
        std::string detail = listed.count
          ? "；Documents 内现有 " + std::to_string(entries.count) + " 项：" +
            std::string([[listed componentsJoinedByString:@", "] UTF8String])
          : "；Documents 当前为空";
        throw std::runtime_error("缺少 pikafish.nnue：请通过「文件」App 或 iTunes 文件共享，"
                                 "把 50,308,806 字节的 pikafish.nnue 放到 " +
                                 std::string([docs UTF8String]) + detail);
    }

    // Passing the network path as argv0 makes Engine's binaryDirectory point
    // at Documents, so get_default_network() loads pikafish.nnue during
    // construction. This avoids load_network_from_stream()'s extra 61 MiB copy.
    auto engine = std::make_unique<SF::Engine>(std::filesystem::path([net fileSystemRepresentation]));
    engine->set_on_verify_network([](std::string_view) {});
    // Restrict resident memory: NNUE already costs ~61 MiB on iOS.
    setOption(*engine, "Threads", "1");
    setOption(*engine, "Hash", "8");
    // Patched Network::verify() throws instead of exit() when loading failed.
    engine->verify_network();
    engine->search_clear();

    _engine = std::move(engine);
    _enginePtr.store(_engine.get());
}

- (NSDictionary *)search:(NSDictionary *)input request:(NSInteger)request {
    std::lock_guard<std::mutex> serial(_serial);
    try {
        auto cancel = std::make_shared<std::atomic<bool>>(false);
        {
            std::lock_guard<std::mutex> lock(_requests);
            if (request != _generation.load()) return @{@"error": @"cancelled"};
            _active = cancel;
        }
        const auto start = Clock::now();
        [self ensureEngine];
        if (cancel->load()) return @{@"error": @"cancelled"};

        NSString *board = input[@"board"];
        if (![board isKindOfClass:[NSString class]]) throw std::invalid_argument("invalid board");
        const BOOL black = [input[@"black"] boolValue];
        const int quietPlies = [input[@"quietPlies"] intValue];
        NSString *fen = ucciFen(board, black, quietPlies);
        if (!fen) throw std::invalid_argument("invalid board encoding");

        int budget = std::clamp([input[@"timeMs"] intValue], 1, 60000);
        NSNumber *hintDepth = input[@"hintDepth"];
        if (hintDepth && [hintDepth isKindOfClass:[NSNumber class]])
            throw std::invalid_argument("Pikafish engine does not support fixed-depth hints");

        auto err = _engine->set_position([fen UTF8String], {});
        if (err.has_value()) throw std::runtime_error("invalid position: " + std::string([fen UTF8String]));

        auto snapshot = std::make_shared<Snapshot>();
        _engine->set_on_start([] {});
        _engine->set_on_iter([](const SF::Engine::InfoIter &) {});
        _engine->set_on_update_no_moves([](const SF::Engine::InfoShort &) {});
        _engine->set_on_update_full([snapshot](const SF::Engine::InfoFull &info) {
            snapshot->depth = info.depth;
            snapshot->nodes = info.nodes;
            if (info.score.is<SF::Score::InternalUnits>())
                snapshot->score = info.score.get<SF::Score::InternalUnits>().value;
            else if (info.score.is<SF::Score::Mate>())
                snapshot->score = info.score.get<SF::Score::Mate>().plies > 0 ? 100000 : -100000;
        });
        _engine->set_on_bestmove([snapshot](std::string_view best, std::string_view) {
            snapshot->bestmove.assign(best);
        });

        SF::Search::LimitsType limits;
        limits.movetime = budget;
        limits.startTime = SF::now();
        _engine->go(limits);
        _engine->wait_for_search_finished();

        if (cancel->load()) return @{@"error": @"cancelled"};
        NSString *move = projectMove([NSString stringWithUTF8String:snapshot->bestmove.c_str()]);
        if (!move) throw std::runtime_error("Pikafish returned no best move");
        const int elapsedMs = int(std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - start).count());
        // score is in Pikafish internal units and is NOT comparable with the
        // project's own evaluation; it is only displayed as a relative number.
        return @{@"move": move, @"score": @(snapshot->score), @"depth": @(snapshot->depth),
                 @"nodes": @(snapshot->nodes), @"threads": @1, @"elapsedMs": @(elapsedMs)};
    } catch (const std::exception &e) {
        return @{@"error": @(e.what())};
    }
}
@end
