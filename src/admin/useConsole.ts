import { useEffect, useState } from 'react';
import {
  AdminError,
  adminRequest,
  messageOf,
  type Admin,
  type EventRow,
  type JobRow,
  type Operation,
  type Page,
  type Section,
  type UserRow,
} from './api';
export const sections = {
  users: { name: '用户管理', icon: 'users', search: '搜索账号或昵称', empty: '没有匹配的用户' },
  jobs: { name: '后台任务', icon: 'cpu', search: '搜索账号、任务名或编号', empty: '当前没有符合条件的任务' },
  events: { name: '操作记录', icon: 'history', search: '搜索管理员或操作对象', empty: '暂无相关操作记录' },
} as const;
const size = 12;
type Result = Page<UserRow | JobRow | EventRow>;
export const noSession = '管理会话已失效，请重新登录';
export const timeLabel = (date: Date) =>
  date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

export function useConsole(
  admin: Admin,
  expired: (message?: string) => void,
  scrollTop: () => void,
  signOutApp?: () => Promise<void>,
) {
  const [section, setSection] = useState<Section>('users');
  const [search, setSearch] = useState('');
  const [q, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [state, setFilter] = useState('active');
  const [page, setPage] = useState(1);
  const [revision, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [last, setLast] = useState<Date>();
  const [data, setData] = useState<{ path: string; result: Result }>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [operation, open] = useState<Operation | null>(null);
  const item = sections[section];
  const path =
    section +
    '?' +
    new URLSearchParams({
      page: String(page),
      size: String(size),
      q,
      ...(section === 'jobs' ? { state, kind } : {}),
    }).toString();
  const result = data?.path === path ? data.result : undefined;
  function navigate(next: Section, keyword = '') {
    setSection(next);
    setSearch(keyword);
    setQuery(keyword);
    setPage(1);
    setFilter('active');
    setKind('all');
    setNotice('');
    setError('');
    scrollTop();
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      if (search.trim() !== q) {
        setQuery(search.trim());
        setPage(1);
      }
    }, 260);
    return () => clearTimeout(timer);
  }, [search, q]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 7000);
    return () => clearTimeout(timer);
  }, [notice]);
  const blocked = admin.mustChangePassword || !!operation;
  useEffect(() => {
    if (blocked) return;
    const controller = new AbortController();
    let pending = false;
    async function load(automatic = false) {
      if (
        pending ||
        controller.signal.aborted ||
        (automatic && typeof document !== 'undefined' && document.hidden)
      )
        return;
      pending = true;
      if (!automatic) setLoading(true);
      try {
        const next = await adminRequest<Result>(path, { admin, signal: controller.signal });
        if (controller.signal.aborted) return;
        if (page > 1 && !next.items.length) setPage(Math.max(1, Math.ceil(next.total / size)));
        setData({ path, result: next });
        setLast(new Date());
        setError('');
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof AdminError && [401, 403].includes(reason.status)) return expired();
        setError(messageOf(reason));
      } finally {
        pending = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    const timer = section === 'jobs' ? setInterval(() => void load(true), 5000) : undefined;
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [admin, blocked, expired, page, path, revision, section]);
  async function logout() {
    if (busy) return;
    setBusy(true);
    try {
      if (signOutApp) return await signOutApp();
      await adminRequest('session', { admin, method: 'DELETE' });
      expired('已退出管理后台');
    } catch (reason) {
      if (reason instanceof AdminError && reason.status === 401) expired();
      else setError('退出失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  function success(message: string) {
    open(null);
    scrollTop();
    setNotice(message);
    refresh((v) => v + 1);
  }
  const pages = Math.max(1, Math.ceil((result?.total ?? 0) / size));
  return {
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
  };
}
