/**
 * 房间会话状态机（与 React 无关，可单独测试）。
 *
 * 职责：
 *   1. 一条 WS 连接的生命周期（JOIN / RESUME / 自动重连 / 存活探测）
 *   2. 服务端广播 → 本地快照（房间、席位、时钟、聊天）
 *   3. 本地独立重放对手与自己的着法，并用校验值对账（PRD §6）
 *   4. 暂停恢复时的 SYNC_OK / END_OK 确认
 *
 * 所有对外操作都不抛异常：失败写进 snapshot.error，界面统一提示。
 */
import type { GridPoint } from '../types';
import { jieqiInitialBoard, jieqiInitialHash } from '../../../modules/jieqi-engine/rules';
import { readReveals } from '../../jieqi/online';
import { boardHash, MoveError } from './board';
import { appendMove, feedbackFor, hashAtStep, opening, prepareMove, targetsFor, type MatchBoard, type MatchFeedback } from './match';
import { asFlag, asList, asNumber, asRecord, asText, browserSocket, decodeMessage, openSocket, openState, type SocketFactory } from './client';
import {
  defaultSettings, initialBoard, opposite, protocolVersion, rulesVersion, type Activation, type RoomArchive, type RoomVariant, type ChatLine, type ClockView,
  type Color, type GameView, type LookupView, type MemberView, type Outcome, type Phase, type PlayerInfo,
  type RoomSettings, type Role, type Point, type Score, type WireMove,
} from './protocol';
import { requestId, RoomsError, type RoomIdentity, type RoomsService, type StoredSeat } from './service';
export { hashAtStep } from './match';

export type Connection = 'idle' | 'connecting' | 'online' | 'reconnecting' | 'replaced' | 'closed';
export type Stage = 'idle' | 'pending' | 'room';

export interface Application {
  applicationId: string;
  role: Role;
  id: string;
  nickname: string;
  at: number;
}

function readApplication(message: Record<string, unknown>): Application {
  return {
    applicationId: asText(message.applicationId), role: asText(message.role) as Role,
    id: asText(message.id), nickname: asText(message.nickname), at: Date.now(),
  };
}

export interface RoomSnapshot {
  connection: Connection;
  stage: Stage;
  /** 'idle' 表示房间存在但对局还没开始。 */
  phase: Phase | 'idle';
  origin: string;
  code: string;
  roomId: string;
  invite: string;
  inviteUrl: string;
  me: PlayerInfo | null;
  recoverable: StoredSeat | null;
  memberId: string;
  role: Role | null;
  side: Color | null;
  host: boolean;
  members: MemberView[];
  applications: Application[];
  revision: number;
  settings: RoomSettings;
  players: Record<Color, PlayerInfo> | null;
  game: GameView | null;
  board: MatchBoard;
  initialText: string;
  lastMove: { from: Point; to: Point } | null;
  feedback: MatchFeedback | null;
  submitting: boolean;
  aiMode: 'once' | 'auto' | null;
  chat: ChatLine[];
  archive: RoomArchive | null;
  archiveFailed?: boolean;
  /** 一次性提示（房间解散、被移出、对手掉线等）。 */
  notice: string;
  /** 错误码，界面翻译成中文后调用 dismissError 清掉。 */
  error: string;
  /** 收到当前 game 状态的本地时刻，用于把服务端时钟插值成倒计时。 */
  receivedAt: number;
  unread: number;
  countdownMs: number;
}

const blank = (variant: RoomVariant = 'xiangqi'): RoomSnapshot => ({
  connection: 'idle', stage: 'idle', phase: 'idle', origin: '', code: '', roomId: '', invite: '', inviteUrl: '',
  me: null, recoverable: null, memberId: '', role: null, side: null, host: false, members: [], applications: [], revision: 1,
  settings: defaultSettings, players: null, game: null, board: opening(variant), initialText: variant === 'jieqi' ? jieqiInitialBoard : initialBoard,
  lastMove: null, feedback: null, submitting: false, aiMode: null, chat: [], archive: null, notice: '', error: '', receivedAt: 0, unread: 0, countdownMs: 0,
});

