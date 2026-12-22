import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import {
  adminRequest,
  jobStates,
  messageOf,
  type Admin,
  type EventRow,
  type JobRow,
  type Section,
  type UserRow,
} from './api';
import { Brand, Icon } from './Brand.web';
import { Login, OperationForm } from './Forms.web';
import { Users, Jobs, Events } from './Tables.web';
import './admin.css';

import { noSession, sections, timeLabel, useConsole } from './useConsole';

function Console({ admin, expired }: { admin: Admin; expired: (message?: string) => void }) {
  const main = useRef<HTMLDivElement>(null);
  const {
    section,
    search,
    setSearch,
    q,
    kind,
    setKind,
    state,
    setFilter,
    page,
    setPage,
    refresh,
    loading,
    last,
    error,
    notice,
    busy,
    operation,
    open,
    item,
    result,
    navigate,
    logout,
    success,
    pages,
  } = useConsole(admin, expired, () => main.current?.scrollTo(0, 0));
  useEffect(() => {
    if (admin.mustChangePassword) return;
    const old = document.title;
    document.title = `${sections[section].name} · 中国象棋管理后台`;
    return () => {
      document.title = old;
    };
  }, [section, admin]);
  if (admin.mustChangePassword)
    return (
      <>
        <OperationForm
          operation={{ action: 'change' }}
          admin={admin}
          expired={expired}
          dismiss={() => void logout()}
          success={success}
        />
        {error && (
          <p role="alert" className="ac-logout-error">
            {error}
          </p>
        )}
      </>
    );
  return (
    <main className="ac-root ac-console" ref={main}>
      <aside className="ac-rail">
        <Brand />
        <nav aria-label="后台导航">
          {(Object.keys(sections) as Section[]).map((key) => (
            <button
              key={key}
              aria-current={section === key ? 'page' : undefined}
              onClick={() => navigate(key)}
            >
              <Icon name={sections[key].icon} size={19} />
              {sections[key].name}
            </button>
          ))}
          <button onClick={() => router.push('/docs')} aria-label="文档中心">
            <Icon name="book" size={19} />
            文档中心
          </button>
        </nav>
        <div className="ac-identity">
          <div>
            <Icon name="person" />
            <strong>{admin.username}</strong>
          </div>
          <small>会话到期 {timeLabel(new Date(admin.expiresAt))}</small>
          <button aria-label="修改密码" title="修改密码" onClick={() => open({ action: 'change' })}>
            <Icon name="key" />
            <span>修改密码</span>
          </button>
          <button aria-label="退出登录" title="退出登录" disabled={busy} onClick={() => void logout()}>
            <Icon name="exit" />
            <span>退出登录</span>
          </button>
        </div>
      </aside>
      <div className="ac-main">
        <div className="ac-heading">
          <h1>{item.name}</h1>
          <div>
            {!!last && (
              <small>
                {section === 'jobs' ? '每 5 秒刷新 · ' : ''}
                {timeLabel(last)} 更新
              </small>
            )}
            <button aria-label="返回象棋首页" title="返回象棋首页" onClick={() => router.dismissTo('/')}>
              <Icon name="home" />
              <span>首页</span>
            </button>
            <button
              aria-label="刷新列表"
              title="刷新列表"
              disabled={loading}
              onClick={() => refresh((v) => v + 1)}
            >
              <Icon name="refresh" />
              <span>刷新</span>
            </button>
          </div>
        </div>
        {notice && (
          <div className="ac-success" role="status">
            <Icon name="check" />
            {notice}
          </div>
        )}
        {error && (
          <p role="alert" className="ac-error">
            {error}
          </p>
        )}
        <section aria-label={item.name + '列表'} className="ac-panel">
          <div className="ac-tools">
            <div className="ac-input">
              <Icon name="search" />
              <input
                type="search"
                aria-label={item.search}
                placeholder={item.search}
                maxLength={100}
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
              />
            </div>
            {section === 'jobs' && (
              <div className="ac-filters">
                <select
                  aria-label="任务类型"
                  value={kind}
                  onChange={(e) => {
                    setKind(e.currentTarget.value);
                    setPage(1);
                  }}
                >
                  <option value="all">全部类型</option>
                  <option value="batch">象棋训练</option>
                  <option value="task">通用计算</option>
                </select>
                <select
                  aria-label="任务状态"
                  value={state}
                  onChange={(e) => {
                    setFilter(e.currentTarget.value);
                    setPage(1);
                  }}
                >
                  <option value="active">未结束</option>
                  <option value="all">全部状态</option>
                  {Object.entries(jobStates).map(([key, value]) => (
                    <option key={key} value={key}>
                      {value}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {result?.items.length ? (
            section === 'users' ? (
              <Users items={result.items as UserRow[]} open={open} jobs={(user) => navigate('jobs', user)} />
            ) : section === 'jobs' ? (
              <Jobs items={result.items as JobRow[]} open={open} />
            ) : (
              <Events items={result.items as EventRow[]} />
            )
          ) : (
            <div className="ac-empty">
              <Icon name={item.icon} size={34} />
              <strong>{loading ? '正在加载…' : error ? '列表加载失败' : item.empty}</strong>
              {(q || state !== 'active' || kind !== 'all') && (
                <button onClick={() => navigate(section)}>清除筛选</button>
              )}
              {section === 'jobs' && !q && state === 'active' && kind === 'all' && !loading && !error && (
                <button onClick={() => setFilter('all')}>查看全部任务</button>
              )}
            </div>
          )}
          <footer>
            <span aria-live="polite">{result ? `共 ${result.total} 条` : '加载中…'}</span>
            <div>
              <button
                aria-label="上一页"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => p - 1)}
              >
                <Icon name="back" size={16} />
              </button>
              <span>
                {page} / {pages}
              </span>
              <button
                aria-label="下一页"
                disabled={page >= pages || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                <Icon name="chevron" size={16} />
              </button>
            </div>
          </footer>
        </section>
      </div>
      {operation && (
        <OperationForm
          operation={operation}
          admin={admin}
          expired={expired}
          dismiss={() => open(null)}
          success={success}
        />
      )}
    </main>
  );
}

export default function AdminScreen() {
  const [admin, setAdmin] = useState<Admin | null>();
  const [notice, setNotice] = useState('');
  const expired = useCallback((message = noSession) => {
    setAdmin(null);
    setNotice(message);
  }, []);
  useFocusEffect(
    useCallback(() => {
      const controller = new AbortController();
      setAdmin(undefined);
      adminRequest<Admin | { authenticated: false }>('session', { signal: controller.signal })
        .then((user) => {
          if (!controller.signal.aborted) setAdmin(user.authenticated ? user : null);
        })
        .catch((reason) => {
          if (!controller.signal.aborted) expired(messageOf(reason));
        });
      return () => {
        controller.abort();
        setAdmin(undefined);
      };
    }, [expired]),
  );
  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    async function check() {
      if (document.hidden || controller.signal.aborted) return;
      try {
        const current = await adminRequest<Admin | { authenticated: false }>('session', {
          signal: controller.signal,
        });
        if (!controller.signal.aborted && (!current.authenticated || current.scope !== admin?.scope))
          expired();
      } catch {
        /* Protected requests always recheck privileges. Don't destroy a form for a network hiccup. */
      }
    }
    const remaining = new Date(admin.expiresAt).getTime() - Date.now();
    const timeout = window.setTimeout(
      () => expired(),
      remaining > 0 ? Math.min(remaining, 1800000) : 1800000,
    );
    const interval = window.setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, [admin, expired]);
  if (admin === undefined)
    return (
      <main className="ac-root ac-gate" role="status">
        正在验证管理会话…
      </main>
    );
  if (!admin)
    return (
      <Login
        notice={notice}
        enter={(user) => {
          setAdmin(user);
          setNotice('');
        }}
      />
    );
  return <Console admin={admin} expired={expired} />;
}
