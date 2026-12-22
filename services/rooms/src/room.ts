import { randomInt, randomUUID } from 'node:crypto';
import { jieqiInitialBoard, jieqiInitialHash } from '../../../modules/jieqi-engine/rules.ts';
import { Game } from './game.ts';
import { jieqiVersion } from './jieqi.ts';
import { Store, StorageError, type Header } from './store.ts';
import {
  check, fingerprint, flag, hash, id, idleMs, initialBoard, Limit, maxSpectators, opposite,
  rulesVersion, secret, settings, text, type Color, type Fields, type Role, type Settings, type Variant,
} from './protocol.ts';

const maxApplications = 24;

export interface Guest {
  id: string;
  nickname: string;
  /** Selected by the authenticated transport. LAN and legacy clients default to Xiangqi. */
  variant?: Variant;
  /** Private account scope for archives. Never part of the public profile. */
  readerScope?: string;
  room?: Room;
}
export const readerKey = (guest: Guest, token: string) => guest.readerScope ? `${guest.readerScope}:${token}` : token;
export interface Peer {
  guest: Guest;
  send: (data: Fields) => void;
}
export interface Stats {
  reconnects: number;
  mismatches: number;
  interruptions: Record<string, number>;
  storageErrors: number;
}
interface Receipt { signature: string; reply: Fields }
interface Member {
  guest: Guest;
  role: Role;
  peer?: Peer;
  disconnectedAt?: number;
  resumeToken: string;
  readToken?: string;
  ready: boolean;
  rematch: boolean;
  muted: boolean;
  blocked: Set<string>;
  chatLimit: Limit;
  reportLimit: Limit;
  receipts: Map<string, Receipt>;
  commits: Map<string, Receipt>;
  thinking?: { key: string; signature: string; promise: Promise<void> };
}
interface Application { applicationId: string; peer: Peer; role: Role; expires: number }
interface Setup {
  gameId: string;
  players: Header['players'];
  hashes: Map<string, string>;
  expires: number;
  startsAt?: number;
}
interface ChatEntry { message: Fields; recipients: Set<string> }
const profile = ({ id, nickname }: Guest) => ({ id, nickname });

export class Room {
  readonly roomId = randomUUID();
  readonly code: string;
  readonly host: Guest;
  readonly variant: Variant;
  readonly invite = secret();
  readonly inviteExpiresAt = Date.now() + idleMs;
  closed = false;
  private store: Store;
  private stats: Stats;
  private members = new Map<string, Member>();
  private applications = new Map<string, Application>();
  // A host in the lobby can review requests without taking over a seat on another device.
  private lobbyHosts = new Set<Peer>();
  private config: Settings;
  private revision = 1;
  private setup?: Setup;
  private game?: Game;
  private activity: number;
  private chats = new Map<string, ChatEntry[]>();
  private chatId = 0;
  private presenceId = 0;

  constructor(store: Store, stats: Stats, code: string, host: Guest, config: Settings, at: number) {
    this.store = store;
    this.stats = stats;
    this.code = code;
    this.host = host;
    this.variant = host.variant ?? 'xiangqi';
    this.config = config;
    this.activity = at;
    this.seat(host, 'player');
  }

  get phase() {
    if (this.closed) return 'closed';
    if (this.game) return this.game.phase;
    return this.setup ? (this.setup.startsAt === undefined ? 'starting' : 'countdown') : 'waiting';
  }
  get active() { return !!this.game && this.game.phase !== 'finished'; }
  private get opening() { return this.variant === 'jieqi' ? jieqiInitialBoard : initialBoard; }
  private get players() { return [...this.members.values()].filter(m => m.role === 'player'); }
  private get spectators() { return [...this.members.values()].filter(m => m.role === 'spectator'); }

  listing() {
    if (!this.config.listed || (!this.members.get(this.host.id)?.peer && !this.lobbyHosts.size) || this.applications.size >= maxApplications ||
        !['waiting', 'starting', 'countdown', 'playing', 'paused'].includes(this.phase)) return;
    const view = this.lookup();
    if (view.playerSlots > 0 || view.spectatorSlots > 0) return view;
  }

