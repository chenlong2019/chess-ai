import { randomInt } from 'node:crypto';
import { Room, readerKey, type Guest, type Peer, type Stats } from './room.ts';
import { Store, StorageError } from './store.ts';
import {
  check, Limit, nowMs, object, parse, protocolVersion, RequestError, rulesVersion, settings, type Fields,
} from './protocol.ts';

export { Limit, protocolVersion, RequestError, rulesVersion };
export { jieqiVersion } from './jieqi.ts';
export type { Guest, Peer };

/** LAN and authenticated play share the same state machine. Transports supply identity and lifecycle. */
export class RoomHub {
  readonly store: Store;
  readonly stats: Stats = { reconnects: 0, mismatches: 0, interruptions: {}, storageErrors: 0 };
  readonly rooms = new Map<string, Room>();
  private byCode = new Map<string, Room>();
  private limits = new WeakMap<Guest, { create: Limit; lookup: Limit; list: Limit }>();

  constructor(file: string) { this.store = new Store(file); }

  private limit(guest: Guest) {
    let entry = this.limits.get(guest);
    if (!entry) {
      entry = { create: new Limit(), lookup: new Limit(), list: new Limit() };
      this.limits.set(guest, entry);
    }
    return entry;
  }

  create(guest: Guest, body: unknown, origin: string) {
    const input = object(body);
    // One active membership per identity also makes a retried creation idempotent.
    let room = guest.room;
    if (!room || room.closed) {
      const config = settings(input.settings);
      this.limit(guest).create.take(Date.now(), 5, 60_000);
      let code = '';
      for (let attempt = 0; attempt < 100; attempt++) {
        const candidate = String(randomInt(1_000_000)).padStart(6, '0');
        if (!this.byCode.has(candidate)) { code = candidate; break; }
      }
      check(code, 'NO_FREE_CODE', 503);
      room = new Room(this.store, this.stats, code, guest, config, nowMs());
      this.rooms.set(room.roomId, room);
      this.byCode.set(code, room);
    }
    check(room.host === guest, 'ALREADY_IN_ROOM', 409);
    const invite = new URL(room.variant === 'jieqi' ? '/jieqi/online' : '/rooms/online', origin);
    invite.searchParams.set('roomId', room.roomId);
    invite.searchParams.set('code', room.code);
    invite.searchParams.set('invite', room.invite);
    invite.searchParams.set('expiresAt', String(room.inviteExpiresAt));
    return { ...room.creation(), inviteUrl: invite.toString() };
  }

  list(guest: Guest, role?: unknown, offset: unknown = '0') {
    this.limit(guest).list.take(Date.now(), 30, 60_000);
    check(role === undefined || role === 'player' || role === 'spectator', 'BAD_ROLE');
    check(typeof offset === 'string' && /^(0|[1-9]\d{0,5})$/.test(offset));
    const start = Number(offset);
    const limit = 12;
    const items = [];
    let total = 0;
    for (const room of this.rooms.values()) {
      if (room.variant !== (guest.variant ?? 'xiangqi')) continue;
      const view = room.listing();
      if (!view || (role === 'player' && !view.playerSlots) || (role === 'spectator' && !view.spectatorSlots)) continue;
      if (total >= start && items.length < limit) items.push(view);
      total++;
    }
    return { items, total, offset: start, limit };
  }

  lookup(guest: Guest, body: unknown) {
    this.limit(guest).lookup.take(Date.now(), 20, 60_000);
    const input = object(body);
    if (input.mode !== undefined) check(input.mode === 'online', 'BAD_MODE');
    const code = typeof input.code === 'string' ? input.code.replace(/\s/g, '') : undefined;
    if (input.roomId !== undefined || input.invite !== undefined) {
      const room = this.rooms.get(String(input.roomId));
      check(room && !room.closed && room.variant === (guest.variant ?? 'xiangqi'), 'ROOM_NOT_FOUND', 404);
      check(input.invite === room.invite, 'BAD_INVITE');
      check(room.inviteExpiresAt > Date.now(), 'INVITE_EXPIRED', 410);
      if (code) check(code === room.code, 'BAD_CODE');
      return room.lookup();
    }
    check(code && /^\d{6}$/.test(code), 'BAD_CODE');
    const room = this.byCode.get(code);
    check(room && !room.closed && room.variant === (guest.variant ?? 'xiangqi'), 'ROOM_NOT_FOUND', 404);
    return room.lookup();
  }

  read(guest: Guest, game: string, token: string) {
    return this.store.read(game, readerKey(guest, token), Date.now(), guest.variant ?? 'xiangqi', guest.id);
  }

  connect(peer: Peer) {
    let room: Room | undefined;
    return {
      receive: (raw: string) => {
        let input: Fields | undefined;
        const failed = (error: unknown) => {
          this.observe(error);
          const code = error instanceof RequestError || error instanceof StorageError ? error.message : 'INTERNAL_ERROR';
          peer.send({ type: 'ERROR', code, status: error instanceof RequestError ? error.status : 500,
            requestId: typeof input?.requestId === 'string' ? input.requestId.slice(0, 80) : undefined });
        };
        try {
          input = parse(raw);
          if (room) {
            const pending = room.command(peer, input, nowMs());
            if (pending instanceof Promise) void pending.catch(failed);
          } else {
            check(input.type === 'JOIN' || input.type === 'RESUME' || input.type === 'WATCH_APPLICATIONS', 'JOIN_REQUIRED');
            if (input.protocolVersion !== undefined) check(input.protocolVersion === protocolVersion, 'VERSION_MISMATCH');
            if (input.rulesVersion !== undefined) check(input.rulesVersion === rulesVersion, 'RULES_MISMATCH');
            const target = this.rooms.get(String(input.roomId));
            check(target && !target.closed && target.variant === (peer.guest.variant ?? 'xiangqi'), 'ROOM_NOT_FOUND', 404);
            target.join(peer, input, nowMs());
            room = target;
          }
        } catch (error) { failed(error); }
      },
      disconnect: () => {
        try { room?.disconnect(peer, nowMs()); }
        catch (error) { this.observe(error); }
      },
    };
  }

  private observe(error: unknown) {
    if (error instanceof StorageError) this.stats.storageErrors++;
  }

  tick() {
    const at = nowMs();
    for (const [id, room] of this.rooms) {
      try { room.tick(at); }
      catch (error) { this.observe(error); }
      if (room.closed) { this.rooms.delete(id); this.byCode.delete(room.code); }
    }
  }
}
