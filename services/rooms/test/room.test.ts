import assert from 'node:assert/strict';
import test from 'node:test';
import { Room, type Guest, type Peer, type Stats } from '../src/room.ts';
import { StorageError, Store } from '../src/store.ts';
import {
  createPublicGame, jieqiInitialBoard, jieqiInitialHash, publicHash, replayPublicMove,
} from '../../../modules/jieqi-engine/rules.ts';
import { RoomHub } from '../src/hub.ts';
import { settings, type Fields, type Settings } from '../src/protocol.ts';
import { nextClock, readClock, startClock } from '../src/clock.ts';
const field = (value: unknown) => value as Fields;

const HASH0 = 'a'.repeat(16);
const HASH1 = 'b'.repeat(16);
const HASH2 = 'c'.repeat(16);

interface Harness {
  room: Room;
  store: Store;
  stats: Stats;
  sent: Map<string, Fields[]>;
  peer: (id: string, nickname?: string) => Peer;
  guest: (id: string) => Guest;
  cmd: (id: string, input: Fields, at?: number) => void | Promise<void>;
  messages: (id: string, type?: string) => Fields[];
  last: (id: string, type: string) => Fields;
}

function harness(config: Partial<Settings> = {}, variant: Guest['variant'] = 'xiangqi'): Harness {
  const store = new Store(':memory:');
  const stats: Stats = { reconnects: 0, mismatches: 0, interruptions: {}, storageErrors: 0 };
  const sent = new Map<string, Fields[]>();
  const guests = new Map<string, Guest>();
  const peers = new Map<string, Peer>();
  const peer = (id: string, nickname = id): Peer => {
    if (!guests.has(id)) guests.set(id, { id, nickname, variant });
    if (!sent.has(id)) sent.set(id, []);
    if (!peers.has(id)) peers.set(id, { guest: guests.get(id)!, send: data => sent.get(id)!.push(data) });
    return peers.get(id)!;
  };
  const host = peer('host', '杨柳');
  const room = new Room(store, stats, '382615', host.guest, settings({ hostColor: 'red', ...config }), 0);
  return {
    room, store, stats, sent, peer,
    guest: id => guests.get(id)!,
    cmd: (id, input, at = 0) => room.command(peer(id), input, at),
    messages: (id, type) => (sent.get(id) ?? []).filter(m => !type || m.type === type),
    last: (id, type) => {
      const list = (sent.get(id) ?? []).filter(m => m.type === type);
      assert.ok(list.length, `expected a ${type} message for ${id}`);
      return list[list.length - 1];
    },
  };
}

/** Host seated, opponent approved, both ready, start confirmed, game begun. */
function started(h: Harness, at = 3000): { gameId: string } {
  h.room.join(h.peer('host'), { type: 'JOIN', role: 'player' }, 0);
  h.room.join(h.peer('guest', '小周'), { type: 'JOIN', role: 'player' }, 0);
  const applicationId = h.last('host', 'APPLICATION').applicationId;
  h.cmd('host', { type: 'APPROVE', applicationId, requestId: 'approve-1' }, 0);
  h.cmd('host', { type: 'READY', ready: true, revision: 1, requestId: 'ready-host' }, 0);
  h.cmd('guest', { type: 'READY', ready: true, revision: 1, requestId: 'ready-guest' }, 0);
  h.cmd('host', { type: 'START', revision: 1, requestId: 'start-1' }, 0);
  const gameId = h.last('host', 'START').gameId as string;
  const hash = h.room.variant === 'jieqi' ? jieqiInitialHash : HASH0;
  h.cmd('host', { type: 'START_OK', gameId, hash, requestId: 'ok-host' }, 0);
  h.cmd('guest', { type: 'START_OK', gameId, hash, requestId: 'ok-guest' }, 0);
  assert.equal(h.last('host', 'COUNTDOWN').type, 'COUNTDOWN');
  h.room.tick(at);
  assert.equal(h.last('host', 'BEGIN').type, 'BEGIN');
  return { gameId };
}

const move = (gameId: string, step: number, prevHash: string, hash: string, requestId: string,
  from: [number, number] = [7, 7], to: [number, number] = [4, 7]): Fields =>
  ({ type: 'MOVE', gameId, step, from, to, prevHash, hash, requestId });