  lookup() {
    return {
      mode: 'online', variant: this.variant, roomId: this.roomId, code: this.code, host: this.host.nickname, phase: this.phase,
      settings: this.config, revision: this.revision, rulesVersion,
      playerSlots: this.phase === 'waiting' ? 2 - this.players.length : 0,
      spectatorSlots: this.config.allowSpectators && this.phase !== 'finished' ? maxSpectators - this.spectators.length : 0,
    };
  }

  creation() {
    return {
      ...this.lookup(), memberId: this.host.id, resumeToken: this.members.get(this.host.id)!.resumeToken,
      invitation: { mode: 'online', variant: this.variant, roomId: this.roomId, code: this.code, inviteToken: this.invite, expiresAt: this.inviteExpiresAt },
    };
  }

  seatFor(guest: Guest) {
    const member = this.members.get(guest.id);
    if (this.closed || member?.guest !== guest) return;
    return {
      roomId: this.roomId, code: this.code, memberId: guest.id, resumeToken: member.resumeToken,
      gameId: this.game?.header.gameId,
      ...(guest === this.host ? { invite: this.invite, pendingApplications: this.applications.size } : {}),
    };
  }

  private broadcast(data: Fields | ((viewerId: string) => Fields)) {
    for (const m of this.members.values()) m.peer?.send(typeof data === 'function' ? data(m.guest.id) : data);
  }

  private presence(at: number) {
    this.broadcast({
      type: 'PRESENCE', sequence: ++this.presenceId, ...this.lookup(),
      members: [...this.members.values()].map(m => ({
        ...profile(m.guest), host: m.guest === this.host, role: m.role, connected: !!m.peer,
        ready: m.ready, muted: m.muted, rematch: m.rematch,
      })),
      gameId: this.game?.header.gameId ?? this.setup?.gameId,
      game: this.game?.view(at),
    });
  }

  private seat(guest: Guest, role: Role, peer?: Peer) {
    const member: Member = {
      guest, role, peer, resumeToken: secret(), ready: false, rematch: false, muted: false,
      blocked: new Set(), chatLimit: new Limit(), reportLimit: new Limit(), receipts: new Map(), commits: new Map(),
    };
    if (this.game) {
      member.readToken = secret();
      this.store.grant(this.game.header.gameId, readerKey(guest, member.readToken));
    }
    guest.room = this;
    this.members.set(guest.id, member);
    return member;
  }

  private welcome(member: Member, input: Fields, at: number) {
    const { peer, guest, resumeToken, readToken, role } = member;
    peer!.send({ type: 'JOINED', roomId: this.roomId, memberId: guest.id, role, resumeToken, readToken });
    if (this.game) peer!.send(this.game.sync(input, at, guest.id));
    if (this.setup) peer!.send(this.startInfo(at));
    if (guest === this.host) for (const app of this.applications.values()) peer!.send(this.applicationView(app));
    this.presence(at);
  }

  private available(role: Role) {
    check(this.phase !== 'finished', 'ROOM_FINISHED');
    if (role === 'player') check(this.phase === 'waiting' && this.players.length < 2, 'SEAT_TAKEN');
    else {
      check(this.config.allowSpectators, 'SPECTATORS_DISABLED');
      check(this.spectators.length < maxSpectators, 'SPECTATORS_FULL');
    }
  }

  private applicationView(app: Application) {
    return { type: 'APPLICATION', applicationId: app.applicationId, role: app.role, ...profile(app.peer.guest) };
  }

  private notifyHost(data: Fields) {
    this.members.get(this.host.id)?.peer?.send(data);
    for (const peer of this.lobbyHosts) peer.send(data);
  }

  private closeApplication(app: Application) {
    this.applications.delete(app.applicationId);
    this.notifyHost({ type: 'APPLICATION_CLOSED', applicationId: app.applicationId });
  }

  private apply(peer: Peer, role: Role, at: number) {
    this.available(role);
    check(this.applications.size < maxApplications, 'TOO_MANY_APPLICATIONS');
    check(!this.applicationOf(peer.guest), 'ALREADY_PENDING');
    const app = { applicationId: randomUUID(), role, peer, expires: at + 60_000 };
    this.applications.set(app.applicationId, app);
    peer.guest.room = this;
    this.notifyHost(this.applicationView(app));
    peer.send({ type: 'PENDING', roomId: this.roomId, applicationId: app.applicationId, role });
  }

