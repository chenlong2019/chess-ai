import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { legalTargets } from '../../jieqi-engine/rules.ts';
import { capturedKinds, rookUnderCannon } from '../../jieqi-engine/tests/rookSafety.mjs';
import { DEFAULT_TIME_MS, observe, nativeInput } from '../js/engine.ts';
import { batch, executable } from './process.mjs';
import { opening, round } from './series.mjs';

const { values } = parseArgs({ options: { ms: { type: 'string' }, iterations: { type: 'string' } } });
assert.ok(!values.ms || !values.iterations, '请指定一种预算');
const iterations = Number(values.iterations ?? 0);
const ms = Number(values.ms ?? DEFAULT_TIME_MS);
assert.ok(Number.isInteger(ms) && ms > 0 && ms <= 60000);
assert.ok(!values.iterations || Number.isInteger(iterations) && iterations > 0 && iterations <= 10000000);
const rates = JSON.parse(execFileSync(executable('jq2-bench'), [], { encoding: 'utf8', windowsHide: true }));
const engine = batch(iterations ? ['--iterations', String(iterations)] : ['--ms', String(ms)], true);
const reports = [];
try {
  for (const [label, game] of [['opening', opening(19, false)], ['open', opening(19, true)],
    ...capturedKinds.map(kind => [`rook-${kind}`, rookUnderCannon(kind)])]) {
    const view = observe(game);
    const report = await engine.search(nativeInput(view));
    assert.ok(legalTargets(view, report.best.from).includes(report.best.to));
    assert.equal(report.candidates.reduce((n, c) => n + c.visits, 0), report.simulations);
    if (iterations) assert.equal(report.simulations, iterations);
    const { best, samples, simulations, nodes, depth, elapsedMs, branches, localNodes, priorDepth, priorNodes, threatProbes } = report;
    reports.push({ label, best, samples, simulations, elapsedMs: round(elapsedMs), nodes, depth,
      branching: round(branches / nodes), simulationsPerSecond: Math.round(1000 * simulations / elapsedMs),
      localNodes, priorDepth, priorNodes, threatProbes, overrun: !iterations && elapsedMs > ms });
  }
} finally { await engine.close(); }
console.log(JSON.stringify({ budget: iterations ? { iterations } : { ms }, rates, reports,
  meanMs: round(reports.reduce((n, r) => n + r.elapsedMs, 0) / reports.length),
  timeOverruns: reports.filter(r => r.overrun).length, illegal: 0,
  rookCapturesHorse: reports.slice(2).filter(({ best }) => best.from === 49 && best.to === 51).length }, null, 2));
