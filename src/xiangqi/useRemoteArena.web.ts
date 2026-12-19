import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defaultArena, arenaRoles, roleNames, type ArenaBatch, type ArenaConfig, type ArenaGame } from './arena';
import { createUuid } from './uuid';
import {
  ApiError,
  batches,
  checkVersion,
  readGame,
  remotePreview,
  request,
  volumes,
  type Caps,
  type CloudBatch,
  type Intent,
  type Snapshot,
} from './arenaRemote.web';
import type { useArena } from './useArena.web';

type ExportJob = {
  row: CloudBatch;
  entries: Snapshot['games'];
  suffix: string;
  games: ArenaGame[];
  partial?: ArenaGame;
  accept: (batch: ArenaBatch, suffix: string) => void;
};
const reason = (error: unknown) =>
  error instanceof ApiError || (error instanceof Error && error.message.startsWith('第 '))
    ? error.message
    : '无法同步云端，服务器上的任务不会因断网暂停';
function cloudConfig(caps: Caps, config: ArenaConfig = defaultArena): ArenaConfig {
  if (!caps.scheduler) return config;
  const result = { ...config };
  for (const role of arenaRoles) {
    result[role] = { ...config[role], threads: 1, timeMs: config === defaultArena ? 200 : config[role].timeMs };
  }
  return result;
}
function saved(key: string) {
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}
function store(key: string, value: string) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    /* Memory state remains available during this visit. */
  }
}
export function useRemoteArena(caps: Caps, scope: string, refresh: () => Promise<void>, expired: () => void) {
  const prefix = 'xq-cloud-' + scope;
  const [id, setId] = useState('');
  const [restoring, setRestoring] = useState(true);
  // Restore once per visit. Do not override an explicit choice with a late list response.
  const initial = useRef(true);
  const [pending, setPending] = useState<Intent | undefined>(() => {
    try {
      return JSON.parse(saved(prefix + '-pending'));
    } catch {
      return undefined;
    }
  });
  const [writing, setWriting] = useState(false),
    sending = useRef(false);
  const [config, setConfig] = useState(() => cloudConfig(caps));
  const configured = useRef('');
  const [selected, setSelected] = useState<number>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [detail, setDetail] = useState<ArenaGame>();
  const [history, setHistory] = useState<CloudBatch[]>([]),
    [more, setMore] = useState<string | null>(null);
  const [error, setError] = useState(''),
    [network, setNetwork] = useState(''),
    [synced, setSynced] = useState('');
  const [revision, reload] = useState(0);
  const [part, setPart] = useState(0),
    [loading, setLoading] = useState(false);
  const exportTask = useRef<AbortController | null>(null);
  const [resume, setResume] = useState<ExportJob>();
  const [overview, setOverview] = useState(false);
  const row = snapshot?.batch;
  const games = useMemo(() => snapshot?.games.map(remotePreview) ?? [], [snapshot]);
  const parts = useMemo(() => volumes(snapshot?.games ?? []), [snapshot]);
  const info = selected ? snapshot?.games[selected - 1] : snapshot?.games.find(g => !g.reason) ?? snapshot?.games.at(-1);
  const game = detail?.review.id === info?.id ? detail : undefined;
  const status = row?.status ?? 'idle';
  const locked = ['queued', 'running', 'paused', 'failed'].includes(status);
  const problem = arenaRoles
    .map((role) => {
      const { engine, threads } = config[role];
      const limit = caps.maxThreads[engine] ?? 0;
      return !limit
          ? `${roleNames[role]}的云端引擎不可用`
          : threads > limit
            ? `${roleNames[role]}最多可用 ${limit} 线程`
            : '';
    })
    .find(Boolean);
  const fail = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) expired();
      else setError(err instanceof Error ? err.message : reason(err));
    },
    [expired],
  );
  const select = useCallback(
    (value: string) => {
      initial.current = false;
      setRestoring(false);
      exportTask.current?.abort();
      setResume(undefined);
      setOverview(false);
      configured.current = '';
      store(prefix, value);
      setId(value);
      setSnapshot(undefined);
      setSelected(undefined);
      setDetail(undefined);
      setPart(0);
      setSynced('');
      setError('');
      setNetwork('');
      reload((n) => n + 1);
    },
    [prefix],
  );
  const list = useCallback(
    async (cursor?: string, signal?: AbortSignal) => {
      try {
        const { data } = await request<{ items: CloudBatch[]; nextCursor: string | null; activeId?: string | null }>(
          batches + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
          { scope, signal },
        );
        if (!data || signal?.aborted) return;
        setHistory((prev) =>
          cursor ? [...prev, ...data.items.filter((item) => !prev.some((r) => r.id === item.id))] : data.items,
        );
        setMore(data.nextCursor);
        if (!cursor && initial.current) {
          initial.current = false;
          const remembered = saved(prefix);
          const restore = data.activeId ?? data.items.find(b => ['running', 'queued'].includes(b.status))?.id
            ?? (remembered || data.items[0]?.id);
          if (restore) {
            store(prefix, restore);
            setId(restore);
          }
          setRestoring(false);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setRestoring(false);
          fail(err);
        }
      }
    },
    [scope, fail, prefix],
  );
  useEffect(() => {
    const controller = new AbortController();
    const t = window.setTimeout(() => void list(undefined, controller.signal), 0);
    return () => {
      window.clearTimeout(t);
      controller.abort();
    };
  }, [list, revision]);
  useEffect(() => () => exportTask.current?.abort(), [id]);
  useEffect(() => {
    if (!id) return;
    let etag: string | undefined,
      latest: Snapshot | undefined,
      prior: ArenaGame | undefined,
      task: AbortController | undefined,
      timer: number | undefined;
    let delay = 2000;
    async function poll() {
      window.clearTimeout(timer);
      task?.abort();
      if (document.hidden) return;
      const signal = (task = new AbortController()).signal;
      try {
        const response = await request<Snapshot>(batches + '/' + id, { scope, etag, signal });
        if (signal.aborted) return;
        if (response.data) {
          const result = response.data;
          checkVersion(result.batch);
          if (result.batch.id !== id) throw Error('批次不匹配');
          if (configured.current !== id) {
            setConfig(['done','stopped'].includes(result.batch.status) ? cloudConfig(caps, result.batch.config) : result.batch.config);
            configured.current = id;
          }
          latest = result;
          etag = response.etag;
          setSnapshot(result);
          setHistory((prev) =>
            [result.batch, ...prev.filter((b) => b.id !== id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
          );
        }
        if (!latest) return;
        const target = selected ? latest.games[selected - 1] : latest.games.find(g => !g.reason) ?? latest.games.at(-1);
        if (target && !overview) {
          const next = await readGame(scope, latest.batch, target, signal, prior);
          if (signal.aborted) return;
          prior = next;
          setDetail(next);
        }
        setNetwork('');
        setSynced(new Date().toLocaleTimeString());
        delay = 2000;
      } catch (err) {
        if (signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          expired();
          return;
        }
        if (err instanceof ApiError && err.status === 404) {
          select('');
          fail(err);
          return;
        }
        setNetwork(err instanceof Error && !(err instanceof TypeError) ? err.message : reason(err));
        delay = Math.min(30000, delay * 2);
      }
      // Terminal snapshots are immutable. Recheck once on returning to the app.
      if (!signal.aborted && (delay > 2000 || !latest || !['done', 'stopped'].includes(latest.batch.status))) {
        timer = window.setTimeout(poll, delay);
      }
    }
    void poll();
    document.addEventListener('visibilitychange', poll);
    return () => {
      task?.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [caps, scope, id, selected, revision, expired, select, fail, overview]);
  function discard() {
    if (
      sending.current ||
      !window.confirm('上次操作可能已在服务器生效。放弃核对后，请先查看历史批次和当前进度，避免重复创建。继续吗？')
    )
      return;
    store(prefix + '-pending', '');
    setPending(undefined);
    setError('');
    reload((n) => n + 1);
  }
  async function submit(intent: Intent) {
    if (sending.current) return;
    sending.current = true;
    setWriting(true);
    setError('');
    function save(value?: Intent) {
      store(prefix + '-pending', value ? JSON.stringify(value) : '');
      setPending(value);
    }
    save(intent);
    try {
      const { data } = await request<CloudBatch>(intent.path, { body: intent.body, key: intent.key, scope });
      if (!data) throw Error();
      save();
      initial.current = false;
      if (data.id !== id) select(data.id);
      else reload((n) => n + 1);
    } catch (err) {
      if (err instanceof ApiError && err.status < 500 && err.status !== 401) {
        save();
        if (err.status === 429 && intent.path === batches) initial.current = true;
        if (err.status === 409 || err.status === 429) reload((n) => n + 1);
        fail(err);
      } else if (err instanceof ApiError && err.status === 401) expired();
      else setError('操作回执未收到，请重试确认原操作');
    } finally {
      sending.current = false;
      setWriting(false);
    }
  }
  function control(action: string) {
    if (row && !pending)
      void submit({
        key: createUuid(),
        path: `${batches}/${row.id}/actions`,
        body: { action, controlVersion: row.controlVersion },
      });
  }
  async function run(plan?: ArenaConfig) {
    if (pending) return;
    if (!plan) {
      control(status === 'failed' ? 'retry' : 'resume');
      return;
    }
    await submit({ key: createUuid(), path: batches, body: cloudConfig(caps, plan) });
  }
  // Keep the original snapshot and last complete page even if newer moves arrive during a retry.
  async function readExport(job: ExportJob) {
    if (exportTask.current || id !== job.row.id) return;
    const controller = (exportTask.current = new AbortController());
    setLoading(true);
    setResume(undefined);
    setError('');
    try {
      while (job.games.length < job.entries.length) {
        const entry = job.entries[job.games.length];
        const result = await readGame(scope, job.row, entry, controller.signal, job.partial, (partial) => {
          job.partial = partial;
        });
        if (controller.signal.aborted) return;
        job.games.push(result);
        job.partial = undefined;
      }
      if (!controller.signal.aborted) job.accept({ config: job.row.config, games: job.games }, job.suffix);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.status === 401) {
        expired();
        return;
      }
      setResume(job);
      const entry = job.entries[job.games.length];
      setError(entry ? `第 ${entry.number} 局读取不完整，可按原进度继续读取` : '导出失败，请重试');
    } finally {
      exportTask.current = null;
      setLoading(false);
    }
  }
  function exportPart(accept: ExportJob['accept']) {
    const entries = parts[part];
    if (!row || !entries || loading || resume) return;
    const suffix = parts.length > 1 ? `第${entries[0].number}-${entries.at(-1)!.number}局` : '';
    return readExport({ row, entries, suffix, games: [], accept });
  }
  const health: ReturnType<typeof useArena>['health'] = {};
  for (const id of ['cpp', 'pikafish'] as const)
    health[id] = caps.maxThreads[id]
      ? { limit: caps.maxThreads[id], version: `最多 ${caps.maxThreads[id]} 线程` }
      : { error: '暂不可用' };
  const active = status === 'queued' || status === 'running';
  const cloud = {
    id,
    scheduler: caps.scheduler,
    refreshCapabilities: refresh,
    scope,
    row,
    games,
    game,
    selected,
    setSelected,
    select,
    parts,
    part,
    setPart,
    loading,
    exportPart,
    history,
    restoring,
    more,
    list,
    writing,
    network,
    synced,
    pending,
    discard,
    setOverview,
    retryExport: resume ? () => void readExport(resume) : undefined,
    discardExport: () => {
      setResume(undefined);
      setError('');
    },
    retry: () => pending && void submit(pending),
    disabled: writing || !!pending || (!active && !caps.acceptNew),
    problem: !locked ? problem || (!caps.acceptNew ? '云端暂不接收新任务' : '') : undefined,
  };
  return {
    cloud,
    config,
    setConfig,
    status,
    ready: !restoring && (!id || !!row),
    locked,
    saveError: false,
    health,
    error:
      error || network || (row?.error ? `${row.error.message} · 请求号 ${row.error.requestId}` : row?.waitReason) || '',
    refresh: async () => {
      await refresh();
      reload((n) => n + 1);
    },
    interrupt: (next: 'paused' | 'stopped') => control(next === 'paused' ? 'pause' : 'stop'),
    run,
  } as const;
}