  private applicationOf(guest: Guest) {
    return [...this.applications.values()].find(app => app.peer.guest === guest);
  }

  private reject(app: Application, reason: string) {
    this.closeApplication(app);
    const { guest } = app.peer;
    if (!this.members.has(guest.id)) guest.room = undefined;
    app.peer.send({ type: 'REJECTED', applicationId: app.applicationId, reason });
  }

  private approve(input: Fields, at: number) {
    const app = this.applications.get(id(input.applicationId));
    check(app, 'NO_APPLICATION');
    if (input.type === 'REJECT') return this.reject(app, 'declined');
    try { this.available(app.role); }
    catch (error) { this.reject(app, 'unavailable'); throw error; }
    const { guest } = app.peer;
    let member = this.members.get(guest.id);
    if (member) {
      check(member.role === 'spectator' && app.role === 'player', 'ALREADY_JOINED');
      member.role = 'player';
      member.muted = false;
    } else member = this.seat(guest, app.role, app.peer);
    this.closeApplication(app);
    this.welcome(member, {}, at);
  }

  join(peer: Peer, input: Fields, at: number) {
    this.tick(at);
    check(!this.closed, 'ROOM_CLOSED');
    const { guest } = peer;
    check(!guest.room || guest.room === this, 'ALREADY_IN_ROOM');
    const member = this.members.get(guest.id);
    if (input.type === 'WATCH_APPLICATIONS') {
      check(guest === this.host, 'HOST_ONLY', 403);
      check(member && member.resumeToken === input.resumeToken, 'BAD_RESUME', 403);
      check(this.lobbyHosts.size < 4, 'RATE_LIMIT', 429);
      this.lobbyHosts.add(peer);
      peer.send({ type: 'APPLICATIONS', roomId: this.roomId,
        applications: [...this.applications.values()].map(app => this.applicationView(app)) });
      return;
    }
    if (input.type === 'RESUME') {
      check(member && member.resumeToken === input.resumeToken, 'BAD_RESUME', 403);
      if (this.game) {
        check(input.gameId === this.game.header.gameId, 'WRONG_GAME');
        this.game.sync(input, at, guest.id); // Validate the supplied cursor before replacing an existing socket.
      } else check(!input.gameId || input.gameId === this.setup?.gameId, 'WRONG_GAME');
      if (member.peer && member.peer !== peer) {
        if (member.thinking) this.game?.cancelAI();
        member.peer.send({ type: 'REPLACED' });
      }
      member.peer = peer;
      member.disconnectedAt = undefined;
      this.stats.reconnects++;
      this.welcome(member, input, at);
    } else if (member) {
      check(guest === this.host && !member.peer && member.disconnectedAt === undefined, 'RESUME_REQUIRED');
      member.peer = peer;
      this.welcome(member, {}, at);
    } else {
      check(input.role === 'player' || input.role === 'spectator', 'BAD_ROLE');
      this.apply(peer, input.role, at);
      return;
    }
    this.activity = at;
  }

  private resetReady() {
    for (const m of this.players) { m.ready = false; m.rematch = false; }
  }

  private remove(member: Member, reason: string) {
    const { guest } = member;
    const app = this.applicationOf(guest);
    if (app) this.reject(app, reason);
    this.members.delete(guest.id);
    guest.room = undefined;
    member.peer?.send({ type: 'LEFT', roomId: this.roomId, reason });
    if (member.role === 'player') {
      this.game = undefined;
      this.setup = undefined;
      this.resetReady();
    }
  }

  private close(reason: string) {
    this.closed = true;
    for (const peer of this.lobbyHosts) peer.send({ type: 'LEFT', roomId: this.roomId, reason });
    this.lobbyHosts.clear();
    for (const app of this.applications.values()) this.reject(app, reason);
    for (const m of this.members.values()) this.remove(m, reason);
    this.chats.clear();
  }

