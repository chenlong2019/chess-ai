import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState, Keyboard, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { useAppAccess } from '../../admin/AppAccess';
import type { Admin } from '../../admin/api';
import { useAppearance } from '../../xiangqi/appearance';
import { Sheet } from '../../xiangqi/render/Sheet';
import { createUuid } from '../../xiangqi/uuid';
import { Action, Badge, Code, Hint, styles as s, Title } from './Elements';
import { constraints, type Operation, type Schema } from './model';
import { displayJson, formFields, initialDraft, manual, prepare, publicDraft, sensitive, write, type Prepared } from './request';
import { execute, identityFor, local, nativeAccountFlow, origin, type Identity, type Result } from './transport';

const effects: Record<string, string> = {
  createSession: '登录成功后，当前网页的游戏账号会随之切换。', deleteSession: '当前网页将退出游戏账号。',
  createAdminSession: '登录成功后，当前网页的管理会话会随之切换。', deleteAdminSession: '当前网页将退出管理后台。',
  registerAccount: '会创建一个真实游戏账号。', changeAccountPassword: '会修改本人密码，并退出其他游戏会话。',
  updateAccountProfile: '会覆盖当前账号的昵称和头像。avatar 为 null 时会清除头像。',
  resetUserPassword: '将重置目标用户密码并撤销其会话。此操作会写入审计记录。',
  changeAdminPassword: '将修改管理员密码，并结束本人的全部游戏和管理会话。',
  createBatch: '会创建真实对弈批次并占用计算资源。', stopAdminJob: '将停止指定任务或整个批次，操作会写入审计记录。',
  stopQueue: '将停止队列并取消未完成任务。', disableExecutor: '会影响所有使用该执行器的任务。',
  createRoom: '会创建或返回当前账号的房间，可从联网对弈页面进入。',
  lookupRoom: '只查询房间，不申请入座。', createRoomTicket: '将申请一张有效期 20 秒的一次性票据，结果中会隐藏票据。',
};

function Input({ name, schema, required, value, change, disabled, hint, multiline }: {
  name: string; schema: Schema; required?: boolean; value: string; change: (text: string) => void;
  disabled: boolean; hint?: string; multiline?: boolean;
}) {
  const c = useAppearance();
  const secret = sensitive(name);
  const label = name === 'Authorization' ? 'readToken' : name;
  const [focused, focus] = useState(false);
  return <View style={{ gap: 6 }}>
    <View style={s.wrap}>
      <Text style={[s.mono, { fontWeight: '700', color: c.text }]}>{label}</Text>
      <Text style={[s.small, { color: required ? c.danger : c.secondaryText }]}>{required ? '必填' : '选填'}</Text>
      {!!hint && <Text style={[s.small, { color: c.secondaryText }]}>{hint}</Text>}
    </View>
    <TextInput testID={`input-${name}`} accessibilityLabel={label} value={value ?? ''} editable={!disabled} multiline={multiline}
      onChangeText={change} onFocus={() => focus(true)} onBlur={() => focus(false)} autoComplete="off" autoCapitalize="none"
      secureTextEntry={secret} autoCorrect={false} spellCheck={false} placeholderTextColor={c.secondaryText}
      placeholder={secret ? '仅用于本次请求' : schema.format === 'uuid' ? '请输入 UUID' : constraints(schema) || `输入 ${label}`}
      keyboardType={schema.type === 'integer' ? 'number-pad' : 'default'}
      style={[s.box, { minHeight: 46, fontSize: 16, paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1,
        backgroundColor: c.surface, borderColor: focused ? c.accent : c.separator, color: c.text },
        multiline && [s.mono, { height: Math.min(320, Math.max(100, (value?.split('\n').length + 1) * 22)), textAlignVertical: 'top' }]]}/>
    {schema.enum && <View style={s.wrap}>
      {schema.enum.map(v => <Action key={String(v)} label={String(v)} disabled={disabled} selected={String(v) === value}
        tone={String(v) === value ? 'subtle' : 'plain'} press={() => change(String(v))}/>)}
    </View>}
  </View>;
}

function LoginLink({ op }: { op: Operation }) {
  const access = useAppAccess();
  const admin = op.admin && (Platform.OS === 'web' || access?.access);
  const profile = op.id === 'deleteSession';
  return <View style={s.row}>
    <Action label={admin ? '前往管理后台' : profile ? '前往个人中心' : '登录游戏账号'} tone="subtle"
      press={() => router.push(admin ? '/admin' : profile ? '/profile' : { pathname: '/login', params: { next: `/docs/api?operation=${op.id}` } })}/>
  </View>;
}

