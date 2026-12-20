// Only the reviewed OpenAPI snapshot is loaded. Route parameters select an ID, never a server or schema.
export type Schema = {
  $ref?: string; name?: string; description?: string; type?: string | string[]; format?: string;
  enum?: (string | number | null)[]; const?: string | number | boolean; example?: unknown; default?: unknown;
  properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean | Schema;
  items?: Schema; prefixItems?: Schema[]; allOf?: Schema[]; anyOf?: Schema[]; oneOf?: Schema[];
  if?: Schema; then?: Schema; dependentRequired?: Record<string, string[]>;
  minimum?: number; exclusiveMinimum?: number; maximum?: number; minLength?: number; maxLength?: number;
  minItems?: number; maxItems?: number; minProperties?: number; pattern?: string;
};
export type Parameter = {
  name: string; in: 'header' | 'path' | 'query'; schema: Schema; required?: boolean; description?: string; example?: string | number;
};
type Example = { summary: string; value: unknown };
type Media = { content?: { 'application/json': { schema: Schema; example?: unknown; examples?: Record<string, Example> } } };
type Reply = Media & { description: string; headers?: Record<string, unknown>; 'x-errors'?: Record<string, string> };
type Definition = {
  operationId: string; summary: string; description?: string; tags: string[]; parameters: Parameter[];
  'x-access': keyof typeof accessNames; 'x-transport'?: string; 'x-article': string;
  requestBody?: Media; responses: Record<string, Reply>;
};
export type Spec = {
  info: { version: string }; tags: { name: string }[]; paths: Record<string, Record<string, Definition>>;
  components: { schemas: Record<string, Schema> };
};
export const accessNames = {
  public: '无需登录', game: '游戏账号', domain: '调度领域权限', operator: '全局资源权限',
  admin: '管理会话', ticket: '游戏账号 · 一次性票据', reader: '游戏账号 · 棋谱凭据',
};
export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'WS';
export type Operation = ReturnType<typeof operations>[number];

function merge(left: Schema, right: Schema): Schema {
  const result = { ...left, ...right };
  if (left.required && right.required) result.required = [...new Set([...left.required, ...right.required])];
  if (left.properties && right.properties) {
    result.properties = { ...left.properties };
    for (const [key, value] of Object.entries(right.properties)) {
      result.properties[key] = left.properties[key] ? merge(left.properties[key], value) : value;
    }
  }
  return result;
}

