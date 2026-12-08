import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { parseRecordText } from '../../src/xiangqi/recordFormat.ts';

if (process.argv.length !== 4 || process.argv[2] !== '--dir') {
    throw Error('Usage: node scripts/learning/verify-arena-pgn.mjs --dir <games-directory>');
}
const games = process.argv[3];
const summary = JSON.parse(await readFile(join(games, 'summary.json'), 'utf8'));
assert.ok(summary.complete && summary.games.length === summary.totalGames);
const actualNames = (await readdir(games)).filter(name => /^pair-.*\.pgn$/.test(name)).sort();
assert.deepEqual(actualNames, summary.games.map(item => item.file.replace(/\.json$/, '.pgn')).sort());
for (const game of summary.games) {
    const json = JSON.parse(await readFile(join(games, game.file), 'utf8'));
    const pgn = await readFile(join(games, game.file.replace(/\.json$/, '.pgn')), 'utf8');
    const replay = parseRecordText(pgn);
    assert.equal(replay.initialTurn, json.initialTurn);
    assert.equal(replay.setup, json.setup);
    assert.deepEqual(replay.moves, json.moves);
    assert.equal(replay.result, game.result);
}
console.log(`Validated ${summary.games.length} ICCS PGNs against their full move lists and game outcomes.`);