function Output({ result, op, reveal }: { result: Result; op: Operation; reveal: (y: number) => void }) {
  const c = useAppearance();
  const [details, toggle] = useState<'request' | 'headers'>();
  const revealed = useRef(false);
  const failed = result.status >= 400;
  return <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: c.separator, paddingTop: 16 }} testID="api-result"
    onLayout={event => { if (!revealed.current) reveal(event.nativeEvent.layout.y); revealed.current = true; }}>
    <View style={s.wrap}>
      <Title>实际响应</Title>
      <Text accessibilityLiveRegion="polite" testID="api-status" style={[s.medium, { color: failed ? c.danger : c.dark ? '#81DDB6' : '#087752' }]}>HTTP {result.status}</Text>
      <Text style={[s.small, { color: c.secondaryText }]}>{result.elapsed} ms</Text>
    </View>
    {!!result.note && <Hint>{result.note}</Hint>}
    {result.status === 401 && <LoginLink op={op}/>}
    {(!!result.request || !!result.headers) && <View style={s.wrap}>
      {!!result.request && <Action label={details === 'request' ? '收起请求详情' : '查看请求详情'}
        press={() => toggle(details === 'request' ? undefined : 'request')}/>}
      {!!result.headers && <Action label={details === 'headers' ? '收起响应头' : '查看响应头'}
        press={() => toggle(details === 'headers' ? undefined : 'headers')}/>}
    </View>}
    {details === 'request' && !!result.request && <Code text={result.request} title="请求详情 · 已隐藏凭据" label="复制请求详情" testID="actual-request"/>}
    {details === 'headers' && <Code text={result.headers} title="响应头" label="复制响应头" testID="actual-headers"/>}
    {result.text ? <Code text={result.text} title={result.status === 101 ? '握手结果' : '响应体'} label="复制实际响应" testID="actual-body"/>
      : <Hint>{result.status === 304 ? '内容未变更，无响应体。' : '操作成功，无响应体。'}</Hint>}
  </View>;
}

type Review = { req: Prepared; identity?: Identity };
function Confirm({ op, review, dismiss, submit }: { op: Operation; review: Review; dismiss: () => void; submit: () => void }) {
  const c = useAppearance();
  const { req, identity } = review;
  return <Sheet visible onClose={dismiss}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 22, gap: 14 }}>
      <Title>确认发送请求</Title>
      <Text style={[s.medium, { color: c.text }]}>{op.summary}</Text>
      <View style={s.wrap}>
        <Badge method={op.method}/>
        <Text style={[s.mono, { color: c.text }]}>{req.path}</Text>
      </View>
      <Hint>{origin()}{identity ? ` · 当前账号 ${identity.username}` : ''}</Hint>
      <Text style={[s.text, { color: c.danger }]}>{effects[op.id] ?? '此请求会更改当前服务中的真实数据。请核对目标和参数。'}</Text>
      {req.body && <Text selectable style={[s.mono, { color: c.text, backgroundColor: c.bg, borderRadius: 8, padding: 12 }]}>{displayJson(JSON.parse(req.body))}</Text>}
      <View style={[s.wrap, { justifyContent: 'flex-end' }]}>
        <Action label="取消发送" press={dismiss}/>
        <Action label="确认发送" tone="danger" press={submit}/>
      </View>
    </ScrollView>
  </Sheet>;
}

export function useRequestDraft(op: Operation) {
  const [values, set] = useState(() => initialDraft(op, createUuid));
  const reset = useCallback(() => set(initialDraft(op, createUuid)), [op]);
  const scrub = useCallback(() => set(prev => publicDraft(op, prev)), [op]);
  useFocusEffect(useCallback(() => reset, [reset]));
  return { values, set, reset, scrub };
}

type PanelProps = { op: Operation; draft: ReturnType<typeof useRequestDraft>; reveal: (y: number) => void };
export function TryPanel(props: PanelProps) {
  const access = useAppAccess();
  const admin = props.op.admin ? access?.access?.admin ?? undefined : undefined;
  return <Playground key={admin?.expiresAt ?? props.op.id} {...props} admin={admin}/>;
}