test('Jieqi only discloses committed reveals and rejects client-supplied outcomes or hands', t => {
  const h = harness({}, 'jieqi');
  t.after(() => h.store.close());
  const { gameId } = started(h);
  const begin = h.last('host', 'BEGIN');
  assert.equal(begin.initialBoard, jieqiInitialBoard);
  assert.equal(begin.initialHash, jieqiInitialHash);
  const first = { type: 'MOVE', gameId, requestId: 'capture', step: 1, prevHash: jieqiInitialHash, from: [1, 7], to: [1, 0] };
  assert.throws(() => h.cmd('guest', first, 3100), /NOT_YOUR_TURN/);
  assert.throws(() => h.cmd('host', { ...first, to: [2, 6] }, 3100), /ILLEGAL_MOVE/);
  assert.throws(() => h.cmd('host', { ...first, ai: true }, 3100), /AI_DISABLED/);
  for (const extra of [{ hash: HASH1 }, { result: '1-0', reason: 'checkmate' }, { reveals: { moving: 'rook' } }, { deal: [] }]) {
    assert.throws(() => h.cmd('host', { ...first, ...extra }, 3100), /BAD_REQUEST/);
  }
  assert.throws(() => h.cmd('host', { ...first, prevHash: HASH0 }, 3100), /HASH_MISMATCH/);
  assert.throws(() => h.cmd('host', { type: 'DESYNC', gameId, requestId: 'dispute' }, 3100), /HASH_MISMATCH/);
  assert.equal(h.room.phase, 'playing');
  assert.equal(h.messages('guest', 'COMMIT').length, 0);
  const save = t.mock.method(h.store, 'save', () => { throw new StorageError('STORAGE_UNAVAILABLE'); });
  assert.throws(() => h.cmd('host', first, 3500), /STORAGE_UNAVAILABLE/);
  assert.equal(h.room.phase, 'storage');
  assert.equal(h.messages('host', 'COMMIT').length, 0);
  const read = (viewerId?: string) => h.store.read(gameId, String(begin.readToken), Date.now(), 'jieqi', viewerId);
  assert.equal(read().step, 0);
  assert.doesNotMatch(JSON.stringify(h.messages('guest')), /"(deal|reveals|before|seed)"/);
  save.mock.restore();
  h.room.tick(5500);
  h.cmd('host', first, 5600);
  const commit = h.last('host', 'COMMIT');
  assert.equal(commit.elapsedMs, 600);
  const reveals = field(commit.reveals);
  assert.deepEqual(Object.keys(reveals).sort(), ['captured', 'moving']);
  assert.ok(reveals.moving && reveals.captured);
  assert.notEqual(reveals.captured, 'hidden');
  const masked = { moving: reveals.moving, captured: 'hidden' };
  assert.deepEqual(h.last('guest', 'COMMIT'), { ...commit, reveals: masked });
  h.cmd('host', first, 5700);
  assert.equal(h.last('host', 'COMMIT'), commit);
  assert.equal(h.messages('guest', 'COMMIT').length, 1);
  h.cmd('guest', { type: 'SYNC', gameId, requestId: 'sync', step: 0 }, 5800);
  const sync = h.last('guest', 'SYNC');
  assert.deepEqual((sync.moves as Fields[])[0].reveals, masked);
  assert.equal(read().record.format, 'jieqi-record');
  assert.equal(read().record.version, 2);
  assert.deepEqual(field(read().record.moves[0]).reveals, masked);
  assert.deepEqual(field(read('host').record.moves[0]).reveals, reveals);
  assert.throws(() => h.store.read(gameId, String(begin.readToken)), /RECORD_NOT_FOUND/);
  assert.doesNotMatch(JSON.stringify([read(), sync, ...h.messages('host')]), /"(deal|before|seed|keys|quietPlies)"/);
});

test('Jieqi masks live captures for both colors and spectators, then unlocks the finished replay only', t => {
  const h = harness({ hostColor: 'black' }, 'jieqi');
  t.after(() => h.store.close());
  const { gameId } = started(h);
  h.cmd('guest', { type: 'MOVE', gameId, requestId: 'red', step: 1, prevHash: jieqiInitialHash, from: [1, 7], to: [1, 0] }, 3100);
  const first = h.last('guest', 'COMMIT');
  h.room.join(h.peer('viewer', '小周'), { type: 'JOIN', role: 'spectator' }, 3200);
  h.cmd('host', { type: 'APPROVE', applicationId: h.last('host', 'APPLICATION').applicationId, requestId: 'approve-viewer' }, 3300);
  const captured = (m: unknown) => field(field(m).reveals).captured;
  assert.equal(captured((h.last('viewer', 'SYNC').moves as Fields[])[0]), 'hidden');
  h.cmd('host', { type: 'MOVE', gameId, requestId: 'black', step: 2, prevHash: first.hash, from: [7, 2], to: [7, 9] }, 3400);
  const second = h.last('host', 'COMMIT');
  for (const m of [first, second]) assert.match(String(captured(m)), /^(rook|horse|elephant|advisor|cannon|pawn)$/);
  assert.equal(captured(h.last('viewer', 'COMMIT')), 'hidden');
  const readers = ['host', 'guest', 'viewer'];
  const read = (id: string) => h.store.read(gameId, String(h.last(id, id === 'viewer' ? 'JOINED' : 'BEGIN').readToken), Date.now(), 'jieqi', id);
  for (const id of readers) {
    const expected = [id === 'guest' ? captured(first) : 'hidden', id === 'host' ? captured(second) : 'hidden'];
    assert.deepEqual(h.messages(id, 'COMMIT').map(captured), id === 'viewer' ? expected.slice(1) : expected);
    for (const step of [0, 1]) {
      h.cmd(id, { type: 'SYNC', gameId, requestId: `sync-${step}`, step, hash: step ? first.hash : jieqiInitialHash,
        guestId: 'host', side: 'black' }, 3600);
      const sync = h.last(id, 'SYNC');
      assert.equal(sync.fromStep, step);
      assert.equal(sync.hash, second.hash);
      assert.deepEqual((sync.moves as Fields[]).map(captured), expected.slice(step));
    }
    const archive = read(id);
    assert.equal(archive.hash, second.hash);
    assert.deepEqual(archive.record.moves.map(captured), expected);
    assert.ok(!('reviewDeal' in archive.record));
  }
  h.cmd('guest', { type: 'RESIGN', gameId, requestId: 'resign' }, 3700);
  for (const id of readers) {
    const { record } = read(id);
    assert.deepEqual(record.moves.map(captured), [captured(first), captured(second)]);
    assert.ok('reviewDeal' in record && record.reviewDeal?.length === 30);
    assert.equal(record.reviewDeal[1], captured(first));
    assert.equal(record.reviewDeal[21], captured(second));
    h.cmd(id, { type: 'SYNC', gameId, requestId: 'finished-sync', step: 0 }, 3800);
    assert.equal(captured((h.last(id, 'SYNC').moves as Fields[])[0]), id === 'guest' ? captured(first) : 'hidden');
    assert.doesNotMatch(JSON.stringify(h.messages(id)), /"(deal|reviewDeal|seed)"/);
  }
});

