import type { Operation, Parameter, Schema } from './model';

export type Draft = Record<string, string>;
export type Prepared = { path: string; headers: Record<string, string>; body?: string };
const uuid = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;
const secret = /password|token|ticket|invite|authorization|cookie|secret|scope|requestDigest|api[_-]?key/i;
export const sensitive = (key: string) => secret.test(key);
export const manual = (p: Parameter) => p.in !== 'header' || ['Idempotency-Key', 'If-None-Match', 'Authorization'].includes(p.name);
export const formFields = (op: Operation) => {
  const fields = Object.entries(op.schema?.properties ?? {});
  return fields.some(([name]) => sensitive(name)) ? fields : [];
};
export const write = (op: Operation) => op.method !== 'GET' && op.method !== 'WS';

export function initialDraft(op: Operation, newKey: () => string) {
  const values: Draft = {};
  for (const p of op.params.filter(manual)) {
    values[p.name] = p.name === 'Idempotency-Key' ? newKey() : String(p.schema.default ?? '');
  }
  if (op.schema && !formFields(op).length) values.body = JSON.stringify(op.example, null, 2);
  return values;
}

// Retain the retry key and non-sensitive input while the reader consults another tab.
// Raw JSON can hold arbitrary metadata. Discard it if it is malformed or contains private fields.
export function publicDraft(op: Operation, values: Draft): Draft {
  const keep = Object.fromEntries(Object.entries(values).filter(([key]) => !sensitive(key) && key !== 'avatar'));
  if (keep.body !== undefined) {
    try {
      JSON.parse(keep.body, (key, value) => {
        if (value != null && (sensitive(key) || key === 'avatar')) throw Error('private');
        return value;
      });
    } catch { keep.body = JSON.stringify(op.example, null, 2); }
  }
  return keep;
}

// Validate only the JSON Schema features used for inputs in these contracts. The API remains authoritative.
export function validate(s: Schema, value: unknown, name: string) {
  const fail = (what: string) => { throw Error(`${name} ${what}`); };
  if (s.const !== undefined && value !== s.const) fail(`必须为 ${s.const}`);
  if (s.enum && !s.enum.some(v => v === value)) fail(`可选值为 ${s.enum.join('、')}`);
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (types.length && !types.includes(type) && !(types.includes('integer') && Number.isSafeInteger(value))) fail(`应为 ${types.join(' 或 ')}`);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('必须为有限数值');
    if (s.minimum !== undefined && value < s.minimum) fail(`不能小于 ${s.minimum}`);
    if (s.exclusiveMinimum !== undefined && value <= s.exclusiveMinimum) fail(`必须大于 ${s.exclusiveMinimum}`);
    if (s.maximum !== undefined && value > s.maximum) fail(`不能超过 ${s.maximum}`);
  }
  if (typeof value === 'string') {
    if (s.minLength && value.length < s.minLength) fail(`至少需要 ${s.minLength} 个字符`);
    if (s.maxLength && value.length > s.maxLength) fail(`最多允许 ${s.maxLength} 个字符`);
    if (s.format === 'uuid' && !uuid.test(value)) fail('需要有效的 UUID');
    if (s.pattern && !new RegExp(s.pattern).test(value)) fail('格式不符合要求');
  }
  if (Array.isArray(value)) {
    if (s.minItems && value.length < s.minItems) fail(`至少需要 ${s.minItems} 项`);
    if (s.maxItems && value.length > s.maxItems) fail(`最多允许 ${s.maxItems} 项`);
    if (s.items) value.forEach((item, i) => validate(s.items!, item, `${name}[${i}]`));
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (s.minProperties && Object.keys(record).length < s.minProperties) fail(`至少需要 ${s.minProperties} 个字段`);
    for (const key of s.required ?? []) if (!Object.hasOwn(record, key)) fail(`缺少必填字段 ${key}`);
    for (const [key, item] of Object.entries(record)) {
      if (s.properties && Object.hasOwn(s.properties, key)) validate(s.properties[key], item, `${name}.${key}`);
      else if (s.additionalProperties === false) fail(`不支持字段 ${key}`);
    }
    if (s.if?.properties && s.then && Object.entries(s.if.properties).every(([key, cond]) => record[key] === cond.const)) {
      validate(s.then, value, name);
    }
    if (s.anyOf && !s.anyOf.some(group => group.required?.every(k => Object.hasOwn(record, k)))) fail('请填写房间号或完整的邀请信息');
    for (const [key, keys] of Object.entries(s.dependentRequired ?? {})) {
      if (Object.hasOwn(record, key) && keys.some(k => !Object.hasOwn(record, k))) fail(`${key} 需要同时提供 ${keys.join('、')}`);
    }
  }
}

