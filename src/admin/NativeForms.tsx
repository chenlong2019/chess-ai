import { useRef, useState } from 'react';
import { Keyboard, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useAppAccess } from './AppAccess';
import { useAppearance } from '../xiangqi/appearance';
import { createUuid } from '../xiangqi/uuid';
import { AdminError, messageOf, type Admin, type Operation } from './api';
import { performOperation, operationTitle } from './operations';
import { Action, Dialog, Field, FormLayout, Heading, Notice, s } from './NativeControls';

// After a restart or timeout only the signed-in administrator can unlock the tab.
export function Unlock({ username }: { username: string }) {
  const c = useAppearance();
  const { unlock } = useAppAccess()!;
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (busy || !password) return;
    Keyboard.dismiss();
    setError('');
    setBusy(true);
    try {
      await unlock(password);
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setPassword('');
      setBusy(false);
    }
  }
  return (
    <FormLayout>
      <Heading icon="lock">验证管理员身份</Heading>
      <Text style={[s.copy, { color: c.secondaryText }]}>请输入 {username} 的密码以继续管理。</Text>
      <Field
        label="密码"
        placeholder="输入密码"
        value={password}
        onChangeText={setPassword}
        autoComplete="current-password"
        editable={!busy}
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
      />
      <Notice error>{error}</Notice>
      <Action label="验证身份" busy={busy} disabled={!password} press={() => void submit()} tone="primary" />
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
  const { forget } = useAppAccess()!;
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
      if (change) {
        forget();
        router.replace('/login?notice=password-updated');
      } else success(message);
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
