/**
 * 联网对弈协议（客户端侧）。
 *
 * 与服务端 services/rooms/src/protocol.ts 保持同一份版本号与初始局面。
 * 这里只放「两端必须一致」的数据定义：版本、局面编码、消息字段、错误码文案。
 * 任何走子规则都不在这里，见 board.ts。
 */

import type { Reveals, Role as JieqiRole } from '../../../modules/jieqi-engine/rules';

export type RoomVariant = 'xiangqi' | 'jieqi';
export const protocolVersion = 1;
export const rulesVersion = 1;

/** Only carry room fields through login; never take a server address or redirect from an invite. */
export function roomDestination(params: { roomId?: string; code?: string; invite?: string }, lan = false, variant: RoomVariant = 'xiangqi') {
  const query = new URLSearchParams();
  if (typeof params.code === 'string' && /^\d{6}$/.test(params.code)) query.set('code', params.code);
  if (typeof params.roomId === 'string' && /^[a-f0-9-]{36}$/i.test(params.roomId)
    && typeof params.invite === 'string' && /^[\w-]{43}$/.test(params.invite)) {
    query.set('roomId', params.roomId);
    query.set('invite', params.invite);
  }
  const suffix = query.toString();
  return (variant === 'jieqi' ? '/jieqi/online' : lan ? '/rooms/lan' : suffix ? '/rooms/online' : '/rooms') + (suffix ? `?${suffix}` : '');
}
/** 与服务端 initialBoard 完全一致；行 0 为黑方底线。 */
export const initialBoard =
  '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321';

export type Color = 'red' | 'black';
export type Role = 'player' | 'spectator';
/** 交叉点，[列 0..8, 行 0..9]，行 0 在上（黑方底线）。 */
export type Point = [number, number];
export type Score = '1-0' | '0-1' | '1/2-1/2' | '*';

/**
 * 房间/对局阶段。前半段来自 Room，后半段来自 Game，两端同名。
 * storage 表示服务端落盘失败、正在等待恢复。
 */
export type Phase =
  | 'waiting' | 'starting' | 'countdown'
  | 'playing' | 'paused' | 'confirming'
  | 'finished' | 'storage' | 'closed';

export type HostColor = Color | 'random';

export interface RoomSettings {
  totalMinutes: number;
  stepSeconds: number;
  overtimeSeconds: number;
  hostColor: HostColor;
  allowSpectators: boolean;
  chatEnabled: boolean;
  listed: boolean;
  allowAI: boolean;
}

export const defaultSettings: RoomSettings = {
  totalMinutes: 10, stepSeconds: 60, overtimeSeconds: 10,
  hostColor: 'random', allowSpectators: true, chatEnabled: true, listed: true, allowAI: false,
};

export const overtimeOptions = [0, 5, 10, 15, 30] as const;

export interface Outcome {
  result: Score;
  reason: string;
}

/** 服务端 readClock 的原样投影；客户端按 receivedAt 自行推算倒计时。 */
export interface ClockView {
  turn: Color;
  running: boolean;
  remainingMs: Record<Color, number>;
  usedMs: Record<Color, number>;
  stepElapsedMs: number;
  stepLeftMs: number;
  turnLeftMs: number;
  inOvertime: boolean;
}

export interface GameView {
  gameId: string;
  /** 已经落库的手数。 */
  step: number;
  hash: string;
  phase: Phase;
  protectionMs: number;
  pending: Outcome | null;
  clock: ClockView;
  outcome: Outcome | null;
  replayRequired: boolean;
  drawOffer?: { side: Color; leftMs: number } | null;
}

export interface MemberView {
  id: string;
  nickname: string;
  host: boolean;
  role: Role;
  connected: boolean;
  ready: boolean;
  muted: boolean;
  rematch: boolean;
}

export interface PlayerInfo {
  id: string;
  nickname: string;
}

export interface LookupView {
  variant?: RoomVariant;
  mode: 'online';
  roomId: string;
  code: string;
  host: string;
  phase: Phase;
  settings: RoomSettings;
  revision: number;
  rulesVersion: number;
  playerSlots: number;
  spectatorSlots: number;
}

export interface RoomPage {
  items: LookupView[];
  total: number;
  offset: number;
  limit: number;
}

export interface Activation extends LookupView {
  memberId: string;
  resumeToken: string;
  invitation: { mode: 'online'; variant?: RoomVariant; roomId: string; code: string; inviteToken: string; expiresAt: number };
  inviteUrl?: string;
}