function requestBody(op: Operation, values: Draft) {
  if (!op.schema) return;
  const fields = formFields(op);
  let data: Record<string, unknown>;
  if (fields.length) {
    data = {};
    for (const [key] of fields) {
      const raw = values[key] ?? '';
      const value = sensitive(key) ? raw : raw.trim();
      if (value) data[key] = value;
      else if (op.schema.required?.includes(key)) throw Error(`请填写 ${key}`);
    }
  } else {
    try { data = JSON.parse(values.body); }
    catch { throw Error('请求体不是有效的 JSON，请检查双引号、逗号和括号。'); }
  }
  validate(op.schema, data, '请求体');
  if (op.id === 'createRoom' && data.settings) {
    const { overtimeSeconds = 10, stepSeconds = 60 } = data.settings as Record<string, number>;
    if (overtimeSeconds > stepSeconds) throw Error('加时不能超过每步时限');
  }
  if (op.id === 'submitTask' && data.idempotencyKey && values['Idempotency-Key'] && data.idempotencyKey !== values['Idempotency-Key']) {
    throw Error('请求体和请求头中的幂等键必须一致');
  }
  if (data.newPassword && (data.newPassword === data.currentPassword || !String(data.newPassword).trim())) throw Error('请填写不同于原密码的非空新密码');
  const body = JSON.stringify(data);
  if (encodeURIComponent(body).replace(/%[0-9A-F]{2}/g, 'x').length > 32768) throw Error('JSON 请求体不能超过 32 KiB');
  return body;
}

export function prepare(op: Operation, values: Draft): Prepared {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const query = new URLSearchParams();
  let path = op.path;
  for (const p of op.params.filter(manual)) {
    const value = values[p.name]?.trim();
    if (!value) {
      if (p.required) throw Error(`请填写 ${p.name === 'Authorization' ? 'readToken' : p.name}`);
      continue;
    }
    const int = p.schema.type === 'integer';
    if (int && !/^\d+$/.test(value)) throw Error(`${p.name} 必须为整数`);
    validate(p.schema, int ? Number(value) : value, p.name);
    if (p.in === 'query') query.set(p.name, value);
    if (p.in === 'path') {
      if (!/^[a-zA-Z0-9-]+$/.test(value)) throw Error(`无效的路径参数 ${p.name}`);
      path = path.replace(`{${p.name}}`, encodeURIComponent(value));
    }
    if (p.in === 'header') {
      if (!/^[\x20-\x7e]{1,512}$/.test(value)) throw Error(`${p.name} 只接受可见 ASCII 字符`);
      if (p.name === 'Authorization') {
        if (op.id !== 'readRoomGame' || !/^[\w-]{43}$/.test(value)) throw Error('棋谱读取凭据格式不正确');
        headers.Authorization = `Bearer ${value}`;
      } else headers[p.name] = value;
    }
  }
  if (op.id === 'listGameSteps' && Number(values.after || 0) > Number(values.through)) throw Error('after 不能大于 through');
  if (!/^\/api\/v1\/[\w/-]+$/.test(path) || path.includes('//')) throw Error('接口路径无效');
  const body = requestBody(op, values);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const suffix = query.toString();
  return { path: path + (suffix ? `?${suffix}` : ''), headers, body };
}

// Apply to both the rendered response and the only value offered to the clipboard.
export function displayJson(data: unknown) {
  const text = JSON.stringify(data, (key, value) => {
    if (key === 'mustChangePassword' && typeof value === 'boolean') return value;
    if (value != null && (sensitive(key) || key === 'avatar' || key === 'idempotencyKey')) return '[已隐藏]';
    if (typeof value === 'string') return value.replace(/Bearer\s+[\w.-]+/gi, 'Bearer [已隐藏]');
    return value;
  }, 2);
  return text.length <= 64000 ? text : `${text.slice(0, 64000)}\n… 响应过长，已截断显示`;
}

// Keep only a display string after submission, never the raw credentials or request object.
export function describeRequest(method: string, url: string, headers: Record<string, string>, body?: string) {
  const lines = [`${method} ${url}`];
  for (const [name, value] of Object.entries(headers)) {
    const visible = ['Accept', 'Content-Type', 'Origin', 'X-XQ-Client', 'If-None-Match'].includes(name);
    lines.push(`${name}: ${visible ? value : '[已隐藏]'}`);
  }
  if (body) lines.push('', displayJson(JSON.parse(body)));
  return lines.join('\n');
}
