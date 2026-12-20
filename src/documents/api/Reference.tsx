import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { AppIcon } from '../../xiangqi/AppIcon';
import { useAppearance } from '../../xiangqi/appearance';
import { Action, Code, Hint, styles as s, Title } from './Elements';
import { constraints, exampleUuid, typeOf, type Operation, type Parameter, type Schema } from './model';
import { manual, write } from './request';
import { origin } from './transport';

const labels = { query: '查询', header: '请求头', path: '路径' };
const explanations: Record<string, string> = {
  Origin: '当前站点来源，自动设置', 'X-XQ-Client': '客户端标识，自动设置',
  'X-XQ-Scope': '当前游戏账号的校验标识', 'Idempotency-Key': '同一请求重试时复用，新请求请更换',
  queueId: '从队列列表获取', taskId: '从提交结果或任务列表获取', executorId: '从执行器列表获取',
  batchId: '从批次列表获取', number: '局号，从 1 开始', limit: '单页条数', through: '本次读取的截止序号，含该步',
  after: '起始序号，不含该步', 'If-None-Match': '上次响应的 ETag，未变化时返回 304',
};

function requestSample(op: Operation, curl: boolean) {
  if (op.method === 'WS') return [
    'POST /api/v1/rooms/tickets HTTP/1.1', `Origin: ${origin()}`, 'Cookie: <游戏会话 Cookie>', 'Content-Type: application/json', 'X-XQ-Client: web', '', '{}', '',
    'GET /api/v1/rooms/play HTTP/1.1', 'Connection: Upgrade', 'Upgrade: websocket',
    'Sec-WebSocket-Protocol: xq-rooms-v1, <ticket>', '',
    JSON.stringify({ type: 'JOIN', roomId: exampleUuid, role: 'player', protocolVersion: 1, rulesVersion: 1 }, null, 2),
  ].join('\n');
  let path = op.path;
  const query = new URLSearchParams();
  const headers = ['Accept: application/json'];
  if (op.access !== 'public') headers.push(`Cookie: <${op.admin ? '管理' : '游戏'}会话 Cookie>`);
  if (write(op)) headers.push(`Origin: ${origin()}`, 'X-XQ-Client: web');
  if (op.schema) headers.push('Content-Type: application/json');
  if (op.access === 'admin') headers.push('X-XQ-Admin-Scope: <scope>');
  if (op.access === 'reader') headers.push('Authorization: Bearer <readToken>');
  for (const p of op.params.filter(manual)) {
    const value = String(p.example ?? p.schema.default ?? '');
    if (p.in === 'path') path = path.replace(`{${p.name}}`, value);
    if (p.in === 'query' && (p.required || p.schema.default !== undefined)) query.set(p.name, value);
    if (p.name === 'Idempotency-Key') headers.push('Idempotency-Key: <本次操作的 UUID>');
  }
  if (query.toString()) path += '?' + query;
  const data = op.schema && JSON.stringify(op.example, null, 2);
  if (curl) {
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    return [`curl -X ${op.method} ${quote(origin() + path)}`, ...headers.map(h => `-H ${quote(h)}`),
      ...(data ? [`--data-raw ${quote(data)}`] : [])].join(' \\\n  ');
  }
  return [`${op.method} ${path} HTTP/1.1`, `Host: ${origin().replace(/^https?:\/\//, '') || '<host>'}`, ...headers, ...(data ? ['', data] : [])].join('\n');
}

