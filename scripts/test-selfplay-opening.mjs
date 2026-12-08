import assert from 'node:assert/strict'
import test from 'node:test'
import { advance, replay } from './strength-replay.mjs'
import { chineseChessAI } from '../src/xiangqi/engine/chess-ai.js'
import { moveKey } from '../src/xiangqi/engine/repetition.js'
import { selfplayOpenings } from '../src/xiangqi/engine/selfplay-openings.js'
import { chooseSelfplayOpening, openingMoveCode, selfplayOpeningMove } from '../src/xiangqi/engine/selfplay-opening.js'

const start = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321'
const newGame = () => replay({ start, board:start, red:true, history:[] })
const keyOf = moves => moves.join(' ')

function next(key, game, bans = new Map()) {
    return selfplayOpeningMove(key, game.history, game.board, game.red ? 'red' : 'black', bans)
}

function code(move) {
    assert.ok(move, 'expected an opening move')
    return '' + move.from.col + move.from.row + move.to.col + move.to.row
}

test('every self-play line gives legal moves from the standard board and exits at its end', () => {
    const keys = selfplayOpenings.map(line => keyOf(line.moves))
    assert.equal(new Set(keys).size, keys.length)
    for (const { name, moves } of selfplayOpenings) {
        const game = newGame()
        const key = keyOf(moves)
        for (const expected of moves) {
            const actual = code(next(key, game))
            assert.equal(actual, expected, name)
            advance(game, actual) // Verifies mover, ownership and board legality.
        }
        assert.equal(next(key, game), null, name)
    }
})

test('new games vary their opening and skip the previous first move and its mirror', () => {
    const game = newGame()
    const firstMoves = new Set(selfplayOpenings.map(line => line.moves[0]))
    const rolls = [0, 0.25, 0.5, 0.75, 0.999999]
    const chosen = rolls.map(roll => code(next(chooseSelfplayOpening(undefined, () => roll), game)))
    assert.ok(new Set(chosen).size > 1)
    for (const previousFirst of firstMoves) {
        const [fx, fy, tx, ty] = Array.from(previousFirst, Number)
        const mirror = `${8 - fx}${fy}${8 - tx}${ty}`
        for (const roll of rolls) {
            const selected = chooseSelfplayOpening(previousFirst, () => roll)
            const first = code(next(selected, game))
            assert.ok(firstMoves.has(first))
            assert.notEqual(first, previousFirst)
            assert.notEqual(first, mirror)
        }
    }
})

test('black-first games use the same legal lines from the opposite side', () => {
    for (const { moves } of selfplayOpenings) {
        const game = newGame()
        game.red = false
        for (const [fx, fy, tx, ty] of moves) {
            const actual = code(next(keyOf(moves), game))
            assert.equal(actual, `${fx}${9 - Number(fy)}${tx}${9 - Number(ty)}`)
            advance(game, actual)
        }
        const first = game.history[0]
        assert.equal(openingMoveCode(first.move, first.turn), moves[0])
        assert.equal(next(keyOf(moves), game), null)
    }
})

test('the JS engine can search after the self-play prefix even when its ordinary book continues', () => {
    const game = newGame()
    const key = chooseSelfplayOpening(undefined, () => 0)
    let planned
    while ((planned = next(key, game))) advance(game, code(planned))
    const options = { maxDepth: 1, timeLimit: 2000 }
    const ordinary = chineseChessAI(game.board, game.red, options)
    assert.equal(ordinary?.book, true)
    const searched = chineseChessAI(game.board, game.red, { ...options, book: false })
    assert.ok(searched && !searched.book)
    advance(game, `${searched.fx}${searched.fy}${searched.tx}${searched.ty}`)
})

test('restoring a saved line or undoing a ply resumes the same opening', () => {
    const game = newGame()
    const key = chooseSelfplayOpening(undefined, () => 0.3)
    advance(game, code(next(key, game)))
    const undone = structuredClone(game)
    const reply = code(next(key, game))
    advance(game, reply)
    const restored = structuredClone(game)
    assert.equal(code(next(key, restored)), code(next(key, game)))
    assert.equal(code(next(key, undone)), reply)
})

test('a prohibited move, a deviation or an unknown saved key falls back to search', () => {
    const game = newGame()
    const key = chooseSelfplayOpening(undefined, () => 0)
    const first = code(next(key, game))
    const banned = new Map([[moveKey(...Array.from(first, Number)), '长将']])
    assert.equal(next(key, game, banned), null)
    assert.equal(next('unrecognized', game), null)
    const custom = structuredClone(game)
    custom.board[0][0] = 0
    assert.equal(next(key, custom), null)
    const alternative = selfplayOpenings.find(line => line.moves[0] !== first)
    advance(game, alternative.moves[0])
    assert.equal(next(key, game), null)
})