test('Jieqi search runs outside the event loop, charges its clock and deduplicates commands', async t => {
  const h = harness({ allowAI: true }, 'jieqi');
  t.after(() => h.store.close());
  const { gameId } = started(h);
  const input = { type: 'MOVE', gameId, step: 1, prevHash: jieqiInitialHash, requestId: 'ai1', ai: true };
  for (const extra of [{ timeMs: 200 }, { from: [0, 0] }, { to: [0, 0] }, { hash: HASH0 }, { deal: [] }]) {
    assert.throws(() => h.cmd('host', { ...input, ...extra }, 3050), /BAD_REQUEST/);
  }
  assert.throws(() => h.cmd('guest', input, 3050), /NOT_YOUR_TURN/);
  assert.throws(() => h.cmd('host', { ...input, prevHash: HASH0 }, 3050), /HASH_MISMATCH/);
  const task = h.cmd('host', input, 3100);
  assert.ok(task instanceof Promise);
  assert.equal(h.cmd('host', input, 3100), task);
  assert.throws(() => h.cmd('host', { ...input, from: [1, 7] }, 3100), /REQUEST_CONFLICT/);
  assert.throws(() => h.cmd('host', { ...input, requestId: 'again' }, 3100), /RATE_LIMIT/);
  h.cmd('guest', { type: 'CHAT', text: '在想吗？', requestId: 'chat' }, 3100);
  h.cmd('guest', { type: 'CANCEL_AI', gameId, step: 1, requestId: 'wrong-side' }, 3100);
  assert.equal(h.last('host', 'CHAT').text, '在想吗？');
  assert.equal(h.messages('guest', 'COMMIT').length, 0);
  await task;
  const result = h.last('host', 'COMMIT');
  assert.equal(result.step, 1);
  assert.equal(result.ai, true);
  assert.equal(field(result.clock).turn, 'black');
  assert.ok(Number(result.elapsedMs) > 100);
  assert.equal(field(field(result.clock).usedMs).red, result.elapsedMs);
  assert.doesNotMatch(JSON.stringify(h.messages('host')), /"(deal|own|enemy|enemyPublic|keys|before|branches)":/);
  h.cmd('host', input, 4500);
  assert.equal(h.messages('guest', 'COMMIT').length, 1);
  assert.equal(h.last('host', 'COMMIT'), result);
  const archive = h.store.read(gameId, String(h.last('host', 'BEGIN').readToken), Date.now(), 'jieqi', 'host');
  assert.deepEqual(archive.aiSteps, [1]);
  assert.deepEqual(archive.moveTimesMs, [result.elapsedMs]);
});

test('Jieqi search never commits after cancellation, manual play, disconnect, replacement, resignation or timeout', async t => {
  for (const reason of ['cancel', 'manual', 'disconnect', 'replace', 'resign', 'timeout']) {
    const h = harness({ allowAI: true, stepSeconds: 5, overtimeSeconds: 0 }, 'jieqi');
    t.after(() => h.store.close());
    const { gameId } = started(h);
    const input = { type: 'MOVE', gameId, step: 1, prevHash: jieqiInitialHash, requestId: 'ai1', ai: true };
    const task = h.cmd('host', input, 3100);
    assert.ok(task instanceof Promise);
    if (reason === 'cancel') h.cmd('host', { type: 'CANCEL_AI', gameId, step: 1, requestId: 'cancel' }, 3110);
    if (reason === 'manual') h.cmd('host', { ...input, requestId: 'manual', ai: false, from: [1, 7], to: [1, 0] }, 3110);
    if (reason === 'disconnect') h.room.disconnect(h.peer('guest'), 3110);
    if (reason === 'replace') h.room.join({ ...h.peer('host') }, { type: 'RESUME', gameId,
      resumeToken: h.last('host', 'JOINED').resumeToken }, 3110);
    if (reason === 'resign') h.cmd('guest', { type: 'RESIGN', gameId, requestId: 'end' }, 3110);
    if (reason === 'timeout') h.room.tick(8000);
    await assert.rejects(task, /AI_CANCELLED/);
    assert.equal(h.messages('host', 'COMMIT').length, reason === 'manual' ? 1 : 0, reason);
    if (reason === 'timeout') assert.equal(field(h.last('host', 'FINISH').outcome).reason, 'step_timeout');
    if (reason === 'disconnect') assert.equal(h.room.phase, 'paused');
  }
});

test('Jieqi failed AI storage does not advance the board and near-deadline play stays legal', async t => {
  const h = harness({ allowAI: true, stepSeconds: 5, overtimeSeconds: 0 }, 'jieqi');
  t.after(() => h.store.close());
  const { gameId } = started(h);
  const input = { type: 'MOVE', gameId, step: 1, prevHash: jieqiInitialHash, requestId: 'ai1', ai: true };
  const save = t.mock.method(h.store, 'save', () => { throw new StorageError('STORAGE_UNAVAILABLE'); });
  const task = h.cmd('host', input, 7920);
  assert.ok(task instanceof Promise);
  await assert.rejects(task, /STORAGE_UNAVAILABLE/);
  assert.equal(h.messages('host', 'COMMIT').length, 0);
  assert.equal(h.room.phase, 'storage');
  save.mock.restore();
  h.room.tick(10000);
  await h.cmd('host', input, 10001);
  assert.equal(h.last('host', 'COMMIT').step, 1);
  assert.deepEqual(h.last('guest', 'COMMIT').from, [1, 7]);
  assert.equal(field(h.last('guest', 'COMMIT').reveals).captured, 'hidden');
});

