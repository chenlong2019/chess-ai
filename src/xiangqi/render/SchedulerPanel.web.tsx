import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, request, type Caps } from '../arenaRemote.web';
import { createUuid } from '../uuid';
import { AppIcon } from '../AppIcon';

type Props = {
  batchId: string;
  scope: string;
  rights: NonNullable<Caps['scheduler']>;
  refreshCapabilities: () => Promise<void>;
  onWatch: (number: number) => void;
};
type Job = {
  taskId: string;
  status: string;
  waitReason?: string;
  attemptCount: number;
  metadata: { number: number; role: string; ply: number };
  executorRequirement: { executorType: string };
  attempts: { worker: { ordinal: number }; durationMs?: number }[];
};
type Summary = {
  counts: Record<string, number>;
  active: Job[];
  history: Job[];
  maxRunningTasks: number;
  weight: number;
  worker: string;
  status: string;
};
type Worker = {
  ordinal: number;
  status: string;
  currentExecutorId: string | null;
};
type Executor = {
  executorId: string;
  executorType: string;
  enabled: boolean;
  instanceCount: number;
  maxInstances: number;
  idle: number;
  healthStatus: string;
  crashes: number;
  lostHeartbeats: number;
  resourceProfile: { memoryMB: number };
};
type ExecutorInstance = {
  instanceId: string;
  status: string;
  processId: number | null;
  memoryUsageMB: number;
  peakMemoryMB: number;
  totalExecutedTasks: number;
};
type Resources = {
  service: string;
  latest: {
    createdAt: string;
    data: {
      usedMB: number;
      budgetMB: number;
      level: string;
      cpuPercent: number;
      peakMB: number;
      rssMB: number;
      childRssMB: number;
      childCpuPercent: number;
      sampledChildren: number;
      instances: number;
    };
  } | null;
  performance: {
    executorId: string;
    meanMs: number;
    p95Ms: number;
    attempts: number;
    timeoutRate: number;
    retryRate: number;
  }[];
  waiting: { queueId: string; pending: number; meanWaitMs: number; longestWaitMs: number; blocked: number }[];
};
type ComputeQueue = {
  id: string;
  domain: string;
  status: string;
  name: string;
  weight: number;
  maxPendingTasks: number;
  maxRunningTasks: number;
  _count: { tasks: number };
};
type Computation = Pick<Job, 'taskId' | 'status' | 'waitReason' | 'attemptCount'> & {
  result?: {
    resultPayload?: {
      count: number;
      sum: number;
      min: number;
      max: number;
      mean: number;
    };
    error?: { message: string };
  };
};
const state: Record<string, string> = {
  CREATED: '已创建',
  STOPPED_WITH_RESULT: '已停止，有返回值',
  TIMEOUT_WITH_RESULT: '超时，已返回部分结果',
  ACTIVE: '运行中',
  CREATING: '启动中',
  BUSY: '忙碌',
  DESTROYED: '已回收',
  START_TIMEOUT: '启动超时',
  PAUSED: '已暂停',
  STOPPED: '已停止',
  QUEUED: '等待中',
  RETRY_WAIT: '等待重试',
  DISPATCHING: '分配中',
  RUNNING: '执行中',
  COMPLETING: '提交中',
  CANCEL_REQUESTED: '正在取消',
  CANCELLED: '已取消',
  TIMEOUT: '超时',
  SUCCEEDED: '已完成',
  FAILED: '失败',
  IDLE: '空闲',
  RESERVED: '已预留',
  STOPPING: '停止中',
  DISABLED: '已禁用',
  ERROR: '异常',
  NORMAL: '正常',
  WARN: '预警',
  HOLD: '限制扩容',
  PAUSE: '暂停分配',
  MEMORY_PAUSE: '内存保护',
  MEMORY_LIMIT: '内存不足',
  EXECUTOR_BUSY: '实例忙碌',
  EXECUTOR_DISABLED: '执行器已禁用',
  EXECUTOR_OFFLINE: '执行器离线',
  NO_CAPABILITY: '等待匹配的执行器',
  TASK_CONCURRENCY: '已达并发上限',
  PROCESS_EXIT: '进程退出',
  INTERRUPTED: '服务中断',
  HEARTBEAT_LOST: '心跳超时',
  IPC_ERROR: '通信异常',
};
const label = (code: string) => state[code] ?? code;
const engine = (type: string) =>
  ({
    JS_ENGINE: 'JS',
    CPP_ENGINE: 'C++',
    PIKAFISH: 'Pikafish',
    STATISTICS: '数值统计',
  })[type] ?? type;