function Field({ name, schema, required, location, description, depth = 0 }: {
  name: string; schema: Schema; required?: boolean; location?: string; description?: string; depth?: number;
}) {
  const c = useAppearance();
  const [opened, show] = useState(false);
  const sub = schema.items ?? schema;
  const details = [description ?? schema.description, constraints(schema)].filter(Boolean).join(' · ');
  const nested = !!(sub.properties || sub.oneOf || sub.anyOf || sub.items || sub.prefixItems);
  const paddingLeft = 14 + Math.min(depth * 14, 56);
  const contents = <>
    <View style={s.wrap}>
      <Text selectable={!nested} style={[s.mono, { fontSize: 14, color: c.text, fontWeight: '700' }]}>{name}</Text>
      {location && <Text style={[s.small, { color: c.accent }]}>{location}</Text>}
      <Text style={[s.mono, { color: c.secondaryText, flexShrink: 1 }]}>{schema.name ? `${schema.name} · ` : ''}{typeOf(schema)}</Text>
      {required && <Text style={[s.small, { color: c.danger }]}>必填</Text>}
      {nested && <View style={{ transform: [{ rotate: opened ? '90deg' : '0deg' }] }}><AppIcon name="chevron" size={14} color={c.accent}/></View>}
    </View>
    {!!details && <Text selectable={!nested} style={[s.small, { color: c.secondaryText }]}>{details}</Text>}
  </>;
  const line = { paddingLeft, paddingVertical: 12, gap: 4, paddingRight: 12, backgroundColor: depth % 2 ? c.bg : c.surface };
  return <View style={{ borderTopWidth: 1, borderTopColor: c.separator }}>
    {nested ? <Pressable accessibilityRole="button" accessibilityLabel={`字段 ${name}`} accessibilityState={{ expanded: opened }}
      style={line} onPress={() => show(value => !value)}>{contents}</Pressable> : <View style={line}>{contents}</View>}
    {opened && <Fields schema={sub} depth={depth + 1}/>}
  </View>;
}

function Fields({ schema, depth = 0 }: { schema: Schema; depth?: number }) {
  const item = schema.items ?? schema;
  const variants = item.oneOf ?? item.anyOf ?? item.prefixItems;
  return <>
    {Object.entries(item.properties ?? {}).map(([key, value]) =>
      <Field key={key} name={key} schema={value} required={item.required?.includes(key)} depth={depth}/>)}
    {variants?.map((v, i) => <Field key={i} name={item.prefixItems ? `[${i}]` : `分支 ${i + 1}`} schema={v} depth={depth}
      description={v.required && !v.properties ? `需要 ${v.required.join('、')}` : v.description}/>)}
  </>;
}

function Model({ schema, params, label }: { schema?: Schema; params?: Parameter[]; label: string }) {
  const c = useAppearance();
  const item = schema?.items ?? schema;
  const fields = item?.properties || item?.anyOf || item?.oneOf || params?.length;
  return <View style={[s.box, { borderColor: c.separator }]}>
    <View style={[s.wrap, { paddingVertical: 10, paddingHorizontal: 14, backgroundColor: c.bg }]}>
      <Text style={[s.medium, { color: c.text }]}>{label}</Text>
      {schema && <Text style={[s.mono, { color: c.accent }]}>{schema.name ?? typeOf(schema)}</Text>}
      {!!schema?.minProperties && <Text style={[s.small, { color: c.secondaryText }]}>至少填写 {schema.minProperties} 个字段</Text>}
      {!fields && <Text style={[s.small, { color: c.secondaryText }]}>{schema ? '提交空对象 {}' : '无'}</Text>}
    </View>
    {params?.map(p => <Field key={p.name} name={p.name} schema={p.schema} location={labels[p.in]} required={p.required}
      description={p.description ?? explanations[p.name]}/>)}
    {schema && <Fields schema={schema}/>}
  </View>;
}