export interface GuestSession {
  token: string;
  guestId: string;
  nickname: string;
  expiresAt: number;
}

export interface ArchivedGame {
  variant?: 'xiangqi';
  gameId: string;
  mode: 'online';
  players: Record<Color, PlayerInfo>;
  initialBoard: string;
  initialHash: string;
  settings: RoomSettings;
  outcome: Outcome | null;
  usedMs: Record<Color, number>;
  moveTimesMs?: (number | null)[];
  aiSteps?: number[];
  step: number;
  hash: string;
  expiresAt: number | null;
  record: {
    format: 'xiangqi-record'; version: 1; initialTurn: Color; turn: Color; cursor: number;
    moves: [Color, number, number, number, number][];
    annotations: Record<string, unknown>;
    result: Score;
  };
}

export interface JieqiArchive extends Omit<ArchivedGame, 'variant' | 'record'> {
  variant: 'jieqi';
  record: {
    format: 'jieqi-record'; version: 1 | 2; initialTurn: 'red'; turn: Color; cursor: number; result: Score;
    reviewDeal?: readonly JieqiRole[];
    moves: { side: Color; from: Point; to: Point; reveals: Reveals }[];
  };
}
export type RoomArchive = ArchivedGame | JieqiArchive;

/** 服务端 COMMIT/SYNC 里的着法，字段顺序与 Store 一致。 */
export interface WireMove {
  reveals?: Reveals;
  step: number;
  side: Color;
  from: Point;
  to: Point;
  prevHash: string;
  hash: string;
  requestId?: string;
  elapsedMs?: number;
  ai?: boolean;
}

export interface ChatLine {
  sequence: number;
  channel: 'all' | 'player' | 'spectator';
  senderId: string;
  sender: string;
  text: string;
  at: number;
  mine?: boolean;
}

export const opposite = (side: Color): Color => (side === 'red' ? 'black' : 'red');
export const winScore = (side: Color): Score => (side === 'red' ? '1-0' : '0-1');

export const resultText = (outcome: Outcome | null | undefined, side?: Color) => {
  if (!outcome) return '';
  if (outcome.result === '*') return '对局中断';
  if (outcome.result === '1/2-1/2') return '和棋';
  if (!side) return outcome.result === '1-0' ? '红方胜' : '黑方胜';
  return (outcome.result === '1-0') === (side === 'red') ? '胜' : '负';
};

export const reasonText = (reason: string) => ({
  checkmate: '绝杀', stalemate: '困毙', no_legal_variation: '无着可走',
  insufficient_material: '子力不足', repetition: '循环重复', quiet_60: '六十回合无吃子',
  bare_kings: '仅剩将帅', perpetual: '长将判负',
  draw_agreed: '双方议和', resignation: '认输',
  step_timeout: '本手超时', overtime_timeout: '加时超时', total_timeout: '总用时耗尽',
  server_restart: '服务重启', disconnect: '断线超时', sync_timeout: '同步超时',
  unconfirmed: '结果未确认', disagreement: '两端局面不一致', both_absent: '双方均离线',
  idle: '房间闲置关闭', start_timeout: '开局超时',
}[reason] ?? reason);

export const settingsSummary = (settings: RoomSettings) =>
  `${settings.totalMinutes} 分钟 / 每手 ${settings.stepSeconds} 秒`
  + (settings.overtimeSeconds ? ` / 加时 ${settings.overtimeSeconds} 秒` : '')
  + (settings.allowAI ? ' · AI 测试' : '');