const message = (err: unknown) => (err instanceof ApiError ? err.message : '连接中断，请稍后重试');
async function read<T>(path: string, scope: string, signal: AbortSignal) {
  const { data } = await request<T>(path, { scope, signal });
  if (data === undefined) throw Error('Empty response');
  return data;
}

// One outstanding read per visible view. Discard responses after switching views or accounts.
function useMonitor<T>(
  load: (signal: AbortSignal) => Promise<T>,
  interval: number,
  finished?: (data: T) => boolean,
) {
  const [snapshot, setSnapshot] = useState<{ source: typeof load; data: T }>();
  const data = snapshot?.source === load ? snapshot.data : undefined;
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: AbortController | undefined;
    async function refresh() {
      clearTimeout(timer);
      current?.abort();
      if (document.hidden) return;
      const { signal } = (current = new AbortController());
      let complete = false;
      try {
        const next = await load(signal);
        if (!signal.aborted) {
          complete = finished?.(next) ?? false;
          setSnapshot({ source: load, data: next });
          setError('');
        }
      } catch (e) {
        if (!signal.aborted) {
          setError(message(e));
          if (e instanceof ApiError && [401, 403, 404].includes(e.status)) setSnapshot(undefined);
        }
      } finally {
        if (!signal.aborted && !complete) timer = setTimeout(refresh, interval);
      }
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      current?.abort();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load, interval, revision, finished]);
  return {
    data,
    refresh: () => setRevision((n) => n + 1),
    notice: error ? (
      <p className="ar-error" role="alert">
        {error}
      </p>
    ) : (
      !data && <p>正在读取调度状态…</p>
    ),
  };
}
function useAction(refresh: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  async function run(action: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(message(e));
    } finally {
      running.current = false;
      setBusy(false);
      refresh();
    }
  }
  return {
    run,
    busy,
    error: error && (
      <p role="alert" className="ar-error">
        {error}
      </p>
    ),
  };
}
type TaskLog = {
  status: string;
  createdAt: string;
};
type AttemptLog = {
  attemptId: string;
  attemptNumber: number;
  status: string;
  outcome: string | null;
  durationMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
};
const finishedHistory = ({ events }: { events: TaskLog[] }) =>
  ['SUCCEEDED', 'CANCELLED', 'TIMEOUT', 'FAILED'].includes(events.at(-1)?.status ?? '');