interface Pending {
  resolve: (message: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface RoomSessionOptions {
  factory?: SocketFactory;
  /** 收到对局结束自动拉取棋谱存档，默认开启。 */
  archive?: boolean;
}

export class RoomSession {
  readonly service: RoomsService;
  private options: RoomSessionOptions;
  private socket?: ReturnType<typeof browserSocket>;
  private listeners = new Set<() => void>();
  private pending = new Map<string, Pending>();
  private snapshot: RoomSnapshot;
  private resumeToken = '';
  private opening = 0;
  private joining?: { roomId: string; role: Role };
  private watching = false;
  private readToken = '';
  private setupId = '';
  private nickname = '';
  private seat?: StoredSeat;
  private attempts = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setInterval>;
  private lastMessageAt = 0;
  private archived = false;
  private disposed = false;
  /** 切到后台时主动挂起，回到前台再恢复，避免前后台切换被当成掉线。 */
  private paused = false;

  constructor(service: RoomsService, guest: RoomIdentity, options: RoomSessionOptions = {}) {
    this.service = service;
    this.options = options;
    this.nickname = guest.nickname;
    this.snapshot = { ...blank(service.variant), origin: service.origin, recoverable: guest.seat ?? null,
      me: { id: guest.guestId, nickname: guest.nickname }, settings: defaultSettings };
  }

  // ---------------------------------------------------------------- 订阅

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.snapshot;

  private patch(change: Partial<RoomSnapshot>) {
    let changed = false;
    for (const key of Object.keys(change) as (keyof RoomSnapshot)[]) {
      if (this.snapshot[key] !== change[key]) { changed = true; break; }
    }
    if (!changed) return;
    const next = { ...this.snapshot, ...change };
    if (next.connection !== 'online' || next.role !== 'player' || !next.settings.allowAI || next.error ||
        next.game?.phase !== 'playing' || next.game.gameId !== this.snapshot.game?.gameId ||
        (next.aiMode === 'once' && (next.side !== next.board.turn ||
          (next.submitting && next.board.variant !== 'jieqi')))) next.aiMode = null;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  dismissError() { this.patch({ error: '' }); }
  dismissNotice() { this.patch({ notice: '' }); }

  setAI(aiMode: RoomSnapshot['aiMode']) {
    if (aiMode === 'once' && !this.myTurn) return;
    const { board, submitting, game } = this.snapshot;
    if (!aiMode && this.snapshot.aiMode && submitting && board.variant === 'jieqi' && game) {
      void this.run({ type: 'CANCEL_AI', gameId: game.gameId, step: game.step + 1 }, true);
    }
    this.patch({ aiMode, error: '' });
  }

  aiFailed() { this.patch({ error: 'AI_FAILED' }); }

  // ---------------------------------------------------------------- 进入

  /** 房主建房：REST 建房 → 连 WS → 以房主身份加入。 */
  async create(settings: RoomSettings) {
    this.patch({ connection: 'connecting', error: '' });
    try {
      const activation = await this.service.createRoom(settings);
      if (this.disposed) return;
      this.applyActivation(activation);
      await this.open(false);
    } catch (error) { this.fail(error); }
  }

  /** 加入已有房间（通过房间号或邀请链接查到的房间）。 */
  async join(lookup: LookupView, role: Role) {
    if ((lookup.variant ?? 'xiangqi') !== this.service.variant) return this.fail(new RoomsError('BAD_MODE'));
    this.patch({
      connection: 'connecting', error: '', notice: '', stage: 'room', roomId: lookup.roomId, code: lookup.code,
      settings: lookup.settings, revision: lookup.revision, invite: '',
    });
    this.joining = { roomId: lookup.roomId, role };
    await this.open(false);
  }

  /** 大厅只订阅房主的待办，不恢复或替换另一台设备上的对局连接。 */
  watchApplications() {
    const seat = this.snapshot.recoverable;
    if (!this.service.supportsApplicationWatch || !seat?.invite || this.snapshot.stage !== 'idle' ||
        this.disposed || this.watching) return;
    this.watching = true;
    this.seat = seat;
    this.patch({ connection: 'connecting', error: '' });
    void this.open(false);
  }

  /** 断线重连或从后台回来时恢复席位。 */
  async resume(seat: StoredSeat) {
    if (seat.origin !== this.service.origin || seat.memberId !== this.snapshot.me?.id) return this.fail(new RoomsError('BAD_RESUME'));
    if (this.watching) this.close(true);
    this.seat = seat;
    this.resumeToken = seat.resumeToken;
    this.patch({
      stage: 'room', connection: 'connecting', error: '', roomId: seat.roomId, code: seat.code, memberId: seat.memberId,
      invite: seat.invite ?? '', notice: '', applications: [],
    });
    await this.open(true);
  }

  private applyActivation(activation: Activation) {
    this.resumeToken = activation.resumeToken;
    this.patch({
      stage: 'room', roomId: activation.roomId, code: activation.code, memberId: activation.memberId,
      role: 'player', revision: activation.revision, settings: activation.settings,
      invite: activation.invitation?.inviteToken ?? '', inviteUrl: activation.inviteUrl ?? '',
    });
    this.seat = {
      origin: this.service.origin, roomId: activation.roomId, code: activation.code,
      memberId: activation.memberId, resumeToken: activation.resumeToken, savedAt: Date.now(),
      invite: activation.invitation?.inviteToken,
    };
    void this.service.saveSeat(this.seat);
  }

  // ---------------------------------------------------------------- 连接

  private async open(resume: boolean) {
    if (this.disposed || this.paused) return;
    const opening = ++this.opening;
    this.clearRetry();
    let socket: ReturnType<typeof browserSocket>;
    try {
      const target = await this.service.socket();
      if (opening !== this.opening) return;
      socket = await openSocket(this.options.factory ?? browserSocket, target);
    } catch (error) {
      if (opening !== this.opening) return;
      if (error instanceof RoomsError && error.status === 401) return this.exit('AUTH_REQUIRED');
      if (this.attempts >= 6 || (error instanceof RoomsError && error.status === 429)) return this.unavailable();
      this.patch({ connection: 'reconnecting', error: (error as Error).message === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK' });
      this.scheduleRetry();
      return;
    }
    if (opening !== this.opening) { socket.close(); return; }
    this.socket = socket;
    socket.onopen = () => { /* openSocket 已经等到了 open */ };
    socket.onmessage = event => {
      if (socket !== this.socket) return;
      const message = decodeMessage(event.data);
      if (message) this.receive(message);
    };
    socket.onerror = () => {};
    socket.onclose = event => {
      if (socket !== this.socket) return;
      if (event?.code === 4401) this.exit('AUTH_REQUIRED');
      else this.dropped(socket);
    };
    this.lastMessageAt = Date.now();
    this.startWatchdog();
    this.patch({ connection: 'connecting' });
    if (this.watching && this.seat) {
      this.post({ type: 'WATCH_APPLICATIONS', roomId: this.seat.roomId, resumeToken: this.seat.resumeToken,
        protocolVersion, rulesVersion });
    } else if (resume) {
      this.post({
        type: 'RESUME', roomId: this.snapshot.roomId, resumeToken: this.resumeToken,
        gameId: this.snapshot.game?.gameId ?? this.seat?.gameId, step: this.snapshot.board.moves.length,
        hash: hashAtStep(this.snapshot.board, this.snapshot.board.moves.length),
        protocolVersion, rulesVersion,
      });
    } else {
      this.post({
        type: 'JOIN', roomId: this.joining?.roomId ?? this.snapshot.roomId, role: this.joining?.role ?? 'player',
        protocolVersion, rulesVersion,
      });
    }
  }

  private dropped(socket: ReturnType<typeof browserSocket>) {
    if (this.socket !== socket) return;
    this.socket = undefined;
    this.rejectAll(new RoomsError('DISCONNECTED'));
    const { connection, stage } = this.snapshot;
    if (connection === 'replaced' || connection === 'closed' || this.disposed || this.paused) return;
    if (stage === 'idle' && !this.watching) return;
    this.patch({ connection: 'reconnecting' });
    this.scheduleRetry();
  }

  /** 进入后台：告知服务端释放席位，并停掉重连，等用户回来。 */
  background() {
    if (this.snapshot.stage === 'idle' || this.paused) return;
    // A pending JOIN has no seat to RESUME. Closing its socket cancels the request on the server.
    if (this.joining || (this.snapshot.role === 'spectator' && this.snapshot.phase === 'idle')) return;
    this.paused = true;
    this.opening++;
    this.clearRetry();
    this.post({ type: 'BACKGROUND', requestId: requestId() });
    this.rejectAll(new RoomsError('CLOSED'));
    const socket = this.socket;
    this.socket = undefined;
    if (socket) { socket.onclose = null; try { socket.close(); } catch { /* 已关闭 */ } }
    this.stopWatchdog();
    this.patch({ connection: 'reconnecting' });
  }

  /** 回到前台：走 RESUME，把断线期间的手数补齐。 */
  reconnect() {
    if (!this.paused) return;
    this.paused = false;
    if (this.snapshot.stage === 'idle' || this.snapshot.connection === 'closed') return;
    void this.open(!!this.resumeToken);
  }

  private scheduleRetry() {
    if (this.disposed || this.paused || this.retryTimer) return;
    if (this.attempts >= 6) return this.unavailable();
    const delay = Math.min(6000, 500 * 2 ** Math.min(4, this.attempts++));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.disposed) return;
      if (this.resumeToken) void this.open(true);
      else if (this.watching || this.snapshot.stage !== 'idle') void this.open(false);
    }, delay);
  }

  private unavailable() {
    if (!this.watching) return this.exit('NO_SERVICE');
    this.patch({ connection: 'closed', error: 'NO_SERVICE' });
    this.close(true);
  }

  private clearRetry() {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = undefined; }
  }

  private startWatchdog() {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => {
      const { game, connection } = this.snapshot;
      if (connection === 'connecting' && Date.now() - this.lastMessageAt > 8000) this.socket?.close();
      if (connection !== 'online' || !game) return;
      // 对局进行中，在服务端心跳之外发一次 SYNC 当存活探测：
      // 既确认连接，又能把漏掉的手数补齐。
      if (Date.now() - this.lastMessageAt > 12_000) this.requestSync();
    }, 4000);
  }