  private configure(input: Fields) {
    check(this.phase === 'waiting', 'SETTINGS_LOCKED');
    const next = settings(input.settings, this.config);
    if (!next.allowSpectators) {
      for (const m of this.spectators) this.remove(m, 'spectators_disabled');
      for (const app of this.applications.values()) {
        if (app.role === 'spectator') this.reject(app, 'spectators_disabled');
      }
    }
    this.config = next;
    this.revision++;
    this.resetReady();
  }

  private startInfo(at: number) {
    const { gameId, players, startsAt } = this.setup!;
    return {
      type: startsAt === undefined ? 'START' : 'COUNTDOWN', gameId, players, rulesVersion, variant: this.variant, initialBoard: this.opening,
      revision: this.revision, settings: this.config, countdownMs: startsAt === undefined ? undefined : startsAt - at,
    };
  }

  private start(at: number) {
    const players = this.players;
    check(this.phase === 'waiting' && players.length === 2 && players.every(m => m.ready && m.peer), 'NOT_READY');
    const opponent = players.find(m => m.guest !== this.host)!.guest;
    const redHost = this.config.hostColor === 'random' ? randomInt(2) === 0 : this.config.hostColor === 'red';
    this.setup = {
      gameId: randomUUID(), players: { red: profile(redHost ? this.host : opponent), black: profile(redHost ? opponent : this.host) },
      hashes: new Map(), expires: at + 30_000,
    };
    this.broadcast(this.startInfo(at));
  }

  private cancel(reason: string) {
    this.broadcast({ type: 'CANCELLED', gameId: this.setup!.gameId, reason });
    this.setup = undefined;
    this.resetReady();
  }

  private confirmStart(member: Member, input: Fields, at: number) {
    const setup = this.setup;
    check(setup && input.gameId === setup.gameId && member.role === 'player', 'WRONG_GAME');
    if (input.type === 'CANCEL_START') return this.cancel('cancelled');
    check(setup.startsAt === undefined && !setup.hashes.has(member.guest.id), 'ALREADY_CONFIRMED');
    const initialHash = hash(input.hash);
    if (this.variant === 'jieqi' && initialHash !== jieqiInitialHash) {
      this.stats.mismatches++;
      return this.cancel('initial_mismatch');
    }
    setup.hashes.set(member.guest.id, initialHash);
    if (setup.hashes.size === 2) {
      if (new Set(setup.hashes.values()).size !== 1) {
        this.stats.mismatches++;
        return this.cancel('initial_mismatch');
      }
      setup.startsAt = at + 3000;
      this.broadcast(this.startInfo(at));
    }
  }

  private begin(setup: Setup, at: number) {
    const header = {
      gameId: setup.gameId, players: setup.players, roomId: this.roomId, variant: this.variant, initialBoard: this.opening,
      ...(this.variant === 'jieqi' && { jieqiVersion }),
      initialHash: setup.hashes.get(this.host.id)!, rulesVersion, settings: this.config,
    };
    const members = [...this.members.values()];
    const tokens = members.map(() => secret());
    try {
      this.game = new Game(this.store, header, members.map((m, i) => readerKey(m.guest, tokens[i])), at, {
        broadcast: message => this.broadcast(message),
        connected: side => !!this.members.get(header.players[side].id)?.peer,
        mismatch: () => this.stats.mismatches++,
        finished: (outcome, time) => {
          this.activity = time;
          if (outcome.result === '*') {
            const stats = this.stats.interruptions;
            stats[outcome.reason] = (stats[outcome.reason] ?? 0) + 1;
          }
        },
      });
    } catch (error) {
      if (error instanceof StorageError) {
        this.cancel('storage');
        this.presence(at);
      }
      throw error;
    }
    this.setup = undefined;
    members.forEach((m, i) => {
      m.commits.clear();
      m.readToken = tokens[i];
      m.peer?.send({ type: 'BEGIN', ...header, ...this.game!.view(at), readToken: m.readToken });
    });
  }

