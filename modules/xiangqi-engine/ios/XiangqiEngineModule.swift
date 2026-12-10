import ExpoModulesCore

public final class XiangqiEngineModule: Module {
  private let engine = XQEngineBridge()
  private let queue = DispatchQueue(label: "xiangqi.search", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("XiangqiEngine")
    Constant("hintMaxDepth") { 64 }
    Function("begin") { self.engine.beginRequest() }
    Function("cancel") { (request: Int) in self.engine.cancelRequest(request) }
    AsyncFunction("search") { (request: Int, input: [String: Any]) -> [String: Any] in
      return self.engine.search(input, request: request) as? [String: Any] ?? ["error": "Invalid engine response"]
    }.runOnQueue(queue)
    OnAppEntersBackground {
      self.engine.cancelAll()
      self.queue.async { self.engine.clearCache() }
    }
    OnDestroy { self.engine.cancelAll() }
  }
}