test('Jieqi server adjudicates threefold repetition atomically without waiting for END_OK', t => {
  const h = harness({}, 'jieqi');
  t.after(() => h.store.close());
  const { gameId } = started(h);
  let prevHash = jieqiInitialHash;
  const cycle = [[9, 8], [0, 1], [8, 9], [1, 0]];
  for (let i = 0; i < 8; ++i) {
    const [from, to] = cycle[i % cycle.length];
    h.cmd(i % 2 ? 'guest' : 'host', { type: 'MOVE', gameId, requestId: `m${i}`, step: i + 1, prevHash,
      from: [4, from], to: [4, to] }, 4000 + 100 * i);
    const commit = h.last('host', 'COMMIT');
    assert.deepEqual(commit.reveals, { moving: null, captured: null });
    prevHash = String(commit.hash);
  }
  assert.equal(h.room.phase, 'finished');
  const final = h.last('guest', 'COMMIT');
  assert.equal(final.pending, null);
  assert.equal(field(final.clock).running, false);
  assert.deepEqual(final.outcome, { result: '1/2-1/2', reason: 'repetition' });
  assert.deepEqual(h.last('host', 'FINISH').outcome, final.outcome);
  const archive = h.store.read(gameId, String(h.last('guest', 'BEGIN').readToken), Date.now(), 'jieqi');
  assert.equal(archive.step, 8);
  assert.equal(archive.hash, prevHash);
  assert.deepEqual(archive.outcome, final.outcome);
  assert.ok('reviewDeal' in archive.record && archive.record.reviewDeal?.length === 30);
  assert.doesNotMatch(JSON.stringify(h.messages('guest')), /"(deal|reviewDeal)"/);
});

test('old SQLite records get the public cursor and keep every known capture for replay', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const gameId = 'old-jieqi-game';
  const config = settings({ hostColor: 'red' });
  const header = {
    gameId, roomId: 'old-jieqi-room', variant: 'jieqi' as const, initialBoard: jieqiInitialBoard,
    initialHash: jieqiInitialHash, rulesVersion: 1, settings: config,
    players: { red: { id: 'host', nickname: 'host' }, black: { id: 'guest', nickname: 'guest' } },
  };
  const initial = startClock(config, 0);
  const clock = readClock(initial, config, 0);
  store.create(header, { step: 0, hash: jieqiInitialHash, clock, protectionMs: 30_000, pending: null, safeStep: 0 },
    ['host-token', 'guest-token']);
  const reveals = { moving: 'cannon', captured: 'horse' } as const;
  const publicGame = replayPublicMove(createPublicGame(), 64, 1, reveals)!;
  const move = {
    step: 1, side: 'red' as const, from: [1, 7] as [number, number], to: [1, 0] as [number, number],
    prevHash: jieqiInitialHash, hash: '7a57d2f2', requestId: 'old-1',
    elapsedMs: 800, reveals,
  };
  const snapshot = { step: 1, hash: move.hash, clock: readClock(nextClock(initial, 800), config, 800),
    protectionMs: 30_000, pending: null, safeStep: 1 };
  store.save(gameId, snapshot, move);
  const read = (token: string, id?: string) => store.read(gameId, token, Date.now(), 'jieqi', id);
  const redView = read('host-token', 'host');
  const blackView = read('guest-token', 'guest');
  assert.equal(redView.record.version, 2);
  assert.equal(redView.hash, publicHash(publicGame, jieqiInitialHash));
  assert.equal(blackView.hash, redView.hash);
  assert.notEqual(redView.hash, move.hash);
  assert.deepEqual(field(redView.record.moves[0]).reveals, reveals);
  assert.deepEqual(field(blackView.record.moves[0]).reveals, { ...reveals, captured: 'hidden' });
  store.save(gameId, snapshot, undefined, { result: '1-0', reason: 'resignation' });
  const archive = read('guest-token', 'guest');
  assert.deepEqual(field(archive.record.moves[0]).reveals, reveals);
  assert.ok(!('reviewDeal' in archive.record));

  const interruptedId = 'old-jieqi-interrupted';
  store.create({ ...header, gameId: interruptedId },
    { step: 0, hash: jieqiInitialHash, clock, protectionMs: 30_000, pending: null, safeStep: 0 }, ['interrupted-token']);
  store.save(interruptedId, snapshot, move, { result: '*', reason: 'server_restart' });
  const interrupted = store.read(interruptedId, 'interrupted-token', Date.now(), 'jieqi', 'guest');
  assert.deepEqual(field(interrupted.record.moves[0]).reveals, reveals);
  assert.ok(!('reviewDeal' in interrupted.record));
});

test('Jieqi failed terminal save cannot release the deal or open live captures', t => {
  const h = harness({}, 'jieqi');
  t.after(() => h.store.close());
  const { gameId } = started(h);
  const read = () => h.store.read(gameId, String(h.last('guest', 'BEGIN').readToken), Date.now(), 'jieqi', 'guest');
  h.cmd('host', { type: 'MOVE', gameId, requestId: 'red', step: 1, prevHash: jieqiInitialHash, from: [1, 7], to: [1, 0] }, 3100);
  const save = t.mock.method(h.store, 'save', () => { throw new StorageError('STORAGE_UNAVAILABLE'); });
  const resign = { type: 'RESIGN', gameId, requestId: 'resign' };
  assert.throws(() => h.cmd('guest', resign, 3500), /STORAGE_UNAVAILABLE/);
  assert.equal(h.room.phase, 'storage');
  assert.equal(h.messages('guest', 'FINISH').length, 0);
  const checkLive = () => {
    const { outcome, record } = read();
    assert.equal(outcome, null);
    assert.ok(!('reviewDeal' in record));
    assert.equal(field(field(record.moves[0]).reveals).captured, 'hidden');
  };
  checkLive();
  save.mock.restore();
  h.room.tick(5500);
  checkLive();
  h.cmd('guest', resign, 5600);
  const { record } = read();
  assert.ok('reviewDeal' in record && record.reviewDeal?.length === 30);
  assert.equal(field(field(record.moves[0]).reveals).captured, record.reviewDeal[1]);
  assert.doesNotMatch(JSON.stringify(h.messages('guest')), /"(deal|reviewDeal)"/);
});