  private rematch(member: Member, input: Fields) {
    check(this.game?.phase === 'finished' && this.game.header.gameId === input.gameId, 'WRONG_GAME');
    check(member.role === 'player', 'PLAYER_ONLY');
    member.rematch = flag(input.accept);
    if (this.players.every(m => m.rematch)) {
      const oldColor = this.side(this.members.get(this.host.id)!);
      this.config = { ...this.config, hostColor: opposite(oldColor) };
      this.revision++;
      this.game = undefined;
      for (const m of this.members.values()) m.readToken = undefined;
      this.resetReady();
    }
  }

  private side(m: Member): Color {
    check(m.role === 'player', 'PLAYER_ONLY', 403);
    return this.game!.header.players.red.id === m.guest.id ? 'red' : 'black';
  }

  private chat(member: Member, input: Fields, at: number) {
    check(this.config.chatEnabled && !member.muted, 'CHAT_DISABLED');
    check(!['paused', 'storage', 'confirming'].includes(this.phase), 'CHAT_PAUSED');
    const body = text(input.text, 100);
    member.chatLimit.take(at, 3, 5000);
    const channel = this.active ? member.role : 'all';
    const message = {
      type: 'CHAT', sequence: ++this.chatId, channel, sender: profile(member.guest), text: body,
    };
    const recipients = new Set<string>();
    for (const m of this.members.values()) {
      if (!m.peer || m.blocked.has(member.guest.id) || (channel !== 'all' && channel !== m.role)) continue;
      m.peer.send(message);
      recipients.add(m.guest.id);
    }
    const recent = this.chats.get(channel) ?? [];
    recent.push({ message, recipients });
    if (recent.length > 50) recent.shift();
    this.chats.set(channel, recent);
  }

  private report(m: Member, input: Fields, at: number) {
    const ids = input.sequences;
    check(Array.isArray(ids) && ids.length > 0 && ids.length <= 10 && new Set(ids).size === ids.length);
    const visible = [...this.chats.values()].flat().filter(entry =>
      entry.recipients.has(m.guest.id) && ids.includes(entry.message.sequence));
    check(visible.length === ids.length, 'MESSAGE_NOT_AVAILABLE');
    m.reportLimit.take(at, 3, 60_000);
    this.store.report(this.roomId, m.guest.id, visible.map(entry => entry.message));
  }

  private handle(m: Member, input: Fields, at: number) {
    const host = m.guest === this.host;
    switch (input.type) {
      case 'REQUEST_SEAT':
        check(m.role === 'spectator', 'ALREADY_SEATED');
        return this.apply(m.peer!, 'player', at);
      case 'APPROVE': case 'REJECT':
        check(host, 'HOST_ONLY', 403);
        return this.approve(input, at);
      case 'MUTE': case 'REMOVE': {
        check(host, 'HOST_ONLY', 403);
        const target = this.members.get(id(input.memberId));
        check(target?.role === 'spectator', 'SPECTATORS_ONLY');
        if (input.type === 'MUTE') target.muted = flag(input.muted);
        else this.remove(target, 'removed');
        break;
      }
      case 'BLOCK': {
        const target = id(input.memberId);
        check(this.members.has(target) && m.guest.id !== target, 'BAD_TARGET');
        if (flag(input.blocked)) m.blocked.add(target);
        else m.blocked.delete(target);
        return;
      }
      case 'CHAT': return this.chat(m, input, at);
      case 'REPORT': return this.report(m, input, at);
      case 'SETTINGS':
        check(host, 'HOST_ONLY', 403);
        check(input.revision === this.revision, 'STALE_SETTINGS');
        this.configure(input);
        break;
      case 'READY':
        check(this.phase === 'waiting' && m.role === 'player', 'CANNOT_READY');
        check(input.revision === this.revision, 'STALE_SETTINGS');
        m.ready = flag(input.ready);
        break;
      case 'START':
        check(host, 'HOST_ONLY', 403);
        check(input.revision === this.revision, 'STALE_SETTINGS');
        this.start(at);
        break;
      case 'START_OK': case 'CANCEL_START':
        this.confirmStart(m, input, at);
        break;
      case 'REMATCH':
        this.rematch(m, input);
        break;
      case 'DISSOLVE':
        check(host, 'HOST_ONLY', 403);
        check(!this.active, 'RESIGN_FIRST');
        return this.close('dissolved');
      case 'LEAVE':
        check(!this.active || m.role === 'spectator', 'RESIGN_FIRST');
        // Leaving a room you host detaches this connection but keeps the room, seat and invite recoverable.
        if (host) {
          if (this.setup) this.cancel('left');
          this.detach(m, at);
          return;
        }
        if (m.role === 'player' && this.setup) this.cancel('left');
        this.remove(m, 'left');
        break;
      case 'BACKGROUND': return this.detach(m, at);
      case 'SYNC':
        check(this.game && input.gameId === this.game.header.gameId, 'WRONG_GAME');
        m.peer!.send(this.game.sync(input, at, m.guest.id));
        return;
      default:
        check(this.game && input.gameId === this.game.header.gameId, 'WRONG_GAME');
        return this.game.command(input, this.side(m), at);
    }
    this.presence(at);
  }

