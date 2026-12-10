import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const exe = join(root, 'modules/xiangqi-engine/build/release/chess-cpp.exe')
const nnue = join(root, 'modules/xiangqi-engine/models/xiangqi-v3.nnue')
const budget = Number(process.env.CHESS_BENCH_MS ?? 1000)
const threads = Number(process.env.CHESS_BENCH_THREADS ?? 1)
const allVariants = {
    algorithms: [],
    noAspiration: ['--no-aspiration'],
}
const selectedVariants=(process.env.CHESS_BENCH_VARIANTS??'algorithms,noAspiration').split(',').filter(Boolean)
const variants=Object.fromEntries(selectedVariants.map(name=>{
    if(!allVariants[name]) throw Error(`unknown benchmark variant: ${name}`)
    return [name,allVariants[name]]
}))
const groups = readFileSync(join(root, 'docs/xiangqi-web-turns.jsonl'), 'utf8')
    .trim().split(/\r?\n/).map(line => JSON.parse(line))
const positions = []
for (const group of groups) {
    const rows = group.rows
    for (const index of [...new Set([2, Math.floor(rows.length/2), rows.length-2])]) {
        if (rows[index]) positions.push({file:group.file, ...rows[index]})
    }
}

function parse(output) {
    const values = Object.fromEntries(output.split(/\s+/).filter(Boolean).reduce((pairs, token, i, words) => {
        if (i % 2 === 0) pairs.push([token, words[i+1]])
        return pairs
    }, []))
    return Object.fromEntries(Object.entries(values).map(([key, value]) => [key,
        /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : value]))
}
function ratio(a, b) { return b ? a / b : 0 }
const runs = []
for (const position of positions) for (const [variant, flags] of Object.entries(variants)) {
    const args = ['search', position.board, position.turn, '32', String(budget), String(threads),
        '--profile', ...flags]
    if (existsSync(nnue)) args.push('--nnue', nnue)
    const started = performance.now()
    const output = execFileSync(exe, args, {
        cwd:root, encoding:'utf8', timeout:budget+10000, windowsHide:true,
        env:{...process.env, CHESS_CPP_STABLE_ROOT:'1'},
    })
    const parsed = parse(output.split(/\r?\n/)[0])
    const stats = parse(output.split(/\r?\n/)[1] ?? '')
    runs.push({
        variant, file:position.file, ply:position.ply, turn:position.turn, budget,
        ...parsed, wallMs:Math.round(performance.now()-started),
        qnodes:stats.qnodes, mainExpanded:stats.main_expanded,
        ttProbes:stats.tt_probes, ttHits:stats.tt_hits, ttCutoffs:stats.tt_cutoffs,
        nullTries:stats.null_tries, nullCutoffs:stats.null_cutoffs,
        razorTries:stats.razor_tries, razorCuts:stats.razor_cuts,
        futilityPrunes:stats.futility_prunes, lmpPrunes:stats.lmp_prunes,
        singularTries:stats.singular_tries, singularExtensions:stats.singular_extensions,
        fcr:ratio(stats.first_move_cutoffs, stats.beta_cutoffs),
        betaCutoff:ratio(stats.beta_cutoffs, stats.main_expanded),
        ttCut:ratio(stats.tt_cutoffs, stats.tt_probes),
        ttHit:ratio(stats.tt_hits, stats.tt_probes),
        lmrResearch:ratio(stats.lmr_researches, stats.lmr_trials),
        pvsResearch:ratio(stats.pvs_researches, stats.pvs_trials),
        qRatio:ratio(stats.qnodes, parsed.nodes),
        nullCut:ratio(stats.null_cutoffs, stats.null_tries),
        razorCut:ratio(stats.razor_cuts, stats.razor_tries),
        singularRate:ratio(stats.singular_extensions, stats.singular_tries),
        evalShare:ratio(stats.qeval_ns, parsed.ms*1e6),
    })
}
function summarize(rows) {
    const mean = key => rows.reduce((sum,row) => sum+Number(row[key] ?? 0), 0)/Math.max(1,rows.length)
    return {runs:rows.length, depth:mean('depth'), seldepth:mean('seldepth'), nps:mean('nps'),
        ebf:mean('ebf'), fcr:mean('fcr'), betaCutoff:mean('betaCutoff'), ttCut:mean('ttCut'),
        ttHit:mean('ttHit'), lmrResearch:mean('lmrResearch'), pvsResearch:mean('pvsResearch'),
        qRatio:mean('qRatio'), nullCut:mean('nullCut'), razorCut:mean('razorCut'),
        singularRate:mean('singularRate'), evalShare:mean('evalShare'), ms:mean('ms')}
}
const summary = Object.fromEntries(Object.keys(variants).map(variant => [variant,
    summarize(runs.filter(row => row.variant === variant))]))
const report = {
    generatedAt:new Date().toISOString(), budget, threads, logical:availableParallelism(),
    evaluator:existsSync(nnue)?'xiangqi-v3.nnue':'classical', positions:positions.length,
    summary, runs,
}
const out = join(root, `play/benchmarks/xiangqi-cpp-algorithms-${new Date().toISOString().slice(0,10)}.json`)
mkdirSync(dirname(out), {recursive:true})
writeFileSync(out, JSON.stringify(report, null, 2)+'\n')
console.log(JSON.stringify({out, budget, threads, summary}, null, 2))