test('creation and lookup expose seats, settings and a six-digit code with leading zeros', () => {
  const h = harness();
  const created = h.room.creation();
  assert.equal(created.code, '382615');
  assert.equal(created.mode, 'online');
  assert.equal(created.host, '杨柳');
  assert.equal(created.playerSlots, 1);
  assert.equal(created.spectatorSlots, 6);
  assert.equal(h.room.lookup().phase, 'waiting');
  assert.equal(h.room.phase, 'waiting');
});

test('directory respects visibility, available seats, pages, disconnect and closure', t => {
  const hub = new RoomHub(':memory:');
  t.after(() => hub.store.close());
  const visitor = { id: 'visitor', nickname: 'guest' };
  const create = (name: string, config: Partial<Settings>) => {
    const guest: Guest = { id: name, nickname: name };
    const created = hub.create(guest, { settings: config }, 'http://localhost');
    const peer = { guest, send() {} };
    const room = guest.room!;
    room.join(peer, { type: 'JOIN' }, 0);
    return { peer, room, created };
  };
  const hidden = create('private', {});
  assert.equal(hub.list(visitor).total, 0);
  assert.equal(hub.lookup(visitor, { code: hidden.created.code }).host, 'private');
  const first = create('visible', { listed: true, allowSpectators: false });
  const second = create('test', { listed: true, allowAI: true });
  assert.deepEqual(hub.list(visitor, 'spectator').items, [second.room.lookup()]);
  assert.deepEqual(hub.list(visitor, 'player').items, [first.room.lookup(), second.room.lookup()]);
  assert.throws(() => hub.list(visitor, 'admin'), /BAD_ROLE/);
  assert.throws(() => hub.list(visitor, undefined, '-1'), /BAD_REQUEST/);
  first.room.disconnect(first.peer, 1);
  second.room.command(second.peer, { type: 'DISSOLVE', requestId: 'close' }, 1);
  assert.equal(hub.list(visitor).total, 0);
  const rooms = Array.from({ length: 13 }, (_, i) => create(`host${i}`, { listed: true }));
  const page = hub.list(visitor);
  assert.equal(page.total, 13);
  assert.equal(page.items.length, page.limit);
  assert.deepEqual(hub.list(visitor, undefined, '12').items, [rooms[12].room.lookup()]);
  const frequent = { id: 'frequent', nickname: 'visitor' };
  for (let i = 0; i < 30; i++) hub.list(frequent);
  assert.throws(() => hub.list(frequent), /RATE_LIMIT/);
  assert.equal(hub.lookup(frequent, { code: hidden.created.code }).host, 'private');
});

test('host leaving keeps the room and recoverable seat until an explicit dissolve', () => {
  const h = harness({ listed: true });
  h.room.join(h.peer('host'), { type: 'JOIN', role: 'player' }, 0);
  h.room.join(h.peer('guest', '小周'), { type: 'JOIN', role: 'player' }, 0);
  h.cmd('host', { type: 'APPROVE', applicationId: h.last('host', 'APPLICATION').applicationId, requestId: 'approve-host' }, 0);
  const seat = h.room.seatFor(h.guest('host'))!;
  h.cmd('host', { type: 'LEAVE', requestId: 'leave-host' }, 100);
  assert.equal(h.room.closed, false);
  assert.equal(h.room.phase, 'waiting');
  assert.equal(h.room.lookup().host, '杨柳');
  assert.equal(h.room.listing(), undefined, 'a room whose host is away is not offered in the directory');
  assert.equal(h.room.seatFor(h.guest('host'))?.resumeToken, seat.resumeToken);
  h.room.join(h.peer('applicant', '申请人'), { type: 'JOIN', role: 'spectator' }, 150);
  assert.equal(h.room.seatFor(h.guest('host'))?.pendingApplications, 1);
  const members = h.last('guest', 'PRESENCE').members as Fields[];
  assert.equal(members.find(m => m.id === 'host')?.connected, false);
  h.room.join(h.peer('host'), { type: 'RESUME', roomId: h.room.roomId, resumeToken: seat.resumeToken }, 200);
  assert.equal(h.last('host', 'APPLICATION').id, 'applicant');
  assert.equal(h.room.listing()?.code, '382615');
  h.cmd('host', { type: 'DISSOLVE', requestId: 'dissolve-room' }, 300);
  assert.equal(h.room.closed, true);
  assert.equal(h.last('guest', 'LEFT').reason, 'dissolved');
});

