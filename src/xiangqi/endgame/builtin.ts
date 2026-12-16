import raw from './positions.json';
import { afterMove, createLibrary, lookupEndgame, opposite, readBoard, type EndgameLookup, type EndgameLibrary, type Pack, type Problem } from './library';
import { createTablebase, hasSafety, supportsTablebase, type StudyTablePack, type TablePack } from './tablebase';
import type { Answer } from './training';
import { quickTableMove } from './ruleProof';

export const pack = raw as unknown as Pack;
let instance: EndgameLibrary | undefined;
export function endgames() {
  return instance ??= createLibrary(pack);
}

let tables: ReturnType<typeof createTablebase> | undefined;
function offlineTables() {
  // Metro resolves the static path, but no table module is initialised during
  // startup, opening play or an unassisted engine benchmark.
  return tables ??= createTablebase(require('./tablebase-data.json') as TablePack,
    require('./tablebase-studies.json') as StudyTablePack,
    () => require('./tablebase-horse-guards.json') as TablePack);
}

// Only for a legal first answer from a fresh diagram. A one-sided bound
// describes what is guaranteed, never an exact result or a test verdict.
export function practiceSafety(problem:Problem,answer:Answer) {
  if (problem.pieces!==5 || answer.id!==problem.id || answer.verdict!=='unknown' || !answer.code) return;
  const {setup,turn}=problem.study;
  const {readSlot}=offlineTables();
  if (answer.actual===-1 && answer.expected===undefined && hasSafety(readSlot(readBoard(setup),turn),true))
    return 'betterMove';
  if (answer.actual!==undefined) return;
  const child=readSlot(readBoard(afterMove(setup,answer.code)),opposite(turn));
  if (hasSafety(child,false)) return 'canHold';
}

function lookupTable([board,turn,history,banned]:Parameters<EndgameLookup>,checkRules:boolean) {
  if (banned.length || !supportsTablebase(board,turn)) return;
  const store=offlineTables();
  const exact=store.probe(board,turn,history,banned);
  if (exact || !checkRules) return exact;
  return quickTableMove(store.readSlot,board,turn,history,banned);
}

// Study previews can run during render. Only a live AI turn gets a bounded
// follow-up search when the direct table answer cannot be reused.
export const localTablebase: EndgameLookup = (...args) => lookupTable(args,false);

export const localEndgame: EndgameLookup = (...args) =>
  lookupTable(args,true) ?? lookupEndgame(endgames(),...args);