export function operations(spec: Spec) {
  const models = new Map<string, Schema>();
  // References in the four local contracts form an acyclic graph. Keep model names for navigation.
  function expand(input: Schema): Schema {
    const { $ref, allOf, ...s } = input;
    if ($ref) {
      const name = $ref.split('/').at(-1)!;
      if (!models.has(name)) {
        models.set(name, { name });
        models.set(name, { ...expand(spec.components.schemas[name]), name });
      }
      return merge(models.get(name)!, expand(s));
    }
    if (s.properties) s.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, expand(v)]));
    if (s.items) s.items = expand(s.items);
    if (s.prefixItems) s.prefixItems = s.prefixItems.map(expand);
    if (typeof s.additionalProperties === 'object') s.additionalProperties = expand(s.additionalProperties);
    if (s.oneOf) s.oneOf = s.oneOf.map(expand);
    if (s.anyOf) s.anyOf = s.anyOf.map(expand);
    if (s.then) s.then = expand(s.then);
    return allOf ? allOf.map(expand).reduce(merge, s) : s;
  }
  function names(schema: Schema): string[] {
    const fields = Object.entries(schema.properties ?? {}).flatMap(([name, field]) => [name, ...names(field)]);
    const children = [schema.items, schema.then, ...schema.oneOf ?? [], ...schema.anyOf ?? []];
    return [...fields, ...children.flatMap(child => child ? names(child) : [])];
  }
  return Object.entries(spec.paths).flatMap(([route, methods]) => Object.entries(methods).map(([verb, def]) => {
    const method = (def['x-transport'] === 'websocket' ? 'WS' : verb.toUpperCase()) as Method;
    const body = def.requestBody?.content?.['application/json'];
    const schema = body && expand(body.schema);
    const params = def.parameters.map(p => ({ ...p, schema: expand(p.schema) }));
    if (def['x-access'] === 'reader') params.push({ name: 'Authorization', in: 'header', required: true,
      schema: { type: 'string' }, description: 'Bearer + 当前账号的单局 readToken' });
    if (method === 'WS') params.push({ name: 'Sec-WebSocket-Protocol', in: 'header', required: true,
      schema: { type: 'string' }, description: 'xq-rooms-v1 与一次性票据，由客户端申请和提交' });
    const replies = Object.entries(def.responses);
    const success = replies.filter(([status]) => /^(101|2\d\d|304)$/.test(status)).map(([status, reply]) => {
      const media = reply.content?.['application/json'];
      const examples: Example[] = media?.examples ? Object.values(media.examples) :
        media?.example !== undefined ? [{ summary: '响应示例', value: media.example }] : [];
      return { status, description: reply.description, schema: media && expand(media.schema), examples,
        headers: Object.keys(reply.headers ?? {}) };
    });
    const errors = replies.filter(([status]) => /^[45]/.test(status)).flatMap(([status, reply]) =>
      Object.entries(reply['x-errors'] ?? { '': reply.description }).map(([code, message]) => ({ status, code, message })));
    const path = `/api/v1${route}`;
    const example = body?.example;
    return { id: def.operationId, method, path, group: def.tags[0], summary: def.summary, description: def.description?.trim(),
      access: def['x-access'], article: def['x-article'], admin: route.startsWith('/admin/'), params, schema, example, success, errors,
      search: [method, path, def.summary, def.operationId, def.tags[0], ...params.map(p => p.name), ...(schema ? names(schema) : []),
        ...success.flatMap(r => [r.status, ...(r.schema ? names(r.schema) : [])]), ...errors.flatMap(e => [e.code, e.status])].join(' ').toLowerCase() };
  }));
}

export function typeOf(s: Schema): string {
  if (s.items) return `${s.items.name ?? typeOf(s.items)}[]`;
  if (s.prefixItems) return `[${s.prefixItems.map(typeOf).join(', ')}]`;
  if (typeof s.additionalProperties === 'object') return `Record<string, ${typeOf(s.additionalProperties)}>`;
  if (s.type) return Array.isArray(s.type) ? s.type.join(' | ') : s.type;
  if (s.enum) return [...new Set(s.enum.map(v => v == null ? 'null' : typeof v))].join(' | ');
  if (s.const !== undefined) return typeof s.const;
  if (s.oneOf || s.anyOf) return (s.oneOf ?? s.anyOf ?? []).map(a => a.name ?? typeOf(a)).join(' | ');
  return s.properties ? 'object' : 'JSON';
}

export function constraints(s: Schema) {
  return [s.format, s.const !== undefined && `固定为 ${s.const}`, s.enum?.map(String).join(' / '),
    s.minimum !== undefined && `≥ ${s.minimum}`, s.exclusiveMinimum !== undefined && `> ${s.exclusiveMinimum}`,
    s.maximum !== undefined && `≤ ${s.maximum}`, s.minLength && `最短 ${s.minLength} 字符`, s.maxLength && `最长 ${s.maxLength} 字符`,
    s.minItems && `至少 ${s.minItems} 项`, s.maxItems && `最多 ${s.maxItems} 项`, s.minProperties && `至少 ${s.minProperties} 个字段`,
    s.default !== undefined && `默认 ${JSON.stringify(s.default)}`, !s.format && s.pattern && `格式 ${s.pattern}`].filter(Boolean).join(' · ');
}

export const exampleUuid = '4b8b1294-5f88-4335-b9ae-48b88e8e4711';
