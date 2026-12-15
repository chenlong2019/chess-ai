import { decodeCbl } from '../cbl';
import type { GameRecord } from '../recordFormat';
import { compactStudy, type Notes, type Pack } from './library';

/** Attach commentary locally, never changing positions, proofs or answer keys. */
export function extractNotes(bytes: Uint8Array, pack: Pack) {
  const {games} = decodeCbl(bytes);
  const notes: Record<number, Notes> = {};
  for (const study of pack.studies) {
    const game = games[study.number - 1];
    const mismatch = () => Error(`第 ${study.number} 局与题库不符，请选择生成题库的《${pack.name}》CBL 文件`);
    if (!game?.plies) throw mismatch();
    const record: GameRecord = JSON.parse(game.body);
    const row = compactStudy(record, study.number);
    if (study.setup !== row.setup || study.turn !== row.turn || study.main !== row.main ||
        JSON.stringify(study.branches) !== JSON.stringify(row.branches)) throw mismatch();
    notes[study.number] = {title:game.title, main:record.annotations,
      branches:record.variations?.map(v => v.annotations ?? null)};
  }
  return notes;
}