test('lobby review is host-only, does not take the seat and resyncs active requests after reconnect', t => {
  const h = harness({ listed: true });
  t.after(() => h.store.close());
  const host = h.peer('host');
  h.room.join(host, { type: 'JOIN' }, 0);
  const watch = { type: 'WATCH_APPLICATIONS', resumeToken: h.room.creation().resumeToken };
  const messages: Fields[] = [];
  const lobby = { guest: host.guest, send: (message: Fields) => messages.push(message) };
  assert.throws(() => h.room.join(h.peer('visitor'), watch, 1), /HOST_ONLY/);
  assert.throws(() => h.room.join(lobby, { ...watch, resumeToken: 'bad' }, 1), /BAD_RESUME/);
  h.room.join(h.peer('first', '小周'), { type: 'JOIN', role: 'player' }, 10);
  h.room.join(lobby, watch, 20);
  assert.deepEqual(messages[0].applications, [h.last('host', 'APPLICATION')]);
  assert.equal(h.messages('host', 'REPLACED').length, 0);
  assert.throws(() => h.room.command(lobby, { type: 'DISSOLVE', requestId: 'no' }, 20), /NOT_JOINED/);
  h.cmd('host', { type: 'LEAVE', requestId: 'exit' }, 30);
  assert.equal(h.room.listing()?.code, '382615');
  h.room.join(h.peer('second', '小林'), { type: 'JOIN', role: 'spectator' }, 40);
  assert.equal(messages.at(-1)?.nickname, '小林');
  assert.equal(h.room.seatFor(host.guest)?.pendingApplications, 2);
  h.room.disconnect(lobby, 50);
  assert.equal(h.room.listing(), undefined);
  h.cmd('second', { type: 'LEAVE', requestId: 'cancel' }, 60);
  h.room.join(lobby, watch, 70);
  assert.deepEqual(messages.at(-1)?.applications, [h.last('host', 'APPLICATION')]);
  const applicationId = h.last('first', 'PENDING').applicationId;
  h.room.command(lobby, { type: 'APPROVE', applicationId, requestId: 'approve' }, 80);
  assert.equal(h.last('first', 'JOINED').role, 'player');
  assert.equal(h.room.seatFor(h.guest('first'))?.pendingApplications, undefined);
  assert.deepEqual(messages.at(-2), { type: 'APPLICATION_CLOSED', applicationId });
  assert.equal(messages.at(-1)?.type, 'ACK');
  h.room.join(h.peer('third'), { type: 'JOIN', role: 'spectator' }, 90);
  h.room.tick(60_090);
  assert.equal(messages.at(-1)?.type, 'APPLICATION_CLOSED');
  assert.equal(h.last('third', 'REJECTED').reason, 'expired');
  assert.equal(h.room.seatFor(host.guest)?.pendingApplications, 0);
  h.room.join(host, { type: 'RESUME', resumeToken: watch.resumeToken }, 60_100);
  h.cmd('host', { type: 'DISSOLVE', requestId: 'end' }, 60_110);
  assert.equal(messages.at(-1)?.type, 'LEFT');
});

test('AI is opt-in and server timing excludes pauses and ignores client-provided durations', t => {
  const normal = harness();
  const regular = started(normal);
  const h = harness({ allowAI: true, listed: true });
  t.after(() => { normal.store.close(); h.store.close(); });
  assert.throws(() => normal.cmd('host', { ...move(regular.gameId, 1, HASH0, HASH1, 'bot'), ai: true }, 3500), /AI_DISABLED/);
  const { gameId } = started(h);
  assert.equal(h.room.listing()?.playerSlots, 0);
  assert.throws(() => h.cmd('guest', { ...move(gameId, 1, HASH0, HASH1, 'bot'), ai: true }, 3500), /NOT_YOUR_TURN/);
  h.room.disconnect(h.peer('guest'), 4000);
  const resumeToken = h.last('guest', 'JOINED').resumeToken;
  h.room.join(h.peer('guest'), { type: 'RESUME', gameId, resumeToken }, 9000);
  for (const side of ['host', 'guest']) h.cmd(side, { type: 'SYNC_OK', gameId, step: 0, hash: HASH0, requestId: 'ok' }, 9000);
  assert.equal(field(h.last('host', 'RESUMED').clock).stepElapsedMs, 1000);
  h.cmd('host', { ...move(gameId, 1, HASH0, HASH1, 'bot'), ai: true, elapsedMs: 1 }, 9250);
  const commit = h.last('guest', 'COMMIT');
  assert.equal(commit.elapsedMs, 1250);
  assert.equal(commit.ai, true);
  assert.equal(field(commit.clock).stepElapsedMs, 0);
  h.cmd('guest', { type: 'SYNC', gameId, requestId: 'sync' }, 9500);
  const [replayed] = h.last('guest', 'SYNC').moves as Fields[];
  assert.equal(replayed.elapsedMs, 1250);
  assert.equal(replayed.ai, true);
  h.cmd('guest', { type: 'RESIGN', gameId, requestId: 'end' }, 10_000);
  assert.equal(h.room.listing(), undefined);
  const archive = h.store.read(gameId, h.last('host', 'BEGIN').readToken as string);
  assert.deepEqual(archive.moveTimesMs, [1250]);
  assert.deepEqual(archive.aiSteps, [1]);
});

test('seat race: only one player gets the last seat, the other may spectate', () => {
  const h = harness();
  h.room.join(h.peer('host'), { type: 'JOIN', role: 'player' }, 0);
  h.room.join(h.peer('guest', '小周'), { type: 'JOIN', role: 'player' }, 0);
  h.room.join(h.peer('third', '林溪'), { type: 'JOIN', role: 'player' }, 0);
  const apps = h.messages('host', 'APPLICATION');
  assert.equal(apps.length, 2);
  h.cmd('host', { type: 'APPROVE', applicationId: apps[0].applicationId, requestId: 'a1' }, 0);
  assert.throws(() => h.cmd('host', { type: 'APPROVE', applicationId: apps[1].applicationId, requestId: 'a2' }, 0),
    /SEAT_TAKEN/);
  assert.match(String(h.last('third', 'REJECTED').reason), /unavailable/);
});

test('settings change invalidates readiness and spectators are removed when disabled', () => {
  const h = harness();
  h.room.join(h.peer('host'), { type: 'JOIN', role: 'player' }, 0);
  h.cmd('host', { type: 'READY', ready: true, revision: 1, requestId: 'r1' }, 0);
  h.cmd('host', { type: 'SETTINGS', revision: 1, settings: { totalMinutes: 15 }, requestId: 's1' }, 0);
  assert.equal(h.room.lookup().revision, 2);
  assert.equal(h.room.lookup().settings.totalMinutes, 15);
  assert.throws(() => h.cmd('host', { type: 'READY', ready: true, revision: 1, requestId: 'r2' }, 0), /STALE_SETTINGS/);
});

