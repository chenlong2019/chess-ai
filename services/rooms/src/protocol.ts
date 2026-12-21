import { createHash, randomBytes, randomInt } from 'node:crypto';

export const protocolVersion = 1;
export const rulesVersion = 1;
// Ordinary Xiangqi uses the app's recordFormat.ts encoding. Jieqi has its own public opening.
export const initialBoard = '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321';
export const secret = () => randomBytes(32).toString('base64url');
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const nowMs = () => Number(process.hrtime.bigint() / 1_000_000n);
export const day = 86_400_000;
export const idleMs = 15 * 60_000;
export const maxSpectators = 6;
export type Fields = Record<string, unknown>;
export type Variant = 'xiangqi' | 'jieqi';
export type Color = 'red' | 'black';
export type Role = 'player' | 'spectator';
export type Point = [number, number];
export const opposite = (side: Color): Color => side === 'red' ? 'black' : 'red';
export const win = (side: Color) => side === 'red' ? '1-0' : '0-1';

export class RequestError extends Error {
  status: number;
  constructor(code: string, status = 400) {
    super(code);
    this.status = status;
  }
}

export function check(value: unknown, code = 'BAD_REQUEST', status = 400): asserts value {
  if (!value) throw new RequestError(code, status);
}

export function object(value: unknown): Fields {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as Fields;
}

export function parse(text: string) {
  try { return object(JSON.parse(text)); }
  catch { throw new RequestError('BAD_JSON'); }
}

export function id(value: unknown) {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value), 'BAD_ID');
  return value;
}

export function hash(value: unknown) {
  check(typeof value === 'string' && /^[a-f0-9]{8,64}$/.test(value), 'BAD_HASH');
  return value;
}

export function flag(value: unknown) {
  check(typeof value === 'boolean');
  return value;
}

export function numberIn(value: unknown, min: number, max: number) {
  check(typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max);
  return value;
}

export function point(value: unknown): Point {
  check(Array.isArray(value) && value.length === 2, 'BAD_POINT');
  return [numberIn(value[0], 0, 8), numberIn(value[1], 0, 9)];
}

const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' });
export function text(value: unknown, max: number) {
  check(typeof value === 'string' && value.length <= max * 16, 'BAD_TEXT');
  const result = value.trim().normalize('NFC');
  check(result && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(result) && /[^\p{Cf}\s]/u.test(result)
    && Array.from(segments.segment(result)).length <= max, 'BAD_TEXT');
  return result;
}

export function nickname(value: unknown) {
  // 同一局域网里几个人同时进来很常见，四位随机后缀比两位更难撞名。
  return value === undefined ? `棋友${String(randomInt(10000)).padStart(4, '0')}` : text(value, 12);
}

export interface Settings {
  totalMinutes: number;
  stepSeconds: number;
  overtimeSeconds: number;
  hostColor: Color | 'random';
  allowSpectators: boolean;
  chatEnabled: boolean;
  listed: boolean;
  allowAI: boolean;
}
const defaults: Settings = {
  totalMinutes: 10, stepSeconds: 60, overtimeSeconds: 10,
  hostColor: 'random', allowSpectators: true, chatEnabled: true,
  // Older clients did not offer a choice to publish their room.
  listed: false, allowAI: false,
};
export function settings(input: unknown = {}, base = defaults): Settings {
  const patch = object(input);
  check(Object.keys(patch).every(key => Object.hasOwn(defaults, key)), 'BAD_SETTINGS');
  const result = { ...base, ...patch };
  numberIn(result.totalMinutes, 1, 120);
  numberIn(result.stepSeconds, 5, 300);
  check([0, 5, 10, 15, 30].includes(result.overtimeSeconds) && result.overtimeSeconds <= result.stepSeconds,
    'BAD_OVERTIME');
  check(['red', 'black', 'random'].includes(result.hostColor), 'BAD_COLOR');
  flag(result.allowSpectators);
  flag(result.chatEnabled);
  flag(result.listed);
  flag(result.allowAI);
  return result;
}

// Object key order is irrelevant when retrying a request after connection loss.
export function fingerprint(input: Fields) {
  return digest(JSON.stringify(input, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v));
}

export class Limit {
  private hits: number[] = [];
  take(at: number, count: number, period: number) {
    this.hits = this.hits.filter(time => time > at - period);
    check(this.hits.length < count, 'RATE_LIMIT', 429);
    this.hits.push(at);
  }
}