  command(peer: Peer, input: Fields, at: number) {
    this.tick(at);
    const m = this.members.get(peer.guest.id);
    if (!m && input.type === 'LEAVE') {
      const app = this.applicationOf(peer.guest);
      check(app?.peer === peer, 'NOT_JOINED');
      this.reject(app, 'cancelled');
      return peer.send({ type: 'ACK', requestId: input.requestId });
    }
    const review = this.lobbyHosts.has(peer) && (input.type === 'APPROVE' || input.type === 'REJECT');
    check(m && (m.peer === peer || review), 'NOT_JOINED', 403);
    const key = `${input.gameId === undefined ? '' : id(input.gameId)}/${id(input.requestId)}`;
    const signature = fingerprint(input);
    const previous = m.commits.get(key) ?? m.receipts.get(key);
    if (previous) {
      check(previous.signature === signature, 'REQUEST_CONFLICT', 409);
      return peer.send(previous.reply);
    }
    if (m.thinking?.key === key) {
      check(m.thinking.signature === signature, 'REQUEST_CONFLICT', 409);
      return m.thinking.promise;
    }
    const commit = this.handle(m, input, at);
    this.activity = at;
    if (commit instanceof Promise) {
      const promise = commit.then(reply => {
        m.commits.set(key, { signature, reply });
      }).finally(() => { if (m.thinking?.promise === promise) m.thinking = undefined; });
      m.thinking = { key, signature, promise };
      return promise;
    }
    if (commit) m.commits.set(key, { signature, reply: commit });
    else {
      const reply = { type: 'ACK', requestId: input.requestId };
      m.receipts.set(key, { signature, reply });
      if (m.receipts.size > 512) m.receipts.delete(m.receipts.keys().next().value!);
      peer.send(reply);
    }
  }

  private detach(m: Member, at: number) {
    m.peer = undefined;
    m.disconnectedAt = at;
    if (m.role === 'player') {
      m.ready = false;
      if (this.setup) this.cancel('disconnected');
      if (this.active) this.game!.disconnect(at);
    }
    this.presence(at);
  }

  disconnect(peer: Peer, at: number) {
    if (this.lobbyHosts.delete(peer)) return;
    const app = this.applicationOf(peer.guest);
    if (app?.peer === peer) this.reject(app, 'disconnected');
    const m = this.members.get(peer.guest.id);
    if (!m || m.peer !== peer) return;
    try { this.tick(at); }
    finally { if (!this.closed && m.peer === peer) this.detach(m, at); }
  }

  tick(at: number) {
    if (this.closed) return;
    if (this.setup?.startsAt !== undefined) {
      if (at >= this.setup.startsAt) this.begin(this.setup, this.setup.startsAt);
    } else if (this.setup && at >= this.setup.expires) {
      this.cancel('start_timeout');
      this.presence(at);
    }
    this.game?.tick(at);
    if (!this.active && at - this.activity >= idleMs) return this.close('idle');
    for (const app of this.applications.values()) {
      if (app.expires <= at) this.reject(app, 'expired');
    }
    for (const m of this.members.values()) {
      if (m.disconnectedAt === undefined || at - m.disconnectedAt < 30_000 || m.guest === this.host) continue;
      if (m.role === 'spectator' || this.phase === 'waiting') {
        this.remove(m, 'disconnected');
        this.presence(at);
      }
    }
  }
}