/** 服务端与客户端共用的错误码文案；未收录的原样显示，便于排查。 */
export const errorText = (code: string | undefined) => !code ? '' : ({
  NETWORK: '无法连接房间服务，请检查网络后重试',
  AUTH_REQUIRED: '请先登录游戏账号',
  UNAVAILABLE: '联网对弈暂不可用，请稍后重试',
  DEV_PROXY_UNAVAILABLE: '本地后台未连接',
  HTTP_ERROR: '当前后台未提供联网对弈服务',
  TIMEOUT: '服务没有响应，请稍后重试',
  DISCONNECTED: '连接已断开',
  CLOSED: '连接已关闭',
  NO_SERVICE: '还没有连接房间服务',
  JIEQI_UNAVAILABLE: '当前房间服务尚未支持揭棋，请更新后台后重试',
  JIEQI_SYNC_FAILED: '揭棋局面未同步，请在菜单中重新同步局面',
  ILLEGAL_MOVE: '这一步不符合走棋规则',
  FORBIDDEN_REPETITION: '该着法会构成循环违规，须变着',
  NOT_YOUR_TURN: '还没到你的回合',
  BAD_STEP: '手数对不上，正在重新同步',
  HASH_MISMATCH: '两端局面不一致，已暂停',
  GAME_OVER: '对局已经结束',
  GAME_PAUSED: '对局暂停中',
  AI_DISABLED: '本房间未启用 AI 测试',
  AI_FAILED: 'AI 未能完成走棋，请手动走棋或重试',
  STORAGE_UNAVAILABLE: '服务端写入失败，请稍候',
  UNAUTHORIZED: '登录状态已过期，请重新进入',
  BAD_JSON: '请求格式有误',
  BAD_REQUEST: '请求参数有误',
  BAD_ID: '标识格式有误',
  BAD_HASH: '校验值格式有误',
  BAD_POINT: '坐标超出棋盘',
  BAD_TEXT: '内容为空或过长',
  BAD_SETTINGS: '房间设置不合法',
  BAD_OVERTIME: '加时须不大于每手时限',
  BAD_COLOR: '执子颜色不合法',
  BAD_MODE: '房间模式不匹配',
  BAD_CODE: '房间号格式不对（6 位数字）',
  BAD_INVITE: '邀请链接无效',
  BAD_ROLE: '身份不合法',
  BAD_RESUME: '恢复凭证失效，请重新加入',
  BAD_RESULT: '结果与原因不匹配',
  BAD_PREFIX: '同意的手数前缀有误',
  BAD_TARGET: '操作对象不存在',
  RATE_LIMIT: '操作太频繁，请稍后再试',
  BODY_TOO_LARGE: '请求体过大',
  NOT_FOUND: '接口不存在',
  ROOM_NOT_FOUND: '房间不存在或已关闭',
  ROOM_CLOSED: '房间已关闭',
  ROOM_FINISHED: '房间对局已结束',
  INVITE_EXPIRED: '邀请已过期',
  NO_FREE_CODE: '暂时没有可用房间号，请稍后重试',
  JOIN_REQUIRED: '请先加入房间',
  VERSION_MISMATCH: '客户端协议版本不一致',
  RULES_MISMATCH: '双方棋规版本不一致',
  ALREADY_IN_ROOM: '请先退出当前房间再加入其他房间',
  ALREADY_JOINED: '该席位已被占用',
  ALREADY_PENDING: '申请已提交，等待房主确认',
  ALREADY_SEATED: '你已经是棋手',
  ALREADY_CONFIRMED: '已经确认过开局',
  RESUME_REQUIRED: '请用恢复凭证重新进入',
  REPLACED: '当前房间已在另一处打开',
  SEAT_TAKEN: '棋手席位已满',
  SPECTATORS_DISABLED: '房主已关闭观战',
  SPECTATORS_FULL: '观战席位已满',
  TOO_MANY_APPLICATIONS: '申请人数过多',
  NO_APPLICATION: '该申请已失效',
  SETTINGS_LOCKED: '开局后不能改设置',
  STALE_SETTINGS: '设置已更新，请重试',
  CANNOT_READY: '现在不能准备',
  NOT_READY: '双方都准备后才能开始',
  HOST_ONLY: '只有房主可以操作',
  PLAYER_ONLY: '只有棋手可以操作',
  SPECTATORS_ONLY: '只能对观战者操作',
  CHAT_DISABLED: '本房间已关闭聊天',
  CHAT_PAUSED: '暂停中不能发言',
  MESSAGE_NOT_AVAILABLE: '消息已不可举报',
  RESIGN_FIRST: '对局中请先认输',
  DISSOLVE_REQUIRED: '房主请使用解散房间',
  VERIFYING: '正在确认上一手，请稍候',
  END_OK_REQUIRED: '当前需要确认结果',
  NOT_VERIFIER: '没有确认权限',
  NOT_PAUSED: '对局没有暂停',
  NOT_JOINED: '尚未加入房间',
  REQUEST_CONFLICT: '同一请求的内容不一致',
  DRAW_PENDING: '已有待回应的和棋请求',
  DRAW_LIMIT: '提和次数已用完',
  NO_DRAW_OFFER: '没有待回应的和棋请求',
  UNKNOWN_COMMAND: '未知指令',
  WRONG_GAME: '对局编号不匹配',
  START_TIMEOUT: '开局等待超时',
  RECORD_NOT_FOUND: '棋谱不存在或已过期',
  JOIN_FAILED: '加入房间失败',
} as Record<string, string>)[code] ?? code;
