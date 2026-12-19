import { useEffect, useRef, useState } from 'react';
import { Keyboard, Text, View } from 'react-native';
import { useAppearance } from '../xiangqi/appearance';
import { createUuid } from '../xiangqi/uuid';
import { adminRequest, AdminError, messageOf, type Admin, type Operation } from './api';
import { performOperation, operationTitle } from './operations';
import { Action, Dialog, Field, FormLayout, Heading, Notice, s } from './NativeControls';

export function Login({ notice, enter }: { notice: string; enter: (current: Admin) => void }) {
  const c = useAppearance();
  const [username, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function login() {
    if (request.current) return;
    if (!username.trim() || !password) return setError('请输入管理员账号和密码');
    Keyboard.dismiss();
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setBusy(true);
    try {
      const profile = await adminRequest<Admin>('session', {
        body: { username: username.trim(), password },
        signal: controller.signal,
      });
      if (
        !profile.authenticated ||
        !profile.accessToken ||
        !profile.scope ||
        !Number.isFinite(Date.parse(profile.expiresAt))
      )
        throw new AdminError(503, '管理服务暂不可用，请稍后重试');
      if (!controller.signal.aborted) enter(profile);
    } catch (reason) {
      if (!controller.signal.aborted) setError(messageOf(reason));
    } finally {
      request.current = null;
      setPassword('');
      setBusy(false);
    }
  }
  return (
    <FormLayout>
      <Heading icon="lock">管理员登录</Heading>
      <Text style={[s.copy, { color: c.secondaryText }]}>仅限管理员使用。离开后需重新登录。</Text>
      <Field
        label="账号"
        secret={false}
        autoComplete="username"
        maxLength={100}
        placeholder="输入管理员账号"
        value={username}
        onChangeText={setName}
        editable={!busy}
      />
      <Field
        label="密码"
        placeholder="输入密码"
        value={password}
        onChangeText={setPassword}
        autoComplete="current-password"
        editable={!busy}
        returnKeyType="go"
        onSubmitEditing={() => void login()}
      />
      <Notice error={!!error}>{error || notice}</Notice>
      <Action label="登录后台" busy={busy} press={() => void login()} tone="primary" id="admin-submit" />
    </FormLayout>
  );
}

type Props = {
  admin: Admin;
  operation: Operation;
  dismiss: () => void;
  success: (message: string) => void;
  expired: (message?: string) => void;
  logoutError?: string;
  loggingOut?: boolean;
};
export function OperationForm({
  admin,
  operation,
  dismiss,
  expired,
  success,
  logoutError,
  loggingOut,
}: Props) {
  const c = useAppearance();
  const [key] = useState(createUuid);
  const [currentPassword, current] = useState('');
  const [newPassword, next] = useState('');
  const [confirm, repeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const change = operation.action === 'change';
  const user = operation.action === 'reset' ? operation.user : null;
  const job = operation.action === 'stop' ? operation.job : null;
  const locked = busy || loggingOut;
  async function submit() {
    if (pending.current || locked) return;
    Keyboard.dismiss();
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const message = await performOperation(admin, operation, key, {
        currentPassword,
        newPassword,
        confirm,
      });
      if (change) expired(message);
      else success(message);
    } catch (reason) {
      if (reason instanceof AdminError && reason.status === 401) expired();
      else setError(messageOf(reason));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const body = (
    <>
      <Heading icon={job ? 'alert' : 'lock'} danger={!!job}>
        {operationTitle(operation, admin.mustChangePassword)}
      </Heading>
      {(job || user) && (
        <View style={[s.group, { backgroundColor: c.bg }]}>
          <Text style={[s.title, { color: c.text }]}>
            {job ? `${job.name} · ${job.username}` : user?.username}
          </Text>
          {job ? (
            <Text selectable style={[s.meta, { color: c.secondaryText }]}>
              {job.id}
            </Text>
          ) : user?.nickname && user.nickname !== user.username ? (
            <Text style={{ color: c.secondaryText }}>{user.nickname}</Text>
          ) : null}
        </View>
      )}
      <Text style={[s.copy, { color: c.secondaryText }]}>
        {job
          ? job.kind === 'batch'
            ? '停止本批次下所有未完成的对局，保留已有棋谱和记录。停止后无法继续此批次。'
            : '只停止这个任务，同一队列中的其他任务会继续运行。'
          : user
            ? '该账号的所有登录会话都会失效，正在运行的任务将继续。'
            : `${admin.username} · ${admin.mustChangePassword ? '首次登录需先更换初始密码。' : '修改密码后，所有设备都需要重新登录。'}`}
      </Text>
      {change && (
        <Field
          label="当前密码"
          autoComplete="current-password"
          value={currentPassword}
          onChangeText={current}
          editable={!locked}
        />
      )}
      {!job && (
        <>
          <Field
            label="新密码"
            autoComplete={change ? 'new-password' : 'off'}
            placeholder="至少 12 个字符"
            value={newPassword}
            onChangeText={next}
            editable={!locked}
          />
          <Field
            label="确认新密码"
            autoComplete={change ? 'new-password' : 'off'}
            placeholder="再次输入新密码"
            value={confirm}
            onChangeText={repeat}
            editable={!locked}
          />
        </>
      )}
      <Notice error>{error || logoutError}</Notice>
      <Action
        label={job ? '确认停止' : user ? '确认重置' : '修改并重新登录'}
        tone={job ? 'stop' : 'primary'}
        busy={busy}
        disabled={loggingOut}
        press={() => void submit()}
      />
      <Action
        label={admin.mustChangePassword ? '退出登录' : '取消'}
        press={dismiss}
        busy={loggingOut}
        disabled={busy}
      />
    </>
  );
  return admin.mustChangePassword ? (
    <FormLayout>{body}</FormLayout>
  ) : (
    <Dialog
      dismiss={() => {
        if (!locked) dismiss();
      }}
    >
      {body}
    </Dialog>
  );
}