function Playground({ op, admin, draft, reveal }: PanelProps & { admin?: Admin }) {
  const c = useAppearance();
  const { values, set, reset, scrub } = draft;
  const [review, confirm] = useState<Review>();
  const [busy, wait] = useState(false);
  const [message, warn] = useState('');
  const [login, askLogin] = useState(false);
  const [result, show] = useState<Result>();
  const pending = useRef<AbortController | null>(null);
  const ws = op.method === 'WS';
  const fields = formFields(op);
  const params = op.params.filter(manual);
  const discardResponse = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    wait(false); confirm(undefined); show(undefined); warn(''); askLogin(false);
  }, []);
  useFocusEffect(useCallback(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') { discardResponse(); scrub(); }
    });
    return () => { sub.remove(); discardResponse(); scrub(); };
  }, [discardResponse, scrub]));

  function edit(key: string, text: string) {
    confirm(undefined); show(undefined); warn(''); askLogin(false);
    set(prev => ({ ...prev, [key]: text }));
  }
  function forgetSecrets() {
    set(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => !sensitive(key))));
  }
  async function run(approved?: Review) {
    if (pending.current) return;
    Keyboard.dismiss();
    show(undefined); warn(''); askLogin(false); confirm(undefined);
    let req: Prepared;
    try { req = approved?.req ?? prepare(op, values); }
    catch (e) { warn(e instanceof Error ? e.message : '请检查请求参数'); return; }
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    wait(true);
    let timeout = false;
    const timer = setTimeout(() => { timeout = true; controller.abort(); }, 15000);
    let submitted = false;
    try {
      const identity = approved?.identity ?? (write(op) || op.admin ? await identityFor(op, signal, admin) : undefined);
      if (signal.aborted) return;
      if (write(op) && !approved) {
        if (op.access !== 'public' && !identity) {
          warn(op.admin ? '请先登录管理后台。' : '请先登录游戏账号。'); askLogin(true); forgetSecrets();
        } else confirm({ req, identity });
        return;
      }
      submitted = true;
      forgetSecrets();
      const value = await execute(op, req, signal, identity, admin);
      if (!signal.aborted) show(value);
    } catch (e) {
      if (pending.current !== controller || signal.aborted) return;
      const reason = e instanceof Error && /^(请|无法|暂时|握手)/.test(e.message) ? e.message : '连接失败，请检查网络和后台服务。';
      warn(reason + (submitted && write(op) ? ' 请先核对执行结果，再决定是否重试。' : ''));
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) {
        if (timeout) warn('请求超时。请检查网络和后台服务，写操作请先核对执行结果。');
        pending.current = null; wait(false);
      }
    }
  }
  function input(key: string, schema: Schema, required?: boolean, hint?: string, multiline?: boolean) {
    return <Input key={key} name={key} value={values[key]} change={text => edit(key, text)} disabled={busy}
      schema={schema} required={required} hint={hint} multiline={multiline}/>;
  }
  if (nativeAccountFlow(op)) return <>
    <Title>使用 App 的账号流程</Title>
    <Hint>此操作会切换本机的登录身份。请在原生账号或管理页面完成，以同步当前会话。</Hint>
    <LoginLink op={op}/>
  </>;
  return <>
    <View style={{ gap: 5 }}>
      <Text selectable style={[s.medium, { color: c.text }]}>{local() ? '本地开发' : '当前服务'} · {origin()}</Text>
      <Hint>{ws ? '自动获取一次性票据。握手成功后立即断开，不发送对局消息。'
        : write(op) ? '将请求真实服务，发送前需确认。敏感字段会隐藏，调试数据不会保存到本地。'
        : op.access === 'public' ? '可直接发送请求，查看当前服务的实际响应。' : `请求使用${op.admin ? '管理' : '游戏'}会话，由服务器校验权限。`}</Hint>
    </View>
    {params.map(p => <View key={p.name} style={{ gap: 4 }}>
      {input(p.name, p.schema, p.required, p.in === 'path' ? '路径' : p.in === 'query' ? '查询' : '请求头')}
      {p.name === 'Idempotency-Key' && <View style={s.wrap}>
        <Action label="生成新键" disabled={busy} press={() => edit(p.name, createUuid())}/>
        <Text style={[s.small, { color: c.secondaryText }]}>新操作请换键，重试时保留原键。</Text>
      </View>}
    </View>)}
    {fields.length ? fields.map(([key, schema]) => input(key, schema, op.schema?.required?.includes(key), constraints(schema)))
      : op.schema ? input('body', op.schema, true, 'JSON 请求体', true) : null}
    {op.id === 'submitTask' && <Hint>请把示例中的 queueId 替换为自己已创建的 compute 队列 ID。</Hint>}
    <View style={s.wrap}>
      {busy ? <Action label="取消请求" tone="subtle" icon="close" press={() => {
        pending.current?.abort(); warn(write(op) ? '已停止等待。请求可能已送达，请先核对结果。' : '已取消请求。');
      }}/> : <Action label={ws ? '测试握手' : '发送请求'} tone="primary" icon="play" press={() => void run()}/>}
      <Action label="重置" icon="undo" disabled={busy} press={() => { discardResponse(); reset(); }}/>
    </View>
    {!!message && <Text accessibilityRole="alert" onLayout={e => reveal(e.nativeEvent.layout.y)} style={[s.text, { color: c.danger }]}>{message}</Text>}
    {login && <LoginLink op={op}/>}
    {result && <Output result={result} op={op} reveal={reveal}/>}
    {review && <Confirm op={op} review={review} dismiss={() => { confirm(undefined); forgetSecrets(); }} submit={() => void run(review)}/>}
  </>;
}
