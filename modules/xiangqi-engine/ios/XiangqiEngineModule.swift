import ExpoModulesCore

public final class XiangqiEngineModule: Module {
  private let engine = XQEngineBridge()
  private let pikafish = XQPikafishBridge()
  // A second engine instance keeps the on-board score search independent of
  // playing / MultiPV hints, matching the web service's dedicated score pool.
  // Its own serial queue is required: sharing `queue` would serialize both
  // bridges and the score search would still cancel the playing AI.
  private let pikafishScore = XQPikafishBridge()
  private let queue = DispatchQueue(label: "xiangqi.search", qos: .userInitiated)
  private let scoreQueue = DispatchQueue(label: "xiangqi.score", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("XiangqiEngine")
    Constant("hintMaxDepth") { 64 }
    Constant("usesPikafish") { true }
    // Older native builds ignore the `moves` field, so the TS layer falls back
    // to the one-shot MultiPV ranking when this constant is absent.
    Constant("pikafishCandidateMoves") { true }
    Function("begin") { self.engine.beginRequest() }
    Function("cancel") { (request: Int) in self.engine.cancelRequest(request) }
    AsyncFunction("search") { (request: Int, input: [String: Any]) -> [String: Any] in
      return self.engine.search(input, request: request) as? [String: Any] ?? ["error": "Invalid engine response"]
    }.runOnQueue(queue)
    Function("pikafishBegin") { self.pikafish.beginRequest() }
    Function("pikafishCancel") { (request: Int) in self.pikafish.cancelRequest(request) }
    AsyncFunction("searchPikafish") { (request: Int, input: [String: Any]) -> [String: Any] in
      return self.pikafish.search(input, request: request) as? [String: Any] ?? ["error": "Invalid engine response"]
    }.runOnQueue(queue)
    Function("pikafishScoreBegin") { self.pikafishScore.beginRequest() }
    Function("pikafishScoreCancel") { (request: Int) in self.pikafishScore.cancelRequest(request) }
    AsyncFunction("searchPikafishScore") { (request: Int, input: [String: Any]) -> [String: Any] in
      return self.pikafishScore.search(input, request: request) as? [String: Any] ?? ["error": "Invalid engine response"]
    }.runOnQueue(scoreQueue)
    OnAppEntersBackground {
      self.engine.cancelAll()
      self.pikafish.cancelAll()
      self.pikafishScore.cancelAll()
      self.queue.async { self.engine.clearCache() }
    }
    OnDestroy {
      self.engine.cancelAll()
      self.pikafish.cancelAll()
      self.pikafishScore.cancelAll()
    }
  }
}