  private stopWatchdog() {
    if (this.watchdog) { clearInterval(this.watchdog); this.watchdog = undefined; }
  }

  private post(message: Record<string, unknown>) {
    if (!this.socket || this.socket.readyState !== openState) return false;
    try { this.socket.send(JSON.stringify(message)); return true; }
    catch { return false; }
  }

  /** 带 requestId 的指令：等 ACK/COMMIT，或按错误码 reject。 */
  private command(message: Record<string, unknown>, timeoutMs = 8000) {
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = requestId();
      const payload = { ...message, requestId: id };
      if (!this.socket || this.socket.readyState !== openState) { reject(new RoomsError('DISCONNECTED')); return; }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RoomsError('TIMEOUT'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      if (!this.post(payload)) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RoomsError('DISCONNECTED'));
      }
    });
  }

  private settle(id: string, message: Record<string, unknown>) {
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    if (message.type === 'ERROR') entry.reject(new RoomsError(asText(message.code) || 'NETWORK', asNumber(message.status)));
    else entry.resolve(message);
  }

  private rejectAll(error: Error) {
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    this.pending.clear();
  }

  private async run(message: Record<string, unknown>, quiet = false) {
    try { await this.command(message); }
    catch (error) {
      const code = error instanceof RoomsError ? error.code : 'NETWORK';
      if (code === 'AI_CANCELLED' && message.type === 'MOVE' && message.ai) return;
      if (this.service.variant === 'jieqi' && message.type === 'MOVE' && ['HASH_MISMATCH', 'BAD_STEP', 'TIMEOUT'].includes(code)) {
        this.requestSync(true);
        return;
      }
      if (!quiet && code !== 'CLOSED') this.patch({ error: code });
    }
  }

  private fail(error: unknown) {
    const code = error instanceof RoomsError ? error.code : (error as Error)?.message || 'NETWORK';
    this.patch({ error: code, connection: 'idle' });
  }

  // ---------------------------------------------------------------- 收消息

  private receive(message: Record<string, unknown>) {
    this.lastMessageAt = Date.now();
    const type = asText(message.type);
    if (this.service.variant === 'jieqi' && ['START', 'COUNTDOWN', 'BEGIN', 'SYNC'].includes(type) &&
        (message.variant !== 'jieqi' || message.initialBoard !== jieqiInitialBoard)) return this.exit('RULES_MISMATCH');
    if (typeof message.requestId === 'string') this.settle(message.requestId, message);
    switch (type) {
      case 'ERROR': {
        const code = asText(message.code);
        if (this.watching && this.snapshot.connection === 'connecting' && code === 'RATE_LIMIT') return this.unavailable();
        if (this.snapshot.connection === 'connecting' || code === 'UNAUTHORIZED') this.exit(code);
        return;
      }
      case 'JOINED': return this.joined(message);
      case 'PENDING': return this.pendingApplication(message);
      case 'APPLICATIONS': {
        if (!this.watching || message.roomId !== this.seat?.roomId) return;
        this.attempts = 0;
        const applications = asList<Record<string, unknown>>(message.applications).map(readApplication);
        return this.patch({ applications, connection: 'online', error: '' });
      }
      case 'APPLICATION': return this.application(message);
      case 'APPLICATION_CLOSED':
        return this.patch({ applications: this.snapshot.applications.filter(item => item.applicationId !== message.applicationId) });
      case 'REJECTED': return this.rejected(message);
      case 'PRESENCE': return this.presence(message);
      case 'CHAT': return this.chat(message);
      case 'START': case 'COUNTDOWN': return this.starting(message, type === 'COUNTDOWN');
      case 'CANCELLED': return this.cancelled(message);
      case 'BEGIN': return this.begin(message);
      case 'COMMIT': return this.commit(message);
      case 'SYNC': return this.sync(message);
      case 'PAUSE': return this.view(message, {
        notice: asText(message.reason) === 'disagreement' ? '两端局面不一致，正在重新对齐' : '',
      });
      case 'RESUMED': case 'RECOVERED': return this.view(message, { notice: '' });
      case 'FINISH': return this.view(message, { archive: true });
      case 'DRAW_OFFER': case 'DRAW_DECLINED': case 'DRAW_EXPIRED': return this.view(message, {});
      case 'LEFT': return this.left(message);
      case 'REPLACED': return this.replaced();
      case 'ACK': return;
      default: return;
    }
  }

  private joined(message: Record<string, unknown>) {
    this.attempts = 0;
    this.joining = undefined;
    if (asText(message.resumeToken)) this.resumeToken = asText(message.resumeToken);
    if (asText(message.readToken)) this.readToken = asText(message.readToken);
    this.patch({
      connection: 'online', error: '', stage: 'room', applications: [], memberId: asText(message.memberId) || this.snapshot.memberId,
      role: (asText(message.role) as Role) || this.snapshot.role,
      roomId: asText(message.roomId) || this.snapshot.roomId,
    });
    if (this.snapshot.memberId && this.snapshot.roomId) {
      this.seat = {
        origin: this.service.origin, roomId: this.snapshot.roomId, code: this.snapshot.code,
        memberId: this.snapshot.memberId, resumeToken: this.resumeToken, savedAt: Date.now(),
        invite: this.snapshot.invite, gameId: this.seat?.gameId,
      };
      void this.service.saveSeat(this.seat);
    }
  }

  private pendingApplication(message: Record<string, unknown>) {
    this.attempts = 0;
    if (this.snapshot.memberId && this.snapshot.role === 'spectator') {
      this.patch({ notice: '已申请执子，等待房主确认' });
      return;
    }
    this.patch({ stage: 'pending', error: '', role: (asText(message.role) as Role) || null, connection: 'online' });
  }

  private application(message: Record<string, unknown>) {
    const entry = readApplication(message);
    if (!entry.applicationId) return;
    this.patch({ applications: [...this.snapshot.applications.filter(item => item.applicationId !== entry.applicationId), entry] });
  }

  private rejected(message: Record<string, unknown>) {
    const reason = asText(message.reason);
    const notice = reason === 'cancelled' ? '已取消申请' : reason === 'declined' ? '房主拒绝了你的申请'
      : reason === 'expired' ? '申请已超时，请重新申请' : '申请未通过：席位已满或已关闭';
    if (this.snapshot.memberId && this.snapshot.role === 'spectator') return this.patch({ notice });
    this.patch({ stage: 'idle', error: '', notice });
    this.close();
  }

  private presence(message: Record<string, unknown>) {
    const members = asList<Record<string, unknown>>(message.members).map(member => ({
      id: asText(member.id), nickname: asText(member.nickname), host: asFlag(member.host),
      role: (asText(member.role) as Role) || 'spectator', connected: asFlag(member.connected),
      ready: asFlag(member.ready), muted: asFlag(member.muted), rematch: asFlag(member.rematch),
    }));
    const self = members.find(member => member.id === this.snapshot.memberId);
    const roomPhase = asText(message.phase);
    const settings = this.settings(message.settings);
    const game = message.game ? this.gameView(message.game) : roomPhase === 'waiting' ? null : this.snapshot.game;
    if (!game && this.snapshot.game) {
      this.readToken = '';
      this.rememberGame(undefined);
      this.patch({ players: null, archive: null, archiveFailed: false, board: opening(this.service.variant), lastMove: null, feedback: null, submitting: false });
    }
    this.patch({
      connection: 'online', stage: 'room',
      phase: roomPhase === 'waiting' ? 'idle' : asPhase(roomPhase, this.snapshot.phase === 'idle' ? 'waiting' : this.snapshot.phase),
      roomId: asText(message.roomId) || this.snapshot.roomId,
      code: asText(message.code) || this.snapshot.code,
      members,
      revision: asNumber(message.revision, this.snapshot.revision),
      settings,
      host: self?.host ?? this.snapshot.host,
      role: self?.role ?? this.snapshot.role,
      side: this.sideOf(members, settings),
      game,
      receivedAt: game ? Date.now() : this.snapshot.receivedAt,
      // 兼容没有 APPLICATION_CLOSED 的旧局域网服务。
      applications: self?.host
        ? this.snapshot.applications.filter(item =>
          Date.now() - item.at < 65_000 && !members.some(member => member.id === item.id && member.role === item.role))
        : [],
    });
    // RESUME sends SYNC only to the returning peer. The other player must verify the same position too.
    if (game?.phase === 'paused' && self?.role === 'player'
      && members.filter(member => member.role === 'player' && member.connected).length === 2) {
      this.requestSync();
    }
  }

  private settings(value: unknown): RoomSettings {
    const raw = asRecord(value);
    if (!Object.keys(raw).length) return this.snapshot.settings;
    return {
      totalMinutes: asNumber(raw.totalMinutes, this.snapshot.settings.totalMinutes),
      stepSeconds: asNumber(raw.stepSeconds, this.snapshot.settings.stepSeconds),
      overtimeSeconds: asNumber(raw.overtimeSeconds, this.snapshot.settings.overtimeSeconds),
      hostColor: (asText(raw.hostColor) as RoomSettings['hostColor']) || this.snapshot.settings.hostColor,
      allowSpectators: raw.allowSpectators === undefined ? this.snapshot.settings.allowSpectators : asFlag(raw.allowSpectators),
      chatEnabled: raw.chatEnabled === undefined ? this.snapshot.settings.chatEnabled : asFlag(raw.chatEnabled),
      listed: asFlag(raw.listed),
      allowAI: asFlag(raw.allowAI),
    };
  }

  private sideOf(members: MemberView[], settings: RoomSettings): Color | null {
    const players = this.snapshot.players;
    if (players) return this.seatSide(players);
    const self = members.find(member => member.id === this.snapshot.memberId);
    if (self?.role !== 'player') return null;
    const hostColor = settings.hostColor;
    if (hostColor === 'random') return null;
    return self.host ? hostColor : opposite(hostColor);
  }

  private chat(message: Record<string, unknown>) {
    const sender = asRecord(message.sender);
    const line: ChatLine = {
      sequence: asNumber(message.sequence), channel: (asText(message.channel) as ChatLine['channel']) || 'all',
      senderId: asText(sender.id), sender: asText(sender.nickname) || this.nickname,
      text: asText(message.text), at: Date.now(),
      mine: asText(sender.id) === this.snapshot.memberId,
    };
    if (!line.text) return;
    const chat = [...this.snapshot.chat, line].slice(-80);
    this.patch({ chat, unread: line.mine ? this.snapshot.unread : this.snapshot.unread + 1 });
  }

  private starting(message: Record<string, unknown>, countdown: boolean) {
    this.setupId = asText(message.gameId);
    const players = this.players(message.players);
    const text = asText(message.initialBoard) || initialBoard;
    this.patch({
      phase: countdown ? 'countdown' : 'starting', notice: '',
      players, revision: asNumber(message.revision, this.snapshot.revision),
      settings: this.settings(message.settings),
      countdownMs: countdown ? asNumber(message.countdownMs) : 0,
      initialText: text,
      side: this.seatSide(players),
    });
    // 双方各自确认同一初始局面（PRD §7 START_OK）；不一致时服务端会取消开局。
    if (!countdown && this.snapshot.role === 'player') {
      const board = this.boardFrom(text);
      void this.run({
        type: 'START_OK', gameId: asText(message.gameId),
        hash: board.variant === 'jieqi' ? jieqiInitialHash : boardHash(board),
      }, true);
    }
  }

  private cancelled(message: Record<string, unknown>) {
    this.setupId = '';
    const reason = asText(message.reason);
    this.patch({
      phase: 'waiting', game: null, players: null, board: this.boardFrom(this.snapshot.initialText),
      lastMove: null, countdownMs: 0,
      notice: reason === 'initial_mismatch' ? '双方初始局面校验值不一致，开局已取消' : `开局已取消：${reason === 'storage' ? '服务端存储异常' : reason === 'left' ? '有人离开' : reason === 'disconnected' ? '有人掉线' : '超时或已取消'}`,
    });
  }

  private rememberGame(gameId?: string) {
    if (!this.seat || this.seat.gameId === gameId) return;
    this.seat = { ...this.seat, gameId, savedAt: Date.now() };
    void this.service.saveSeat(this.seat);
  }

  private begin(message: Record<string, unknown>) {
    this.setupId = '';
    const text = asText(message.initialBoard) || initialBoard;
    const players = this.players(message.players);
    if (asText(message.readToken)) this.readToken = asText(message.readToken);
    const game = this.gameView(message);
    this.rememberGame(game.gameId);
    this.archived = false;
    this.patch({
      phase: game.phase, game, players, archive: null, archiveFailed: false, initialText: text, board: this.boardFrom(text), lastMove: null, feedback: null, submitting: false,
      side: this.seatSide(players),
      receivedAt: Date.now(), countdownMs: 0, chat: [], revision: asNumber(message.revision, this.snapshot.revision),
      settings: this.settings(message.settings),
    });
  }

  private view(message: Record<string, unknown>, options: { notice?: string; archive?: boolean }) {
    if (!this.snapshot.game && !message.phase) return;
    const game = this.gameView({ ...this.snapshot.game, ...message });
    this.patch({
      game, phase: game.phase, receivedAt: Date.now(),
      notice: options.notice ?? this.snapshot.notice,
    });
    if (options.archive) void this.fetchArchive();
  }

  private commit(message: Record<string, unknown>) {
    const move = this.wireMove(message);
    if (!move || message.gameId !== this.snapshot.game?.gameId || move.step <= this.snapshot.board.moves.length) return; // 广播与回执会重复送达
    try {
      const board = appendMove(this.snapshot.board, move, this.snapshot.side, this.service.legacyJieqi);
      const game = this.gameView({ ...this.snapshot.game, ...message });
      this.patch({
        board, lastMove: { from: move.from, to: move.to }, feedback: feedbackFor(board), game, phase: game.phase, receivedAt: Date.now(),
      });
      if (game.phase === 'confirming') void this.confirm();
    } catch (error) {
      // 本地重放与服务端不一致：请服务端下发可对齐的前缀。
      this.patch({ notice: `本地重放异常（${(error as Error).message}），正在重新同步` });
      this.requestSync(this.service.variant === 'jieqi');
    }
  }

  private sync(message: Record<string, unknown>) {
    const fromStep = asNumber(message.fromStep);
    const players = this.players(message.players) ?? this.snapshot.players;
    const side = this.seatSide(players);
    const game = this.gameView({ ...this.snapshot.game, ...message });
    const moves = asList<Record<string, unknown>>(message.moves).map(item => this.wireMove(item)).filter((item): item is WireMove => !!item);
    let board = this.snapshot.board;
    try {
      if (fromStep === 0 && (this.service.variant === 'jieqi' || moves.length >= board.moves.length)) {
        board = opening(this.service.variant);
      }
      for (const move of moves) if (move.step > board.moves.length) board = appendMove(board, move, side, this.service.legacyJieqi);
      if (board.variant === 'jieqi' && (board.moves.length !== game.step || hashAtStep(board, game.step) !== game.hash)) {
        throw new Error('JIEQI_SYNC_FAILED');
      }
    } catch {
      if (this.service.variant === 'jieqi') {
        if (fromStep) this.requestSync(true);
        return this.patch({ game, phase: game.phase, error: 'JIEQI_SYNC_FAILED' });
      }
      board = this.snapshot.board;
    }
    this.rememberGame(game.gameId);
    this.patch({
      board, game, phase: game.phase, players, receivedAt: Date.now(), settings: this.settings(message.settings),
      ...(this.snapshot.error === 'JIEQI_SYNC_FAILED' && { error: '' }),
      feedback: game.gameId === this.snapshot.game?.gameId && game.step === this.snapshot.game.step &&
        game.hash === this.snapshot.game.hash ? this.snapshot.feedback : null,
      side,
      ...(moves.length ? { lastMove: { from: moves[moves.length - 1].from, to: moves[moves.length - 1].to } } : {}),
    });
    void this.confirm();
    if (game.outcome) void this.fetchArchive();
  }

  /** 暂停/待确认时把本地校验值回给服务端，两端一致才恢复。 */
  private async confirm() {
    const { game, board } = this.snapshot;
    if (!game || this.snapshot.role !== 'player') return;
    const step = Math.min(game.step, board.moves.length);
    const hash = hashAtStep(board, step);
    if (!hash) return;
    if (game.phase === 'confirming' && game.pending && this.snapshot.side === game.clock.turn) {
      await this.run({
        type: 'END_OK', gameId: game.gameId, step, hash,
        result: game.pending.result, reason: game.pending.reason,
      }, true);
      return;
    }
    if (game.phase !== 'paused') return;
    if (hash !== game.hash) {
      // 我自己算出来的局面和服务端不同：先声明前缀，等下一次 SYNC 覆盖。
      await this.run({ type: 'DESYNC', gameId: game.gameId, agreedStep: Math.max(0, step - 1), agreedHash: hashAtStep(board, Math.max(0, step - 1)) }, true);
      return;
    }
    await this.run({ type: 'SYNC_OK', gameId: game.gameId, step, hash }, true);
  }

  private left(message: Record<string, unknown>) {
    const reason = asText(message.reason);
    if (reason === 'spectators_disabled' || reason === 'removed' || reason === 'left' || reason === 'disconnected') {
      this.patch({ stage: 'idle', connection: 'closed', notice: reason === 'removed' ? '你已被房主移出房间' : reason === 'spectators_disabled' ? '房主已关闭观战' : '你已离开房间' });
      this.close();
      return;
    }
    this.patch({ stage: 'idle', connection: 'closed', notice: reason === 'dissolved' ? '房间已解散' : '房间已关闭' });
    this.close();
  }

  private replaced() {
    this.exit('REPLACED');
  }

  private exit(error: string) {
    this.patch({ stage: 'idle', connection: 'closed', error });
    this.close();
  }

  private close(keepSeat = false) {
    this.opening++;
    this.watching = false;
    this.stopWatchdog();
    this.clearRetry();
    const socket = this.socket;
    this.socket = undefined;
    if (socket) { socket.onclose = null; try { socket.close(); } catch { /* 已关闭 */ } }
    this.rejectAll(new RoomsError('CLOSED'));
    if (this.snapshot.stage === 'idle') {
      const recoverable = keepSeat ? this.seat ?? null : null;
      if (this.seat && !this.disposed && !keepSeat) void this.service.saveSeat(null);
      this.seat = this.joining = undefined;
      this.resumeToken = this.readToken = this.setupId = '';
      this.archived = this.paused = false;
      this.attempts = 0;
      const { me, error, notice, origin } = this.snapshot;
      this.patch({ ...blank(this.service.variant), me, error, notice, origin, recoverable });
    }
  }

  dispose() {
    this.disposed = true;
    this.close();
    this.listeners.clear();
  }

  // ---------------------------------------------------------------- 视图归一

  private gameView(value: unknown): GameView {
    const raw = asRecord(value);
    const clock = asRecord(raw.clock);
    const view: GameView = {
      gameId: asText(raw.gameId) || this.snapshot.game?.gameId || '',
      step: asNumber(raw.step, this.snapshot.game?.step ?? 0),
      hash: asText(raw.hash) || this.snapshot.game?.hash || '',
      phase: asPhase(raw.phase, this.snapshot.game?.phase ?? 'playing'),
      protectionMs: asNumber(raw.protectionMs, this.snapshot.game?.protectionMs ?? 0),
      pending: this.outcome(raw.pending),
      clock: this.clockView(clock),
      outcome: this.outcome(raw.outcome) ?? (raw.outcome === null ? null : this.snapshot.game?.outcome ?? null),
      replayRequired: raw.replayRequired === undefined ? this.snapshot.game?.replayRequired ?? false : asFlag(raw.replayRequired),
      drawOffer: raw.drawOffer === undefined ? this.snapshot.game?.drawOffer ?? null
        : raw.drawOffer === null ? null
          : { side: (asText(asRecord(raw.drawOffer).side) as Color) || 'red', leftMs: asNumber(asRecord(raw.drawOffer).leftMs) },
    };
    return view;
  }

  private clockView(raw: Record<string, unknown>): ClockView {
    const remaining = asRecord(raw.remainingMs);
    const used = asRecord(raw.usedMs);
    const fallback = this.snapshot.game?.clock;
    return {
      turn: (asText(raw.turn) as Color) || fallback?.turn || 'red',
      running: raw.running === undefined ? fallback?.running ?? false : asFlag(raw.running),
      remainingMs: {
        red: asNumber(remaining.red, fallback?.remainingMs.red ?? 0),
        black: asNumber(remaining.black, fallback?.remainingMs.black ?? 0),
      },
      usedMs: {
        red: asNumber(used.red, fallback?.usedMs.red ?? 0),
        black: asNumber(used.black, fallback?.usedMs.black ?? 0),
      },
      stepElapsedMs: asNumber(raw.stepElapsedMs, raw.stepLeftMs === undefined ? fallback?.stepElapsedMs ?? 0
        : Math.max(0, this.snapshot.settings.stepSeconds * 1000 - asNumber(raw.stepLeftMs))),
      stepLeftMs: asNumber(raw.stepLeftMs, fallback?.stepLeftMs ?? 0),
      turnLeftMs: asNumber(raw.turnLeftMs, fallback?.turnLeftMs ?? 0),
      inOvertime: raw.inOvertime === undefined ? fallback?.inOvertime ?? false : asFlag(raw.inOvertime),
    };
  }

  private outcome(value: unknown): Outcome | null {
    const raw = asRecord(value);
    const result = asText(raw.result);
    if (!result) return null;
    return { result: result as Score, reason: asText(raw.reason) };
  }

  private wireMove(value: unknown): WireMove | null {
    const raw = asRecord(value);
    const step = asNumber(raw.step);
    const from = this.point(raw.from);
    const to = this.point(raw.to);
    if (!step || !from || !to) return null;
    return {
      step, side: (asText(raw.side) as Color) || 'red', from, to,
      prevHash: asText(raw.prevHash), hash: asText(raw.hash),
      ...(this.service.variant === 'jieqi' && { reveals: readReveals(asRecord(raw.reveals)) }),
      ...(typeof raw.elapsedMs === 'number' && raw.elapsedMs >= 0 && { elapsedMs: raw.elapsedMs }),
      ...(raw.ai === true && { ai: true }),
    };
  }

  private point(value: unknown): Point | null {
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [x, y] = value;
    return Number.isInteger(x) && x >= 0 && x < 9 && Number.isInteger(y) && y >= 0 && y < 10 ? [x, y] : null;
  }

  private players(value: unknown): Record<Color, PlayerInfo> | null {
    const raw = asRecord(value);
    const red = asRecord(raw.red);
    const black = asRecord(raw.black);
    if (!asText(red.id) || !asText(black.id)) return null;
    return {
      red: { id: asText(red.id), nickname: asText(red.nickname) },
      black: { id: asText(black.id), nickname: asText(black.nickname) },
    };
  }

  private seatSide(players: RoomSnapshot['players']): Color | null {
    const { memberId, role } = this.snapshot;
    if (!players || role !== 'player') return null;
    return players.red.id === memberId ? 'red' : players.black.id === memberId ? 'black' : null;
  }

  private boardFrom(text: string) {
    return opening(this.service.variant, text);
  }

  async fetchArchive() {
    const { game, players } = this.snapshot;
    if (this.options.archive === false || this.archived || !game || !this.readToken) return;
    if (!game.outcome || !players) return;
    this.archived = true;
    if (this.snapshot.archiveFailed) this.patch({ archiveFailed: false, notice: '' });
    try {
      const archive = await this.service.archive(game.gameId, this.readToken);
      if (!archive.outcome) throw new RoomsError('BAD_JSON');
      if (!this.disposed && this.snapshot.game?.gameId === game.gameId) this.patch({ archive });
    } catch (error) {
      if (this.disposed || this.snapshot.game?.gameId !== game.gameId) return;
      this.archived = false;
      this.patch({ archiveFailed: true, notice: `棋谱存档获取失败：${(error as RoomsError).code ?? 'NETWORK'}` });
    }
  }

  // ---------------------------------------------------------------- 操作

  private snapshotGuard() {
    if (!this.snapshot.game) { this.patch({ error: 'GAME_OVER' }); return false; }
    if (this.snapshot.role !== 'player') { this.patch({ error: 'PLAYER_ONLY' }); return false; }
    return true;
  }

  move(from: GridPoint, to: GridPoint, ai = false) { return this.submitMove([from, to], ai); }

  requestJieqiAI() { return this.submitMove(null, true); }

  private async submitMove(points: [GridPoint, GridPoint] | null, ai: boolean) {
    const { game, board, side } = this.snapshot;
    if (this.snapshot.submitting || !this.snapshotGuard() || !game || !side) return;
    if (this.snapshot.connection !== 'online') return;
    if (!ai && this.snapshot.aiMode) return;
    if (ai && !this.snapshot.settings.allowAI) { this.patch({ error: 'AI_DISABLED' }); return; }
    if (game.phase !== 'playing') { this.patch({ error: game.phase === 'paused' ? 'GAME_PAUSED' : 'GAME_OVER' }); return; }
    if (board.turn !== side || game.clock.turn !== side) { this.patch({ error: 'NOT_YOUR_TURN' }); return; }
    if (game.step !== board.moves.length || game.hash !== hashAtStep(board, game.step)) { this.requestSync(); return; }
    let payload: Record<string, unknown>;
    try {
      payload = { type: 'MOVE', gameId: game.gameId, ...prepareMove(board, points, ai) };
    } catch (error) {
      this.patch({ error: error instanceof MoveError ? error.code : 'ILLEGAL_MOVE' });
      return;
    }
    this.patch({ submitting: true, error: '' });
    try { await this.run(payload); }
    finally {
      if (this.snapshot.game?.gameId === game.gameId) {
        // Jieqi computes after submission. Keep the stop button available until commit or failure.
        this.patch({ submitting: false, ...(ai && this.snapshot.aiMode === 'once' && { aiMode: null }) });
      }
    }
  }

  targets(from: GridPoint) { return targetsFor(this.snapshot.board, from); }

  setReady(ready: boolean) {
    return this.run({ type: 'READY', ready, revision: this.snapshot.revision });
  }

  start() { return this.run({ type: 'START', revision: this.snapshot.revision }); }

  cancelStart() {
    const gameId = this.setupId;
    return gameId ? this.run({ type: 'CANCEL_START', gameId }) : Promise.resolve();
  }

  updateSettings(settings: Partial<RoomSettings>) {
    return this.run({ type: 'SETTINGS', settings, revision: this.snapshot.revision });
  }

  resign() {
    const gameId = this.snapshot.game?.gameId;
    return gameId ? this.run({ type: 'RESIGN', gameId }) : Promise.resolve();
  }

  offerDraw() {
    const gameId = this.snapshot.game?.gameId;
    return gameId ? this.run({ type: 'OFFER_DRAW', gameId }) : Promise.resolve();
  }

  answerDraw(accept: boolean) {
    const gameId = this.snapshot.game?.gameId;
    return gameId ? this.run({ type: 'ANSWER_DRAW', gameId, accept }) : Promise.resolve();
  }

  rematch(accept: boolean) {
    const gameId = this.snapshot.game?.gameId;
    return gameId ? this.run({ type: 'REMATCH', gameId, accept }) : Promise.resolve();
  }

  syncNow() { this.requestSync(this.service.variant === 'jieqi'); }

  requestSeat() { return this.run({ type: 'REQUEST_SEAT' }); }

  async approve(applicationId: string, accept: boolean) {
    const item = this.snapshot.applications.find(entry => entry.applicationId === applicationId);
    if (!item) return;
    const socket = this.socket;
    try {
      await this.command({ type: accept ? 'APPROVE' : 'REJECT', applicationId });
      if (this.socket !== socket) return;
      // Older rooms don't send APPLICATION_CLOSED on approval.
      this.patch({ applications: this.snapshot.applications.filter(entry => entry.applicationId !== applicationId),
        error: '', ...(this.watching && { notice: `已${accept ? '同意' : '拒绝'}${item.nickname}的${item.role === 'player' ? '执子' : '观战'}申请` }) });
    } catch (error) {
      if (this.socket !== socket) return;
      const code = error instanceof RoomsError ? error.code : 'NETWORK';
      this.patch({ error: code, ...(code === 'NO_APPLICATION' && {
        applications: this.snapshot.applications.filter(entry => entry.applicationId !== applicationId),
      }) });
    }
  }

  mute(memberId: string, muted: boolean) { return this.run({ type: 'MUTE', memberId, muted }); }

  remove(memberId: string) { return this.run({ type: 'REMOVE', memberId }); }

  block(memberId: string, blocked: boolean) { return this.run({ type: 'BLOCK', memberId, blocked }); }

  send(text: string) { return this.run({ type: 'CHAT', text }); }

  report(sequences: number[]) { return this.run({ type: 'REPORT', sequences }); }

  async leave() {
    const { host, roomId, stage } = this.snapshot;
    this.dismissError();
    await this.run({ type: 'LEAVE' });
    // The server detaches a host instead of closing the room, so return to the lobby with the seat recoverable.
    if (host && stage === 'room' && this.snapshot.stage === 'room' && this.snapshot.roomId === roomId && !this.snapshot.error) {
      if (this.seat) this.seat = { ...this.seat, pendingApplications: this.snapshot.applications.length };
      this.patch({ stage: 'idle', connection: 'closed', notice: '已退出房间，房间仍然保留' });
      this.close(true);
    }
  }

  dissolve() { return this.run({ type: 'DISSOLVE' }); }

  private requestSync(full = false) {
    const { game, board } = this.snapshot;
    if (!game) return;
    this.post({
      type: 'SYNC', gameId: game.gameId, requestId: requestId(),
      step: full ? 0 : board.moves.length, hash: hashAtStep(board, full ? 0 : board.moves.length),
    });
  }

  /** 供界面判断：现在轮到我落子吗。 */
  get myTurn() {
    const { game, side, role, board, connection, submitting } = this.snapshot;
    return !this.disposed && !submitting && connection === 'online' && !!game && role === 'player' &&
      game.phase === 'playing' && side !== null && game.clock.turn === side && board.turn === side &&
      game.step === board.moves.length && game.hash === hashAtStep(board, game.step);
  }

  get title() {
    const { code, phase } = this.snapshot;
    return code ? `房间 ${code}` : phase === 'idle' ? '联网对弈' : '';
  }
}