test('start requires both players to confirm the same initial hash', () => {
  const h = harness();
  h.room.join(h.peer('host'), { type: 'JOIN', role: 'player' }, 0);
  h.room.join(h.peer('guest', '小周'), { type: 'JOIN', role: 'player' }, 0);
  h.cmd('host', { type: 'APPROVE', applicationId: h.last('host', 'APPLICATION').applicationId, requestId: 'a1' }, 0);
  h.cmd('host', { type: 'READY', ready: true, revision: 1, requestId: 'r1' }, 0);
  h.cmd('guest', { type: 'READY', ready: true, revision: 1, requestId: 'r2' }, 0);
  h.cmd('host', { type: 'START', revision: 1, requestId: 's1' }, 0);
  const gameId = h.last('host', 'START').gameId as string;
  h.cmd('host', { type: 'START_OK', gameId, hash: HASH0, requestId: 'o1' }, 0);
  h.cmd('guest', { type: 'START_OK', gameId, hash: HASH1, requestId: 'o2' }, 0);
  assert.equal(h.last('host', 'CANCELLED').reason, 'initial_mismatch');
  assert.equal(h.stats.mismatches, 1);
  assert.equal(h.room.phase, 'waiting');
});

test('MOVE is deduplicated by requestId and conflicting content is rejected', () => {
  const h = harness();
  const { gameId } = started(h);
  h.cmd('host', move(gameId, 1, HASH0, HASH1, 'r1'), 4_000);
  const commit = h.last('host', 'COMMIT');
  assert.equal(commit.step, 1);
  assert.deepEqual(commit.from, [7, 7]);
  assert.equal(h.last('guest', 'COMMIT').requestId, 'r1');
  const before = h.messages('host', 'COMMIT').length;
  h.cmd('host', move(gameId, 1, HASH0, HASH1, 'r1'), 4_000);
  assert.equal(h.messages('host', 'COMMIT').length, before + 1, 'retry returns the original COMMIT');
  assert.equal(h.messages('guest', 'COMMIT').length, before, 'no second broadcast');
  assert.throws(() => h.cmd('host', move(gameId, 1, HASH0, HASH2, 'r1'), 4_000), /REQUEST_CONFLICT/);
  assert.throws(() => h.cmd('guest', move(gameId, 2, HASH2, HASH1, 'r2'), 4_000), /HASH_MISMATCH/);
  assert.equal(h.last('host', 'PAUSE').reason, 'disagreement');
});

test('clock deadline decides before a late checkmate can be committed', () => {
  const h = harness();
  const { gameId } = started(h, 3_000);
  // Due at 3 000 + 60 000. One millisecond before is legal, at the deadline it is not.
  h.cmd('host', move(gameId, 1, HASH0, HASH1, 'r1'), 62_999);
  assert.equal(h.last('host', 'COMMIT').step, 1);
  h.cmd('guest', move(gameId, 2, HASH1, HASH2, 'r2', [1, 2], [2, 2]), 62_999);
  const blackDue = 62_999 + 60_000;
  // The service checks the deadline before accepting the request: a checkmate
  // arriving exactly at the deadline never reaches the move queue.
  assert.throws(() => h.cmd('host', {
    ...move(gameId, 3, HASH2, HASH2, 'r3'), result: '1-0', reason: 'checkmate',
  }, blackDue), /GAME_OVER/);
  assert.equal(field(h.last('host', 'FINISH').outcome).reason, 'step_timeout');
  assert.equal(field(h.last('host', 'FINISH').outcome).result, '0-1');
  assert.equal(h.messages('host', 'COMMIT').length, 2, 'the late move is not recorded');
});

test('terminal claim needs the opponent END_OK; a disagreement triggers replay', () => {
  const h = harness();
  const { gameId } = started(h);
  h.cmd('host', { ...move(gameId, 1, HASH0, HASH1, 'r1'), result: '1-0', reason: 'checkmate' }, 4_000);
  assert.equal(field(h.last('host', 'COMMIT').pending).result, '1-0');
  assert.equal(h.room.phase, 'confirming');
  h.cmd('guest', { type: 'END_OK', gameId, step: 1, hash: HASH1, result: '1-0', reason: 'checkmate', requestId: 'e1' }, 4_100);
  assert.equal(field(h.last('host', 'FINISH').outcome).result, '1-0');
  assert.equal(h.room.phase, 'finished');
  const record = h.store.read(gameId, h.last('guest', 'BEGIN').readToken as string);
  assert.equal(record.step, 1);
  assert.equal(record.record.result, '1-0');
});

