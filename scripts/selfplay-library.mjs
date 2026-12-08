import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const recordFile = /^pair-(\d+)-red-[ab]\.json$/;

async function readJson(path) {
  try {
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function batchNames(root) {
  try {
    return (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function batchInfo(root, id) {
  const directory = join(root, id);
  const manifest = await readJson(join(directory, 'batch.json'));
  if (manifest?.format !== 'xiangqi-selfplay-batch' || manifest.version !== 1) return null;
  const summary = await readJson(join(directory, 'games', 'summary.json'));
  const games = [];
  for (const row of summary?.games ?? []) {
    const match = recordFile.exec(row.file);
    if (match) games.push({ id: row.file.slice(0, -5), number: Number(match[1]), result: row.result, reason: row.reason });
  }
  return { id, planned: manifest.games, createdAt: manifest.createdAt, games };
}

export async function listBatches(root) {
  const names = await batchNames(root);
  const batches = await Promise.all(names.map(id => batchInfo(root, id)));
  return batches.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function readCompletedRecord(root, batch, game) {
  if (!recordFile.test(game + '.json') || !(await batchNames(root)).includes(batch)) return null;
  const info = await batchInfo(root, batch);
  const entry = info?.games.find(row => row.id === game);
  if (!entry) return null;
  const data = await readJson(join(root, batch, 'games', game + '.json'));
  if (!data) return null;
  // Training timelines can be much larger than the mobile record import limit.
  const { format, version, setup, initialTurn, moves, turn, cursor } = data;
  return { format, version, setup, initialTurn, moves, turn, cursor, result: entry.result };
}