export function Request({ op }: { op: Operation }) {
  const [curl, toggle] = useState(false);
  const ws = op.method === 'WS';
  return <>
    {!!op.description && <Hint>{op.description}</Hint>}
    {op.admin && <Hint>网页使用独立的管理 Cookie，App 使用内存中的管理令牌。两种管理会话不能混用。</Hint>}
    {op.params.length ? <Model params={op.params} label="路径、查询与请求头"/> : !op.schema && <Hint>此接口无需填写请求参数。</Hint>}
    {op.schema && <Model schema={op.schema} label="请求体 · application/json"/>}
    {op.schema?.then && <><Hint>当 domain 为 compute 时，以下约束同时生效。</Hint><Model schema={op.schema.then} label="compute 领域约束"/></>}
    <Title>{ws ? '握手与首条消息示例' : '请求示例'}</Title>
    <Code title="WebSocket" text={requestSample(op, curl)} label="复制请求示例" testID="request-sample">
      {ws ? undefined : <View style={s.row}>
        {['HTTP', 'cURL'].map((name, i) => <Pressable key={name} accessibilityRole="button" accessibilityState={{ selected: curl === !!i }}
          onPress={() => toggle(!!i)} style={[s.button, { paddingHorizontal: 6 }]}>
          <Text style={[s.medium, { color: curl === !!i ? '#FFFFFF' : '#A5B4D3' }]}>{name}</Text>
        </Pressable>)}
      </View>}
    </Code>
    {op.access !== 'public' || op.schema?.properties?.password ? <Hint>示例中的凭据与标识仅为占位符。在线调试会沿用当前会话。</Hint> : null}
    {write(op) && <Hint>写请求会校验站点来源。JSON 请求体上限为 32 KiB。</Hint>}
  </>;
}

export function Responses({ op }: { op: Operation }) {
  const c = useAppearance();
  const [index, pick] = useState(0);
  const [example, choose] = useState(0);
  const reply = op.success[index];
  return <>
    <View style={s.wrap}>
      {op.success.map(({ status }, i) => <Action key={status} label={`HTTP ${status}`} selected={i === index}
        tone={i === index ? 'subtle' : 'plain'} press={() => { pick(i); choose(0); }}/>)}
    </View>
    <Hint>{reply.description}</Hint>
    {!!reply.headers.length && <Text selectable style={[s.mono, { color: c.secondaryText }]}>响应头 · {reply.headers.join('、')}</Text>}
    {reply.schema ? <>
      <Model schema={reply.schema} label="响应体 · application/json"/>
      {reply.examples.length > 1 && <View style={s.wrap}>
        {reply.examples.map(({ summary }, i) => <Action key={summary} label={summary} selected={i === example}
          tone={i === example ? 'subtle' : 'plain'} press={() => choose(i)}/>)}
      </View>}
      <Code label="复制响应示例" testID="response-sample" title="响应示例" text={JSON.stringify(reply.examples[example].value, null, 2)}/>
    </> : <Hint>{op.method === 'WS' ? '连接建立后使用 WebSocket 消息帧。' : '此状态无响应体。'}</Hint>}
  </>;
}

export function Errors({ op }: { op: Operation }) {
  const c = useAppearance();
  const first = op.errors[0];
  return <>
    <Title>{op.method === 'WS' ? '握手失败状态' : '错误码与处理建议'}</Title>
    <View style={[s.box, { borderColor: c.separator }]}>
      {op.errors.map(({ status, code, message }, i) => <View key={status + code} style={{ padding: 14, gap: 5, borderColor: c.separator, borderTopWidth: i ? 1 : 0 }}>
        <View style={s.wrap}>
          <Text style={[s.mono, { color: c.danger, fontWeight: '700' }]}>{status}</Text>
          {!!code && <Text selectable style={[s.mono, { color: c.text, fontWeight: '600' }]}>{code}</Text>}
        </View>
        <Hint>{message}</Hint>
      </View>)}
    </View>
    {op.method === 'WS' ? <Hint>握手被拒绝时，浏览器可能只返回连接失败。已连接后若账号失效，服务端以 4401 关闭连接。</Hint> : <>
      <Hint>错误响应携带 code、message 和 requestId。反馈问题时可提供请求编号。</Hint>
      <Code title={`错误示例 · ${first.status}`} label="复制错误示例" text={JSON.stringify({ code: first.code, message: first.message, requestId: exampleUuid }, null, 2)}/>
    </>}
  </>;
}
