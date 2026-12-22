#import "JQEngineBridge.h"
#include "../cpp/Jieqi.hpp"
#include <atomic>
#include <exception>

@implementation JQEngineBridge {
    std::atomic<NSInteger> _generation;
}
- (instancetype)init {
    if ((self = [super init])) _generation.store(0);
    return self;
}
- (NSInteger)beginRequest { return ++_generation; }
- (void)cancelRequest:(NSInteger)request {
    const auto next = request + 1;
    _generation.compare_exchange_strong(request, next);
}
- (void)cancelAll { ++_generation; }
- (NSString *)search:(NSString *)input request:(NSInteger)request {
    try {
        const auto* generation = &_generation;
        const auto response = jieqi::analyze(input.UTF8String, true, [generation, request] {
            return generation->load() != request;
        });
        return [NSString stringWithUTF8String:response.c_str()];
    } catch (const std::exception&) {
        return @"null";
    }
}
@end
