import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  createGame, createOpenGame, endGame, jieqiInitialHash, playMove, publicHash, publicReveals, saveGame, undoMove,
} from '../modules/jieqi-engine/rules.ts';

// Exercise the same storage queue and scope lookup as the app, without touching a device's records.
const mock = source => `data:text/javascript,${encodeURIComponent(source)}`;
const storage = mock(`export const data = new Map();
  export default {
    async getItem(key) { return data.get(key) ?? null; },
    async setItem(key, value) { data.set(key, value); },
    async removeItem(key) { data.delete(key); },
  };`);
const hooks = registerHooks({ resolve(name, context, next) {
  if (name === '@react-native-async-storage/async-storage') return next(storage, context);
  if (name === 'expo-sqlite') return next(mock('export const deleteDatabaseAsync = null, openDatabaseAsync = null;'), context);
  if (name.startsWith('.') && context.parentURL && existsSync(new URL(name + '.ts', context.parentURL))) return next(name + '.ts', context);
  return next(name, context);
} });
const { default: store, data } = await import(storage);
const { setRecordLibraryScope } = await import('../src/xiangqi/recordLibrary.ts');
const { archiveAIGame, listAIArchives, listJieqiArchives, loadAIArchive, loadJieqiArchive, saveJieqiArchive, saveJieqiBranches } =
  await import('../src/jieqi/archive.ts');
const { aiTurns, rememberReply, storeLocalGame, loadAIGame } = await import('../src/jieqi/localSession.ts');
const { playReviewMove, positionAt } = await import('../modules/jieqi-engine/review.ts');
hooks.deregister();

const options = { side: 'red', timeMs: 1000 };
const hidden = () => createGame(() => 0.999);
const step = (game, from, to) => playMove(game, from, to).game;
const dualCapture = () => step(step(hidden(), 64, 1), 25, 88);
function draw(open) {
  let game = open ? createOpenGame(() => 0.999) : hidden();
  const cycle = [[85, 76], [4, 13], [76, 85], [13, 4]];
  for (const move of [...cycle, ...cycle]) game = step(game, ...move);
  assert.equal(game.result.reason, 'repetition');
  return game;
}

test('仅归档终局，双方暗吃和原底牌逐手还原，变着不影响主线和续局', async () => {
  setRecordLibraryScope('player-a');
  const before = dualCapture();
  await storeLocalGame(before, options);
  assert.throws(() => archiveAIGame(before, options), /尚未结束/);
  assert.deepEqual(await listAIArchives(), []);
  const game = endGame(before, 'resign');
  const { id, saved } = archiveAIGame(game, options);
  const [replay, rows] = await Promise.all([loadAIArchive(id), listAIArchives(), saved]);
  assert.deepEqual(rows, [replay.summary]);
  assert.deepEqual(replay.summary.outcome, { winner: 'black', reason: 'resign' });
  assert.equal(replay.simulated, false);
  assert.deepEqual(replay.lines[0].game, game);
  assert.ok(game.moves.every(m => m.captured.wasHidden && m.captured.kind === 'horse'));
  assert.deepEqual(positionAt(replay.lines[0].game, 0), hidden());
  const { lines } = playReviewMove(replay.lines, 0, 0, 54, 45);
  await saveJieqiBranches(replay, lines);
  const restored = await loadAIArchive(id);
  assert.deepEqual(restored.lines, lines);
  assert.deepEqual(restored.lines[0].game, game);
  assert.deepEqual((await loadAIGame()).game, before);
  assert.doesNotMatch(JSON.stringify(rows), /deal|before|moves/);
  assert.doesNotMatch(data.get(`${replay.me}.${id}`), /before|report|candidates/);
});

test('保存队列区分不同棋局、账号和开局方式，立即返回或重新开局不覆盖已存棋谱', async () => {
  setRecordLibraryScope('scoped');
  const a = archiveAIGame(draw(false), options);
  const b = archiveAIGame(draw(true), { ...options, side: 'black', controls: { red: true, black: true } });
  setRecordLibraryScope('other');
  await Promise.all([a.saved, b.saved]);
  assert.deepEqual(await listAIArchives(), []);
  await assert.rejects(loadAIArchive(a.id), /未找到/);
  setRecordLibraryScope('scoped');
  assert.deepEqual((await listAIArchives()).map(row => row.id), [b.id, a.id]);
  const open = await loadAIArchive(b.id);
  assert.deepEqual(open.summary.localAI, { side: 'black', open: true });
  assert.equal(open.summary.red, '红方 AI');
  assert.equal(open.summary.black, '黑方 AI');
  assert.deepEqual(open.summary.outcome, { winner: null, reason: 'repetition' });
  assert.deepEqual(open.lines[0].game, draw(true));
  assert.deepEqual((await loadAIArchive(a.id)).lines[0].game, draw(false));
  const branch = playReviewMove(open.lines, 0, 0, 54, 45);
  await saveJieqiBranches(open, branch.lines);
  assert.deepEqual((await loadAIArchive(b.id)).lines, branch.lines);
  assert.equal((await loadAIArchive(a.id)).lines.length, 1);
});

