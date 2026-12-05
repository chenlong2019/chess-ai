
export class PositionNode {

    constructor() {
        this.isPosition = true

        this.depth = 0
        this.ply = 0

        this.hash = 0

        this.alpha = 0
        this.beta = 0

        this.score = null
        this.scores = []

        this.bestMove = null

        this.ttHit = false
        this.ttCut = false

        this.edges = []
        this.searchPipeline = []
    }

    appendSarch(item) {
        this.searchPipeline.push(item)
    }
    appendSores(score) {
        this.scores.push(score)
    }

}
export class MoveEdge {

    constructor() {
        this.isEdge = true
        this.move = ''
        this.moveName = ''

        this.index = 0

        this.searchType = ""
        this.searchPipeline = []
        this.reduction = 0

        this.score = null
        this.scores = []

        this.cutoff = false

        this.child = null

    }
    appendSearch(item) {
        this.searchPipeline.push(item)
    }
    appendSores(score) {
        this.scores.push(score)
    }
}

export class TraceNode {

    constructor() {

        this.depth = 0
        this.ply = 0

        this.move = null

        this.alpha = 0
        this.beta = 0
        this.ttDepthConflict = 0
        this.ttBestMove = 0
        this.repetitionHits = 0
        this.ttBoundCut = 0
        this.lmrReduce = 0
        this.cutofftt = 0
        this.cutoffcapture = 0
        this.cutoffkiller = 0
        this.history = 0
        this.cutoffother = 0
        this.betaCut = 0
        this.score = null

        this.searchType = ""

        this.reduction = 0

        this.ttHits = 0
        this.nodes = 0
        this.ttBadMove = 0
        this.ttDepthConflict = 0
        this.ttBoundCut = 0
        this.repetitionHits = new Map()
        this.lower = 0
        this.upper = 0
        this.exact = 0
        this.ttBoundCut = 0
        this.cutoff = false

        this.children = []
        this.edges = []

    }

}

export class SearchTrace {

    constructor() {
        this.depth = 0
        this.ply = 0

        this.move = null

        this.alpha = 0
        this.beta = 0
        this.ttDepthConflict = 0
        this.ttBestMove = 0
        this.repetitionHits = 0
        this.ttBoundCut = 0
        this.lmrReduce = 0
        this.cutofftt = 0
        this.cutoffcapture = 0
        this.cutoffkiller = 0
        this.history = 0
        this.cutoffother = 0
        this.betaCut = 0
        this.score = null

        this.searchType = ""

        this.reduction = 0

        this.ttHits = 0
        this.nodes = 0
        this.ttBadMove = 0
        this.ttDepthConflict = 0
        this.ttBoundCut = 0
        this.repetitionHits = new Map()
        this.lower = 0
        this.upper = 0
        this.exact = 0
        this.ttBoundCut = 0
        this.cutoff = false
        this.root = new PositionNode()
        this.maxDepth = 0
        this.stack = [this.root]
        this.valid = this.validate

    }
    validate(node = this.root) {
        for (const child of node.children) {
            if (child.ply !== node.ply + 1) {
                throw new Error(
                    `Invalid tree: parent ply=${node.ply}, child ply=${child.ply}`
                )
            }
            this.validate(child)
        }
    }


}