function TaskHistory({ scope, taskId, close }: { scope: string; taskId: string; close: () => void }) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const base = '/tasks/' + taskId;
      // A terminal event guarantees that the corresponding attempt has committed, too.
      const events = await read<TaskLog[]>(base + '/events', scope, signal);
      const attempts = await read<AttemptLog[]>(base + '/attempts', scope, signal);
      return { events, attempts };
    },
    [scope, taskId],
  );
  const { data, notice } = useMonitor(load, 2500, finishedHistory);
  return (
    <div className="ar-task-history" role="region" aria-label="任务执行记录">
      <div className="ar-row">
        <strong>执行记录</strong>
        <button onClick={close}>收起记录</button>
      </div>
      <p>
        任务编号 <code>{taskId}</code>
      </p>
      {notice}
      {data && (
        <>
          <p>{data.events.map((e) => label(e.status)).join(' → ')}</p>
          {!data.attempts.length && <p>尚未分配执行槽</p>}
          {data.attempts.map((a) => (
            <div key={a.attemptId} className="ar-attempt">
              <strong>
                第 {a.attemptNumber} 次 · {label(a.status)}
                {a.durationMs != null && <> · {a.durationMs} ms</>}
              </strong>
              <p>
                {new Date(a.startedAt).toLocaleString()} · 尝试编号 <code>{a.attemptId}</code>
              </p>
              {a.outcome?.endsWith('WITH_RESULT') && <p>{label(a.outcome)}</p>}
              {a.errorCode && (
                <p>
                  {a.errorMessage || label(a.errorCode)}（{a.errorCode}）
                </p>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
function BatchTasks({ batchId, scope, onWatch }: Props) {
  const [inspected, inspect] = useState('');
  const load = useCallback(
    (signal: AbortSignal) => read<Summary>(`/queues/${batchId}/summary`, scope, signal),
    [batchId, scope],
  );
  const { data, notice } = useMonitor(load, 1800);
  if (!data) return notice;
  const count = (...names: string[]) => names.reduce((n, key) => n + (data.counts[key] ?? 0), 0);
  const list = (jobs: Job[]) =>
    jobs.map((job) => {
      const { number, role, ply } = job.metadata;
      const attempt = job.attempts[0];
      return (
        <div className="ar-job" key={job.taskId}>
          <button className="ar-link" aria-label={`观战第 ${number} 局`} onClick={() => onWatch(number)}>
            第 {number} 局
          </button>
          <span>
            {role === 'judge' ? `${ply === 0 ? '开局' : `第 ${ply} 手`}评估` : `${role} 第 ${ply + 1} 手`} ·{' '}
            {engine(job.executorRequirement.executorType)}
          </span>
          <span>
            {attempt && `槽 ${attempt.worker.ordinal} · `}
            {label(job.status)}
            {job.waitReason && ` · ${label(job.waitReason)}`}
          </span>
          <button
            className="ar-instance-link ar-log-button"
            aria-label={
              '第 ' +
              number +
              ' 局第 ' +
              (role === 'judge' ? ply : ply + 1) +
              ' 手' +
              (role === 'judge' ? '评估' : role) +
              '执行记录'
            }
            aria-expanded={inspected === job.taskId}
            onClick={() => inspect(inspected === job.taskId ? '' : job.taskId)}
          >
            {attempt?.durationMs != null ? attempt.durationMs + ' ms' : '记录'}{' '}
            {inspected === job.taskId ? '▴' : '▾'}
            {job.attemptCount > 1 && <small>尝试 {job.attemptCount} 次</small>}
          </button>
        </div>
      );
    });
  return (
    <>
      {notice}
      <div className="ar-scheduler-stats">
        <span>
          执行中 <b>{count('RUNNING', 'DISPATCHING', 'CANCEL_REQUESTED')}</b>
        </span>
        <span>
          等待 <b>{count('QUEUED', 'RETRY_WAIT')}</b>
        </span>
        <span>
          完成 <b>{count('SUCCEEDED')}</b>
        </span>
        <span>
          失败或超时 <b>{count('FAILED', 'TIMEOUT')}</b>
        </span>
        <span>
          已取消 <b>{count('CANCELLED')}</b>
        </span>
      </div>
      <p>
        本批队列{data.status === 'STOPPED' ? '已关闭' : label(data.status)} · 权重 {data.weight} · 最多并行{' '}
        {data.maxRunningTasks} 个任务
        {data.worker !== 'ready' && ' · 调度服务暂不可用'}
      </p>
      {inspected && <TaskHistory taskId={inspected} scope={scope} close={() => inspect('')} />}
      <div className="ar-scheduler-columns">
        <section>
          <strong>当前任务</strong>
          {list(data.active)}
          {!data.active.length && <p>暂无等待或执行中的任务</p>}
        </section>
        <section>
          <strong>最近结束</strong>
          {list(data.history)}
          {!data.history.length && <p>暂无执行记录</p>}
        </section>
      </div>
    </>
  );
}
function InstanceList({ scope, id }: { scope: string; id: string }) {
  const load = useCallback(
    (signal: AbortSignal) => read<ExecutorInstance[]>(`/executors/${id}/instances`, scope, signal),
    [id, scope],
  );
  const { data, notice } = useMonitor(load, 3000);
  const active = data?.filter((i) => !['ERROR', 'DESTROYED'].includes(i.status));
  return (
    <div className="ar-instance-list">
      {notice}
      {active?.map((i) => (
        <div className="ar-row" key={i.instanceId}>
          <b>
            进程 {i.processId ?? '—'} · {label(i.status)}
          </b>
          <span>
            驻留 {i.memoryUsageMB || '—'} MiB · 峰值 {i.peakMemoryMB || '—'} MiB
          </span>
          <span>已执行 {i.totalExecutedTasks} 次</span>
        </div>
      ))}
      {active?.length === 0 && <p>当前没有常驻实例，任务到达后会按需启动。</p>}
    </div>
  );
}
function OperatorView({ scope, refreshCapabilities }: Props) {
  const [expanded, setExpanded] = useState('');
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [slots, executors, resource] = await Promise.all([
        read<Worker[]>('/workers', scope, signal),
        read<Executor[]>('/executors', scope, signal),
        read<Resources>('/resources', scope, signal),
      ]);
      return { slots, executors, resource };
    },
    [scope],
  );
  const { data, refresh, notice } = useMonitor(load, 3000);
  const action = useAction(refresh);
  if (!data) return notice;
  const { slots, executors, resource } = data;
  const stats = resource.latest?.data;
  const waiting = resource.waiting;
  return (
    <>
      {notice}
      {action.error}
      {resource.service !== 'ready' && <p className="ar-error">调度服务暂不可用，以下为上次记录。</p>}
      <div className="ar-scheduler-slots">
        {slots.map((slot) => {
          const item = executors.find((e) => e.executorId === slot.currentExecutorId);
          return (
            <div key={slot.ordinal} className={item ? 'ar-slot-busy' : ''}>
              <span>执行槽 {slot.ordinal}</span>
              <strong>
                {label(slot.status)}
                {item && ` · ${engine(item.executorType)}`}
              </strong>
            </div>
          );
        })}
      </div>
      {stats && (
        <div>
          <div className="ar-row">
            <strong>内存预算 · {label(stats.level)}</strong>
            <span>
              {stats.usedMB} / {stats.budgetMB} MiB
            </span>
          </div>
          <progress aria-label="已用内存预算" value={stats.usedMB} max={stats.budgetMB} />
          <p>
            含实例预留 · 峰值 {stats.peakMB} MiB · 调度进程 CPU {stats.cpuPercent}% ·{' '}
            {waiting.length === 100 && '至少 '}
            {waiting.length} 个队列等待中 · 最久{' '}
            {Math.ceil(Math.max(0, ...waiting.map((q) => q.longestWaitMs)) / 1000)} 秒
          </p>
          <p>
            采样于 {new Date(resource.latest!.createdAt).toLocaleTimeString()} · 调度进程驻留 {stats.rssMB}{' '}
            MiB · 已采样实例 {stats.sampledChildren}/{stats.instances}，合计 {stats.childRssMB} MiB · 实例 CPU
            合计 {stats.childCpuPercent}%
          </p>
        </div>
      )}
      {!!waiting.length && (
        <details className="ar-queue-settings">
          <summary>等待队列（按最长等待时间排序）</summary>
          <div className="ar-task-history">
            {waiting.map((q) => (
              <div key={q.queueId} className="ar-attempt">
                <p>
                  队列 <code>{q.queueId}</code>
                </p>
                <strong>
                  等待 {q.pending} 个 · 平均 {(q.meanWaitMs / 1000).toFixed(1)} 秒 · 最长{' '}
                  {(q.longestWaitMs / 1000).toFixed(1)} 秒
                </strong>
                {!!q.blocked && <p>{q.blocked} 个任务记录了资源或重试等待原因</p>}
              </div>
            ))}
          </div>
        </details>
      )}
      <div>
        <strong>执行器</strong>
        <p>耗时统计覆盖最近一小时。禁用后将停止分配新任务，正在运行的任务可继续完成。</p>
      </div>
      {executors.map((item) => {
        const name = engine(item.executorType),
          verb = item.enabled ? '禁用' : '启用';
        const perf = resource.performance.find((p) => p.executorId === item.executorId);
        return (
          <div key={item.executorId} className="ar-executor">
            <b>
              {name} · {!item.enabled ? '已禁用' : item.healthStatus === 'READY' ? '就绪' : '离线'}
            </b>
            <button
              className="ar-instance-link"
              aria-label={name + '实例详情'}
              aria-expanded={expanded === item.executorId}
              onClick={() => setExpanded(expanded === item.executorId ? '' : item.executorId)}
            >
              实例 {item.instanceCount}/{item.maxInstances} · 空闲 {item.idle}{' '}
              {expanded === item.executorId ? '▴' : '▾'}
            </button>
            <span>
              {perf
                ? `${perf.attempts} 次 · 平均 ${perf.meanMs} ms · P95 ${Math.round(perf.p95Ms)} ms`
                : '暂无执行记录'}
              {perf && (
                <small>
                  超时 {(100 * perf.timeoutRate).toFixed(1)}% · 重试 {(100 * perf.retryRate).toFixed(1)}%
                </small>
              )}
            </span>
            <span>
              崩溃 {item.crashes} · 失联 {item.lostHeartbeats}
            </span>
            <button
              className="ar-executor-switch"
              disabled={action.busy}
              aria-label={verb + name}
              onClick={() => {
                if (window.confirm(`确定${verb} ${name} 执行器？此操作影响所有账号。`))
                  void action.run(async () => {
                    await request(`/executors/${item.executorId}/${item.enabled ? 'disable' : 'enable'}`, {
                      scope,
                      body: {},
                    });
                    await refreshCapabilities();
                  });
              }}
            >
              {verb}
            </button>
            {expanded === item.executorId && <InstanceList scope={scope} id={item.executorId} />}
          </div>
        );
      })}
    </>
  );
}
function ComputeView({ scope }: Props) {
  const [chosen, select] = useState('');
  const [showHistory, setHistory] = useState(false);
  const [numbers, edit] = useState('1, 2, 3, 4, 5');
  const [delayMs, setDelay] = useState(0);
  const [taskId, setTaskId] = useState('');
  const pending = useRef<{ body: string; key: string } | undefined>(undefined);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const queues = (await read<ComputeQueue[]>('/queues?domain=compute', scope, signal)).filter(
        (q) => q.domain === 'compute',
      );
      const queue = queues.find((q) => q.id === chosen) ?? queues[0];
      const tasks = queue
        ? await read<Computation[]>(`/tasks?queueId=${queue.id}&limit=20`, scope, signal)
        : [];
      const id = taskId || tasks[0]?.taskId;
      const current = id ? await read<Computation>(`/tasks/${id}`, scope, signal) : undefined;
      return { queues, queue, tasks, current };
    },
    [chosen, scope, taskId],
  );
  const { data, refresh, notice } = useMonitor(load, 2000);
  const action = useAction(refresh);
  if (!data) return notice;
  const { queues, queue, tasks, current } = data;
  const values = numbers
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean)
    .map(Number);
  const invalid =
    !values.length || values.length > 2048 || values.some((n) => !Number.isFinite(n) || Math.abs(n) > 1e100);
  const output = current?.result?.resultPayload;
  const stopped = queue?.status === 'STOPPED';
  const post = (path: string) => action.run(() => request(path, { scope, body: {} }));
  return (
    <>
      {notice}
      {action.error}
      <div className="ar-actions">
        <select
          aria-label="统计队列"
          value={queue?.id ?? ''}
          disabled={action.busy || !queue}
          onChange={(e) => {
            select(e.target.value);
            setTaskId('');
          }}
        >
          {!queue && <option value="">暂无统计队列</option>}
          {queues.map((q) => (
            <option key={q.id} value={q.id}>
              {q.name} · {label(q.status)}
            </option>
          ))}
        </select>
        <button
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              const { data: q } = await request<ComputeQueue>('/queues', {
                scope,
                body: {
                  domain: 'compute',
                  name: `数值统计 ${new Date().toLocaleString()}`,
                },
              });
              if (q) {
                select(q.id);
                setTaskId('');
              }
            })
          }
        >
          新建统计队列
        </button>
        {queue && !stopped && (
          <>
            <button
              disabled={action.busy}
              onClick={() =>
                void post(`/queues/${queue.id}/${queue.status === 'ACTIVE' ? 'pause' : 'resume'}`)
              }
            >
              {queue.status === 'ACTIVE' ? '暂停队列' : '恢复队列'}
            </button>
            <button
              disabled={action.busy}
              onClick={() => {
                if (window.confirm('停止后将取消此队列中的未完成任务，且无法恢复。确定停止吗？'))
                  void post(`/queues/${queue.id}/stop`);
              }}
            >
              停止队列
            </button>
          </>
        )}
      </div>
      {queue && !stopped && (
        <details className="ar-queue-settings" key={queue.id}>
          <summary>
            队列设置 · 权重 {queue.weight} · 并行上限 {queue.maxRunningTasks} · 等待 {queue._count.tasks}/
            {queue.maxPendingTasks}
          </summary>
          <form
            className="ar-actions"
            key={[queue.name, queue.weight, queue.maxRunningTasks, queue.maxPendingTasks].join('/')}
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const body = {
                name: String(form.get('name')).trim(),
                weight: Number(form.get('weight')),
                maxRunningTasks: Number(form.get('running')),
                maxPendingTasks: Number(form.get('pending')),
              };
              void action.run(() =>
                request(`/queues/${queue.id}`, {
                  method: 'PATCH',
                  scope,
                  body,
                }),
              );
            }}
          >
            <label className="ar-field ar-scheduler-values">
              队列名称
              <input name="name" required maxLength={80} defaultValue={queue.name} />
            </label>
            <label className="ar-field">
              权重
              <input name="weight" type="number" required min={1} max={100} defaultValue={queue.weight} />
            </label>
            <label className="ar-field">
              并行上限
              <input
                name="running"
                type="number"
                required
                min={1}
                max={4}
                defaultValue={queue.maxRunningTasks}
              />
            </label>
            <label className="ar-field">
              等待上限
              <input
                name="pending"
                type="number"
                required
                min={1}
                max={10000}
                defaultValue={queue.maxPendingTasks}
              />
            </label>
            <button disabled={action.busy}>保存队列设置</button>
          </form>
        </details>
      )}
      {queue && !stopped && (
        <form
          className="ar-actions"
          onSubmit={(e) => {
            e.preventDefault();
            if (invalid || action.busy) return;
            const body = {
              domain: 'compute',
              queueId: queue.id,
              taskType: 'statistics',
              payload: { values, delayMs },
              executorRequirement: { capabilities: ['NUMERIC'] },
              timeoutMs: 10000,
            };
            const serialized = JSON.stringify(body);
            if (pending.current?.body !== serialized)
              pending.current = { body: serialized, key: createUuid() };
            const key = pending.current.key;
            void action.run(async () => {
              const { data: t } = await request<Computation>('/tasks', {
                scope,
                body,
                key,
              });
              pending.current = undefined;
              if (t) setTaskId(t.taskId);
            });
          }}
        >
          <label className="ar-field ar-scheduler-values">
            数值（用逗号或空格分隔）
            <input required value={numbers} onChange={(e) => edit(e.target.value)} />
          </label>
          <label className="ar-field">
            模拟耗时（毫秒）
            <input
              type="number"
              required
              min={0}
              max={30000}
              value={Number.isNaN(delayMs) ? '' : delayMs}
              onChange={(e) => setDelay(e.target.valueAsNumber)}
            />
          </label>
          <button className="ar-primary" disabled={invalid || action.busy}>
            提交统计任务
          </button>
        </form>
      )}
      {invalid && <p className="ar-error">请填写 1 至 2048 个有效数值。</p>}
      {queue && <p>统计任务的执行时限为 10 秒。暂停队列后仍可提交任务，恢复后开始分配。</p>}
      {current && (
        <div className="ar-actions">
          <select
            aria-label="最近统计任务"
            value={current.taskId}
            onChange={(e) => setTaskId(e.target.value)}
          >
            {!tasks.some((t) => t.taskId === current.taskId) && (
              <option value={current.taskId}>{current.taskId.slice(0, 8)}</option>
            )}
            {tasks.map((t) => (
              <option value={t.taskId} key={t.taskId}>
                {t.taskId.slice(0, 8)} · {label(t.status)}
              </option>
            ))}
          </select>
          <strong role="status">
            {label(current.status)}
            {current.waitReason && ` · ${label(current.waitReason)}`} · 已尝试 {current.attemptCount} 次
          </strong>
          <button aria-expanded={showHistory} onClick={() => setHistory(!showHistory)}>
            执行记录
          </button>
          {['QUEUED', 'RETRY_WAIT', 'DISPATCHING', 'RUNNING'].includes(current.status) && (
            <button disabled={action.busy} onClick={() => void post(`/tasks/${current.taskId}/cancel`)}>
              取消统计任务
            </button>
          )}
          {!stopped && ['TIMEOUT', 'FAILED'].includes(current.status) && (
            <button disabled={action.busy} onClick={() => void post(`/tasks/${current.taskId}/retry`)}>
              重试统计任务
            </button>
          )}
        </div>
      )}
      {current && showHistory && (
        <TaskHistory
          key={current.taskId + current.attemptCount + current.status}
          scope={scope}
          taskId={current.taskId}
          close={() => setHistory(false)}
        />
      )}
      {output && (
        <output className="ar-scheduler-stats">
          共 {output.count} 个数 · 总和 {output.sum} · 平均值 {output.mean} · 最小值 {output.min} · 最大值{' '}
          {output.max}
        </output>
      )}
      {current?.result?.error && current.status !== 'CANCELLED' && (
        <p className="ar-error">{current.result.error.message}</p>
      )}
    </>
  );
}
export function SchedulerPanel(props: Props) {
  const [open, setOpen] = useState(false);
  const views = [
    ...(props.batchId ? [{ name: '本批任务', View: BatchTasks }] : []),
    ...(props.rights.operator ? [{ name: '资源监控', View: OperatorView }] : []),
    ...(props.rights.domains.includes('compute') ? [{ name: '数值统计', View: ComputeView }] : []),
  ];
  const [selected, setSelected] = useState('');
  const active = views.find((v) => v.name === selected) ?? views[0];
  if (!active) return null;
  const { View } = active;
  return (
    <section className="ar-scheduler" aria-label="任务调度">
      <button className="ar-scheduler-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <AppIcon name="cpu" size={17} color="currentColor" />
        任务调度<span>{open ? '收起' : '展开'}</span>
      </button>
      {open && (
        <div className="ar-scheduler-content">
          {views.length > 1 && (
            <div className="ar-actions" role="group" aria-label="调度视图">
              {views.map(({ name }) => (
                <button key={name} aria-pressed={active.name === name} onClick={() => setSelected(name)}>
                  {name}
                </button>
              ))}
            </div>
          )}
          <View key={active.name === '本批任务' ? props.batchId : active.name} {...props} />
        </div>
      )}
    </section>
  );
}