test('AI 实走用时跨续局恢复，悔棋后手动重走不会带入被撤销的 AI 标记', async () => {
  setRecordLibraryScope('timing');
  const before = dualCapture();
  rememberReply(before.moves[0], { best: { from: 64, to: 1 }, engine: 'TypeScript', analysis: { elapsedMs: 235.5 } });
  rememberReply(before.moves[1], { best: { from: 25, to: 88 }, engine: 'C++', analysis: null });
  await storeLocalGame(before, options);
  const { game } = await loadAIGame();
  assert.deepEqual(aiTurns(game), [[1, 235.5], [2, null]]);
  const manual = step(undoMove(game), 25, 88);
  const { id, saved } = archiveAIGame(endGame(manual, 'agreement'), options);
  await saved;
  const replay = await loadAIArchive(id);
  assert.deepEqual(replay.ai, [1]);
  assert.deepEqual(replay.times, [235.5, null]);
});

test('本机写入失败时仍能立即复盘，不能污染其他账号或阻塞后续写入', async () => {
  setRecordLibraryScope('full');
  const game = draw(false);
  const put = store.setItem;
  store.setItem = async () => { throw Error('quota'); };
  const failed = archiveAIGame(game, options);
  try { await assert.rejects(failed.saved, /quota/); } finally { store.setItem = put; }
  const fallback = await loadAIArchive(failed.id);
  assert.equal(fallback.temporary, true);
  assert.deepEqual(fallback.lines[0].game, game);
  assert.deepEqual(await listAIArchives(), []);
  setRecordLibraryScope('another');
  await assert.rejects(loadAIArchive(failed.id), /未找到/);
  await archiveAIGame(draw(true), options).saved;
  assert.equal((await listAIArchives()).length, 1);
});

test('棋谱索引写入失败后清理本次正文，原局和旧索引保留，损坏的索引不会被覆盖', async () => {
  setRecordLibraryScope(null);
  const first = archiveAIGame(draw(true), options);
  await first.saved;
  const { me, summary } = await loadAIArchive(first.id);
  const put = store.setItem;
  store.setItem = async (key, value) => {
    if (key === me) throw Error('index full');
    return put(key, value);
  };
  const failed = archiveAIGame(draw(false), options);
  try { await assert.rejects(failed.saved, /index full/); } finally { store.setItem = put; }
  assert.equal(data.has(`${me}.${failed.id}`), false);
  assert.equal((await loadAIArchive(failed.id)).temporary, true);
  assert.deepEqual(await listAIArchives(), [summary]);
  assert.deepEqual((await loadAIArchive(first.id)).lines[0].game, draw(true));
  setRecordLibraryScope('local');
  assert.deepEqual(await listAIArchives(), [], '账号与未登录本机范围相互隔离');
  setRecordLibraryScope(null);
  data.set(me, '[null]');
  await assert.rejects(listAIArchives(), /棋谱列表/);
  const unsaved = archiveAIGame(draw(false), options);
  await assert.rejects(unsaved.saved, /棋谱列表/);
  assert.equal(data.get(me), '[null]');
  assert.equal((await loadAIArchive(unsaved.id)).temporary, true);
});

test('拒绝损坏、未结束及结果不符的棋谱，变着损坏仍可回看原局', async () => {
  setRecordLibraryScope('broken');
  const { id, saved } = archiveAIGame(draw(false), options);
  await saved;
  const { me } = await loadAIArchive(id);
  const key = `${me}.${id}`;
  const raw = data.get(key);
  for (const mutate of [r => { r.game = saveGame(hidden()); }, r => { r.summary.outcome.winner = 'red'; },
    r => { r.ai = [0]; }, r => { r.ai = [1, 1]; }, r => { r.times[0] = -1; }, r => { r.times.pop(); },
    r => { r.summary.step--; }, r => { r.summary.localAI.open = true; }, r => { r.game = '{}'; }]) {
    const r = JSON.parse(raw);
    mutate(r);
    data.set(key, JSON.stringify(r));
    await assert.rejects(loadAIArchive(id), /结果不符/);
  }
  await assert.rejects(loadAIArchive('../' + id), /无效/);
  data.set(key, raw);
  data.set(`jieqi.variations.v1.${me}.${id}`, 'broken');
  const replay = await loadAIArchive(id);
  assert.equal(replay.branchError, true);
  assert.deepEqual(replay.lines[0].game, draw(false));
});

test('联网棋谱和变着仍使用原有键名、房间编号及身份范围', async () => {
  const me = 'room-member';
  const game = step(hidden(), 64, 1);
  const gameId = '00000000-0000-4000-8000-000000000001';
  const archive = {
    gameId, players: { red: { nickname: '甲' }, black: { nickname: '乙' } }, step: 1,
    outcome: { result: '1-0', reason: 'resignation' }, initialHash: jieqiInitialHash, hash: publicHash(game, jieqiInitialHash),
    record: { version: 2, reviewDeal: game.deal, moves: [{ side: 'red', from: [1,7], to: [1,0], reveals: publicReveals(game.moves[0]) }] },
  };
  await saveJieqiArchive(archive, me);
  await saveJieqiArchive(archive, me);
  assert.equal((await listJieqiArchives(me)).length, 1);
  assert.ok(data.has(`jieqi.online.v1.${me}.${gameId}`));
  const replay = await loadJieqiArchive(me, gameId);
  assert.deepEqual(replay.lines[0].game, game);
  const { lines } = playReviewMove(replay.lines, 0, 0, 54, 45);
  await saveJieqiBranches(replay, lines);
  assert.ok(data.has(`jieqi.variations.v1.${me}.${gameId}`));
  assert.deepEqual((await loadJieqiArchive(me, gameId, archive)).lines, lines);
  await assert.rejects(loadAIArchive(gameId), /无效/);
});
