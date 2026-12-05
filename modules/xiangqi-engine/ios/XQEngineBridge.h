#import <Foundation/Foundation.h>
NS_ASSUME_NONNULL_BEGIN
@interface XQEngineBridge : NSObject
- (NSInteger)beginRequest;
- (void)cancelRequest:(NSInteger)request;
- (void)cancelAll;
- (void)clearCache;
- (NSDictionary *)search:(NSDictionary *)input request:(NSInteger)request
    NS_SWIFT_NAME(search(_:request:));
@end
NS_ASSUME_NONNULL_END
