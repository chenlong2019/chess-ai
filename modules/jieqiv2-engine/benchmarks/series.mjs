import { createGame } from '../../jieqi-engine/rules.ts';
import { createAIGame, defaultAI } from '../../jieqi-engine/ai/match.ts';

export function opening(seed, open) {
  // Same generator and opening filters as the previous engine's paired matches.
  let state = seed;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  return open ? createAIGame({ ...defaultAI, open: true }, random) : createGame(random);
}

export const round = value => Math.round(value * 1000) / 1000;

export function results(scores) {
  const pairs = scores.length / 2;
  const paired = Array.from({ length: pairs }, (_, i) => (scores[i * 2] + scores[i * 2 + 1]) / 2);
  const mean = paired.reduce((s, v) => s + v, 0) / pairs;
  const dispersion = paired.reduce((s, v) => s + (v - mean) ** 2, 0);
  const margin = 1.96 * Math.sqrt(dispersion / (pairs * (pairs - 1)));
  const counts = list => [1, 0.5, 0].map(v => list.filter(p => p === v).length);
  return { wdl: counts(scores), asRed: counts(scores.filter((_, i) => i % 2 === 0)),
    asBlack: counts(scores.filter((_, i) => i % 2 === 1)), score: round(mean),
    pairedApprox95: pairs < 2 || !dispersion ? null : [round(Math.max(0, mean - margin)), round(Math.min(1, mean + margin))] };
}
