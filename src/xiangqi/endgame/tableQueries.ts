import { afterMove, opposite, readBoard, type EndgameLookup, type Problem } from './library';
import { quickTableMove } from './ruleProof';
import { hasSafety, supportsTablebase, type createTablebase } from './tablebase';
import type { Answer } from './training';

// All decisions (including history and safety checks) use the same reader on
// mobile and web. Only the storage and scheduling of table downloads differ.
export function createTableQueries(getTables: () => ReturnType<typeof createTablebase>) {
  // Only for a legal first answer from a fresh diagram. A one-sided bound
  // describes what is guaranteed, never an exact result or a test verdict.
  function practiceSafety(problem:Problem,answer:Answer) {
    if (problem.pieces!==5 || answer.id!==problem.id || answer.verdict!=='unknown' || !answer.code) return;
    const {setup,turn}=problem.study;
    const {readSlot}=getTables();
    if (answer.actual===-1 && answer.expected===undefined && hasSafety(readSlot(readBoard(setup),turn),true))
      return 'betterMove';
    if (answer.actual!==undefined) return;
    const child=readSlot(readBoard(afterMove(setup,answer.code)),opposite(turn));
    if (hasSafety(child,false)) return 'canHold';
  }

  function lookupTable([board,turn,history,banned]:Parameters<EndgameLookup>,checkRules:boolean) {
    if (banned.length || !supportsTablebase(board,turn)) return;
    const store=getTables();
    const exact=store.probe(board,turn,history,banned);
    if (exact || !checkRules) return exact;
    return quickTableMove(store.readSlot,board,turn,history,banned);
  }

  // Study previews can run during render. Only a live AI turn gets a bounded
  // follow-up search when the direct table answer cannot be reused.
  const localTablebase: EndgameLookup = (...args) => lookupTable(args,false);
  const gameTablebase: EndgameLookup = (...args) => lookupTable(args,true);
  return { localTablebase, gameTablebase, practiceSafety };
}
