import ExpoModulesCore
import Foundation

public final class JieqiEngineModule: Module {
  private let engine = JQEngineBridge()
  private let queue = DispatchQueue(label: "jieqi.search", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("JieqiEngine")
    Function("begin") { self.engine.beginRequest() }
    Function("cancel") { (request: Int) in self.engine.cancelRequest(request) }
    AsyncFunction("search") { (request: Int, input: String) -> String in
      return self.engine.search(input, request: request)
    }.runOnQueue(queue)
    AsyncFunction("searchV2") { (request: Int, input: String, profile: String, timeMs: Int) -> String in
      return self.engine.searchV2(input, profile: profile, timeMs: timeMs, request: request)
    }.runOnQueue(queue)
    OnAppEntersBackground { self.engine.cancelAll() }
    OnDestroy { self.engine.cancelAll() }
  }
}