test('chat is split into player and spectator channels during a game', () => {
  const h = harness();
  h.room.join(h.peer('host'), { type: 'JOIN', role: 'player' }, 0);
  h.room.join(h.peer('viewer', '观众甲'), { type: 'JOIN', role: 'spectator' }, 0);
  h.cmd('host', { type: 'APPROVE', applicationId: h.last('host', 'APPLICATION').applicationId, requestId: 'a-viewer' }, 0);
  h.room.join(h.peer('guest', '小周'), { type: 'JOIN', role: 'player' }, 0);
  h.cmd('host', { type: 'APPROVE', applicationId: h.messages('host', 'APPLICATION')[1].applicationId, requestId: 'a-guest' }, 0);
  startedAfterSeats(h, 3_000);
  h.cmd('host', { type: 'CHAT', text: '这步好棋 👍🎉', requestId: 'c1' }, 3_100);
  assert.equal(h.last('guest', 'CHAT').channel, 'player');
  assert.equal(h.last('guest', 'CHAT').text, '这步好棋 👍🎉');
  h.cmd('host', { type: 'CHAT', text: '👨‍👩‍👧‍👦', requestId: 'c1-emoji' }, 3_150);
  assert.equal(h.last('guest', 'CHAT').text, '👨‍👩‍👧‍👦');
  assert.equal(h.messages('viewer', 'CHAT').length, 0);
  h.cmd('viewer', { type: 'CHAT', text: '观众席见', requestId: 'c2' }, 3_200);
  assert.equal(h.last('viewer', 'CHAT').channel, 'spectator');
  assert.equal(h.messages('host', 'CHAT').length, 2);
  h.cmd('viewer', { type: 'CHAT', text: '第二条', requestId: 'c3' }, 3_300);
  h.cmd('viewer', { type: 'CHAT', text: '第三条', requestId: 'c4' }, 3_400);
  assert.throws(() => h.cmd('viewer', { type: 'CHAT', text: '第四条', requestId: 'c5' }, 3_500), /RATE_LIMIT/);
});

// Reuse the start handshake once all seats are already bound.
function startedAfterSeats(h: Harness, at: number) {
  h.cmd('host', { type: 'READY', ready: true, revision: 1, requestId: 'ready-host' }, 0);
  h.cmd('guest', { type: 'READY', ready: true, revision: 1, requestId: 'ready-guest' }, 0);
  h.cmd('host', { type: 'START', revision: 1, requestId: 'start-1' }, 0);
  const gameId = h.last('host', 'START').gameId as string;
  h.cmd('host', { type: 'START_OK', gameId, hash: HASH0, requestId: 'ok-host' }, 0);
  h.cmd('guest', { type: 'START_OK', gameId, hash: HASH0, requestId: 'ok-guest' }, 0);
  h.room.tick(at);
  return { gameId };
}

test('spectator cap is six and hiding spectators removes existing viewers', () => {
  const h = harness();
  h.room.join(h.peer('host'), { type: 'JOIN', role: 'player' }, 0);
  for (let i = 0; i < 6; i++) {
    h.room.join(h.peer(`v${i}`), { type: 'JOIN', role: 'spectator' }, 0);
    h.cmd('host', { type: 'APPROVE', applicationId: h.messages('host', 'APPLICATION')[i].applicationId,
      requestId: `a${i}` }, 0);
  }
  assert.equal(h.room.lookup().spectatorSlots, 0);
  assert.throws(() => h.room.join(h.peer('v6'), { type: 'JOIN', role: 'spectator' }, 0), /SPECTATORS_FULL/);
  h.cmd('host', { type: 'SETTINGS', revision: 1, settings: { allowSpectators: false }, requestId: 's1' }, 0);
  assert.equal(h.room.lookup().spectatorSlots, 0);
  assert.equal(h.last('v0', 'LEFT').reason, 'spectators_disabled');
});

test('disconnect pauses the clock; RESUME + SYNC_OK from both seats restores it', () => {
  const h = harness();
  const { gameId } = started(h);
  h.room.disconnect(h.peer('guest'), 10_000);
  assert.equal(h.last('host', 'PAUSE').reason, 'disconnect');
  assert.equal(h.last('host', 'PAUSE').phase, 'paused');
  const resumeToken = h.last('guest', 'JOINED').resumeToken as string;
  h.room.join(h.peer('guest'), { type: 'RESUME', roomId: h.room.roomId, gameId,
    resumeToken, step: 0, hash: HASH0 }, 11_000);
  assert.equal(h.stats.reconnects, 1);
  assert.equal(h.last('guest', 'JOINED').type, 'JOINED');
  h.cmd('host', { type: 'SYNC_OK', gameId, step: 0, hash: HASH0, requestId: 'sync-host' }, 11_000);
  h.cmd('guest', { type: 'SYNC_OK', gameId, step: 0, hash: HASH0, requestId: 'sync-guest' }, 11_000);
  assert.equal(h.last('host', 'RESUMED').type, 'RESUMED');
  assert.equal(h.room.phase, 'playing');
  assert.ok(h.last('host', 'RESUMED').protectionMs as number < 30_000, 'protection is not reset on reconnect');
});

test('protection exhaustion while a player is absent resumes the clock instead of ending', () => {
  const h = harness();
  started(h);
  h.room.disconnect(h.peer('guest'), 10_000);
  h.room.tick(40_000);
  assert.equal(h.last('host', 'RESUMED').type, 'RESUMED');
  assert.equal(h.room.phase, 'playing');
});

test('draw offer, limit, resignation and rematch reset the room', () => {
  const h = harness();
  const { gameId } = started(h);
  h.cmd('host', { type: 'OFFER_DRAW', gameId, requestId: 'd1' }, 4_000);
  assert.equal(field(h.last('guest', 'DRAW_OFFER').drawOffer).side, 'red');
  assert.throws(() => h.cmd('host', { type: 'OFFER_DRAW', gameId, requestId: 'd2' }, 4_000), /DRAW_PENDING/);
  h.cmd('guest', { type: 'ANSWER_DRAW', gameId, accept: true, requestId: 'd3' }, 4_100);
  assert.equal(field(h.last('host', 'FINISH').outcome).reason, 'draw_agreed');
  h.cmd('host', { type: 'REMATCH', gameId, accept: true, requestId: 'm1' }, 4_200);
  h.cmd('guest', { type: 'REMATCH', gameId, accept: true, requestId: 'm2' }, 4_200);
  assert.equal(h.room.phase, 'waiting');
  assert.equal(h.room.lookup().settings.hostColor, 'black', 'colors are swapped for the new game');
  assert.equal(h.room.lookup().revision, 2);
});