function asPhase(value: unknown, fallback: Phase): Phase {
  const text = asText(value);
  return (['waiting', 'starting', 'countdown', 'playing', 'paused', 'confirming', 'finished', 'storage', 'closed']
    .includes(text) ? text as Phase : fallback);
}

/** useSyncExternalStore 的服务端/首帧快照，必须是同一个对象。 */
export const emptyRoomSnapshot: RoomSnapshot = blank();

export interface ClockLeft {
  elapsed: number;
  /** 距离设定的每手时限还有多久，实际可用时间以 turn 为准。 */
  step: number;
  /** 本手到底还剩多少（含加时），到 0 判负。 */
  turn: number;
  red: number;
  black: number;
  running: boolean;
}

/** 把服务端某一时刻的时钟换算成「现在」的读数。 */
export function clockLeft(game: GameView | null, receivedAt: number, now: number): ClockLeft {
  if (!game) return { elapsed: 0, step: 0, turn: 0, red: 0, black: 0, running: false };
  const { clock } = game;
  // If the timeout notification is delayed, the bank still stops at the server deadline.
  const drift = clock.running && receivedAt ? Math.min(clock.turnLeftMs, Math.max(0, now - receivedAt)) : 0;
  const cut = (value: number) => Math.max(0, value - drift);
  return {
    elapsed: clock.stepElapsedMs + drift,
    step: cut(clock.stepLeftMs),
    turn: cut(clock.turnLeftMs),
    red: clock.turn === 'red' ? cut(clock.remainingMs.red) : clock.remainingMs.red,
    black: clock.turn === 'black' ? cut(clock.remainingMs.black) : clock.remainingMs.black,
    running: clock.running,
  };
}

export const formatElapsed = (ms: number) => {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
};

export const formatClock = (ms: number) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};
