import { useEffect, useRef, useState, type FormEvent } from 'react';
import { router } from 'expo-router';
import { createUuid } from '../xiangqi/uuid';
import { operationTitle, performOperation } from './operations';
import { AdminError, adminRequest, messageOf, type Admin, type Operation } from './api';
import { BoardArt, Brand, Icon } from './Brand.web';

type Actions = {
  admin: Admin;
  expired: (message?: string) => void;
  success: (message: string) => void;
  dismiss: () => void;
};
export function Login({ notice, enter }: { notice: string; enter: (admin: Admin) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError('');
    try {
      const profile = await adminRequest<Admin>('session', {
        body: { username: data.get('username'), password: data.get('password') },
      });
      form.reset();
      enter(profile);
    } catch (reason) {
      setError(messageOf(reason));
      const password = form.querySelector('input[type="password"]') as HTMLInputElement | null;
      if (password) password.value = '';
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="ac-root ac-gate">
      <div className="ac-login">
        <aside>
          <Brand />
          <BoardArt />
        </aside>
        <section>
          <Brand />
          <h1>管理员登录</h1>
          <p>仅限已获授权的管理员使用</p>
          <form onSubmit={(e) => void submit(e)}>
            <label>
              账号
              <div className="ac-input">
                <Icon name="person" />
                <input
                  name="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoComplete="username"
                  placeholder="输入管理员账号"
                  required
                  maxLength={100}
                />
              </div>
            </label>
            <label>
              密码
              <div className="ac-input">
                <Icon name="lock" />
                <input
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  placeholder="输入密码"
                  required
                  maxLength={256}
                />
              </div>
            </label>
            {error ? (
              <p className="ac-error" role="alert">
                {error}
              </p>
            ) : notice ? (
              <p role="status" className="ac-note">
                {notice}
              </p>
            ) : null}
            <button className="ac-primary" disabled={busy}>
              {busy ? '正在验证…' : '登录后台'}
            </button>
          </form>
          <div className="ac-links">
            <button className="ac-text ac-return" onClick={() => router.replace('/' as never)}>
              <Icon name="back" size={15} />
              返回象棋首页
            </button>
            <button className="ac-text ac-return" disabled={busy} onClick={() => router.push('/docs')}>
              <Icon name="book" size={16} />
              文档中心
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}
export function OperationForm({
  operation,
  admin,
  expired,
  success,
  dismiss,
}: Actions & { operation: Operation }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [key] = useState(createUuid);
  const form = useRef<HTMLFormElement>(null);
  const changing = operation.action === 'change';
  const reset = operation.action === 'reset' ? operation.user : null;
  const job = operation.action === 'stop' ? operation.job : null;
  const batch = job?.kind === 'batch';
  const title = operationTitle(operation, admin.mustChangePassword);
  useEffect(() => {
    const element = form.current;
    const modal = element?.closest('dialog');
    if (!modal) return;
    modal.showModal();
    element?.querySelector<HTMLElement>(job ? '[data-dismiss]' : 'input')?.focus();
    return () => modal.close();
  }, [job]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const newPassword = String(data.get('newPassword') ?? '');
    setBusy(true);
    setError('');
    try {
      const message = await performOperation(admin, operation, key, {
        newPassword,
        confirm: String(data.get('confirm') ?? ''),
        currentPassword: String(data.get('currentPassword') ?? ''),
      });
      if (changing) expired(message);
      else success(message);
    } catch (reason) {
      if (reason instanceof AdminError && reason.status === 401) return expired();
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  }
  const content = (
    <form ref={form} className="ac-operation" onSubmit={(e) => void submit(e)}>
      <div className="ac-op-heading">
        <span className={job ? 'ac-warn' : ''}>
          <Icon name={job ? 'stop' : 'key'} size={21} />
        </span>
        <h2 id="ac-dialog-title">{title}</h2>
        {!admin.mustChangePassword && (
          <button type="button" className="ac-text" aria-label="关闭" onClick={dismiss} disabled={busy}>
            <Icon name="close" />
          </button>
        )}
      </div>
      {job && (
        <>
          <div className="ac-target">
            <b>
              {job.name} · {job.username}
            </b>
            <code>{job.id}</code>
          </div>
          <p>
            {batch
              ? '将停止这个批次下所有未完成的对局，保留已有棋谱和记录。停止后无法继续此批次。'
              : '只停止这一个任务。同一队列中的其他任务不受影响。'}
          </p>
        </>
      )}
      {reset && (
        <>
          <div className="ac-target">
            <b>{reset.username}</b>
            {reset.nickname && reset.nickname !== reset.username && <span>{reset.nickname}</span>}
          </div>
          <p>重置后，该用户的所有登录会话都会失效。正在运行的任务将继续。</p>
        </>
      )}
      {changing && (
        <>
          <p>
            {admin.mustChangePassword ? '首次登录需先更换初始密码。' : '修改后，所有设备都需要重新登录。'}{' '}
            当前账号为 <b>{admin.username}</b>。
          </p>
          <label>
            当前密码
            <input
              type="password"
              name="currentPassword"
              autoComplete="current-password"
              required
              maxLength={256}
            />
          </label>
        </>
      )}
      {!job && (
        <>
          <label>
            新密码
            <input
              type="password"
              name="newPassword"
              autoComplete="new-password"
              placeholder="至少 12 个字符"
              required
              minLength={12}
              maxLength={256}
            />
          </label>
          <label>
            确认新密码
            <input
              type="password"
              name="confirm"
              autoComplete="new-password"
              placeholder="再次输入新密码"
              required
              minLength={12}
              maxLength={256}
            />
          </label>
        </>
      )}
      {error && (
        <p role="alert" className="ac-error">
          {error}
        </p>
      )}
      <div className="ac-op-actions">
        <button type="button" data-dismiss onClick={dismiss} disabled={busy}>
          {admin.mustChangePassword ? '退出登录' : '取消'}
        </button>
        <button className={job ? 'ac-destructive' : 'ac-primary'} disabled={busy}>
          {busy ? '正在处理…' : job ? '确认停止' : reset ? '确认重置' : '修改并重新登录'}
        </button>
      </div>
    </form>
  );
  return admin.mustChangePassword ? (
    <main className="ac-root ac-gate">
      <section className="ac-first">
        <Brand />
        {content}
      </section>
    </main>
  ) : (
    <dialog
      aria-labelledby="ac-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) dismiss();
      }}
    >
      {content}
    </dialog>
  );
}
