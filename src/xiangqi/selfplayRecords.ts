import { insertRecordIfAbsent, loadRecord } from './recordLibrary';
import type { SavedRecord } from './recordLibrary.types';
import { loadSelfplayRecord, resultLabel, type SelfplayGame } from './selfplayLibrary';
import { readGameRecord, type Settings } from './useGame';

export function selfplayRecordId(batchId: string, gameId: string) {
  return `selfplay:${batchId}:${gameId}`;
}

export async function downloadSelfplayRecord(
  batchId: string, gameId: string, number: string | number | undefined, settings: Settings, signal?: AbortSignal,
) {
  const body = await loadSelfplayRecord(batchId, gameId, signal);
  const { restored } = readGameRecord(body, settings);
  const result = restored.recordResult ?? '*';
  const record: SavedRecord = {
    id: selfplayRecordId(batchId, gameId),
    title: `自对弈 · 第 ${number ?? gameId} 局 · ${resultLabel(result)} · ${batchId}`,
    saved: Date.now(),
    plies: restored.history.length,
    result: result === '1/2-1/2' ? '和棋' : '已结束',
    body,
  };
  return { record, restored };
}

export async function saveSelfplayGame(
  batchId: string, game: SelfplayGame, settings: Settings, signal?: AbortSignal,
): Promise<boolean> {
  if (await loadRecord(selfplayRecordId(batchId, game.id))) return false;
  const { record } = await downloadSelfplayRecord(batchId, game.id, game.number, settings, signal);
  if (signal?.aborted) throw new Error('保存已取消');
  return insertRecordIfAbsent(record);
}
