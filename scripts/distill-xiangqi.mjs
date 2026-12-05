// node scripts/distill-xiangqi.mjs [teacher.jsonl] [--matches]
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { replay, advance, input } from './strength-replay.mjs'
import { pawnWeights } from '../src/xiangqi/engine/evaluate/pawn-weights.js'

const args = process.argv.slice(2)
const labels = args.find(arg => !arg.startsWith('--')) ?? new URL('./strength-cases.jsonl', import.meta.url)
const cases = (await readFile(labels, 'utf8')).replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(JSON.parse)
const engineDir = fileURLToPath(new URL('../src/xiangqi/engine/', import.meta.url))
const work = await mkdtemp(join(tmpdir(), 'xiangqi-distill-'))
const depth = 3

// Fairy-Stockfish large-board UCI uses ranks 1..10, counting from Red's side.
function decode(move) {
    const m = /^([a-i])(10|[1-9])([a-i])(10|[1-9])$/.exec(move)
    assert.ok(m, move)
    return [m[1].charCodeAt(0)-97, 10-Number(m[2]), m[3].charCodeAt(0)-97, 10-Number(m[4])].join('')
}

function teacherScore(line) {
    assert.ok(Number.isFinite(line.score) && ['cp', 'mate'].includes(line.unit))
    if (line.unit === 'cp') return line.score
    return Math.sign(line.score) * (100000 - Math.abs(line.score))
}

function child(f, move) {
    const game = replay(f)
    advance(game, move)
    return { ...input(game), red: game.red, steps: game.history }
}

const pairs = []
const seen = new Set()
for (const f of cases) {
    const best = decode(f.top.pv[0])
    assert.equal(decode(f.actual.pv[0]), f.played)
    if (best === f.played || teacherScore(f.top) <= teacherScore(f.actual)) continue
    // All rows from an archived game share the ID prefix before its ply number.
    const group = f.id.replace(/-\d+$/, '')
    const key = [f.start, ...f.history, best, f.played].join(':')
    if (seen.has(key)) continue
    seen.add(key)
    pairs.push({ group, best: child(f, best), played: child(f, f.played) })
}
const groups = [...new Set(pairs.map(p => p.group))].sort()
assert.ok(groups.length >= 2, 'Need preference pairs from at least two games')
const heldOut = new Set(groups.slice(-Math.ceil(groups.length / 4)))
const train = pairs.filter(p => !heldOut.has(p.group))
const validation = pairs.filter(p => heldOut.has(p.group))

function measure(engine, data) {
    function score(p) {
        const history = p.steps.map(s => engine.positionHash(s.before, s.turn === 'red'))
        const move = engine.chineseChessAI(p.board, p.red, {
            history, banned: p.banned, maxDepth: depth, timeLimit: 10000, book: false,
            nullMove: false, lmr: false,
        })
        if (!move) return 100000
        assert.ok(move.depth === depth || engine.forcedWinDistance(move.score) !== null, 'Incomplete search')
        return -move.score
    }
    let correct = 0, loss = 0
    for (const p of data) {
        const margin = score(p.best) - score(p.played)
        correct += Number(margin > 0)
        const z = -margin / 100
        loss += Math.max(0, z) + Math.log1p(Math.exp(-Math.abs(z)))
    }
    return { pairs: data.length, correct, loss: loss/data.length }
}

try {
    await writeFile(join(work, 'package.json'), '{"type":"module"}')
    let baseline, winner
    for (const delta of [0, -20, -10, 10, 20]) {
        const weights = { home: pawnWeights.home + delta, river: pawnWeights.river + delta/2 }
        if (weights.river < 0 || weights.home < weights.river) continue
        const dir = join(work, String(delta))
        await cp(engineDir, dir, { recursive: true })
        await writeFile(join(dir, 'evaluate', 'pawn-weights.js'), 'export const pawnWeights = ' + JSON.stringify(weights) + '\n')
        const path = join(dir, 'chess-ai.js')
        const engine = await import(pathToFileURL(path))
        const training = measure(engine, train)
        console.log(JSON.stringify({ weights, training }))
        const trial = { weights, training, engine, path }
        baseline ??= trial
        if (!winner || training.loss < winner.training.loss) winner = trial
    }
    const control = measure(baseline.engine, validation)
    const result = winner === baseline ? control : measure(winner.engine, validation)
    console.log(JSON.stringify({ heldOut: [...heldOut], baseline: control, candidate: winner.weights,
        validation: result, improvedOnHoldout: result.loss < control.loss }))
    if (args.includes('--matches') && result.loss < control.loss) {
        // The existing runner reports W/L from the current production engine's side.
        const runner = fileURLToPath(new URL('./benchmark-strength-pairs.mjs', import.meta.url))
        const run = spawnSync(process.execPath, [runner, winner.path, '200'], { stdio: 'inherit' })
        if (run.error) throw run.error
        assert.equal(run.status, 0)
    }
} finally {
    await rm(work, { recursive: true, force: true })
}
