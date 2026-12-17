#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

// Offline Pikafish engine, compiled into the same static framework as
// XQEngineBridge. The NNUE network is read from the app's Documents folder
// (populated through iOS file sharing), never downloaded at runtime.
@interface XQPikafishBridge : NSObject
- (NSInteger)beginRequest;
- (void)cancelRequest:(NSInteger)request;
- (void)cancelAll;
- (NSDictionary *)search:(NSDictionary *)input request:(NSInteger)request
    NS_SWIFT_NAME(search(_:request:));
@end

NS_ASSUME_NONNULL_END
