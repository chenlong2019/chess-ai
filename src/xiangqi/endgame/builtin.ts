import raw from './positions.json';
import { createLibrary, lookupEndgame, type EndgameLookup, type EndgameLibrary, type Pack } from './library';
import { createTablebase, type StudyTablePack, type TablePack } from './tablebase';
import { createTableQueries } from './tableQueries';

export function prepareLibrary() { return undefined; }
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

const { gameTablebase, localTablebase, practiceSafety } = createTableQueries(offlineTables);
export { localTablebase, practiceSafety };
export const localEndgame: EndgameLookup = (...args) =>
  gameTablebase(...args) ?? lookupEndgame(endgames(),...args);
