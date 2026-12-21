// Synthetic data shared by the public reference and the downloadable OpenAPI document.
// Never copy live responses into the published examples.
const id = '4b8b1294-5f88-4335-b9ae-48b88e8e4711';
const nextId = n => id.slice(0, -1) + n;
const ownerId = nextId(2), taskId = nextId(3), attemptId = nextId(4), workerSlotId = nextId(5);
const executorId = nextId(6), executorInstanceId = nextId(7), gameId = nextId(8), traceId = nextId(9);
const createdAt = '2026-12-18T05:00:00.000Z', completedAt = '2026-12-18T05:00:00.120Z';
const username = 'player01', nickname = '棋友小林';
const profile = { username, nickname, avatar: null };
const login = { username, password: '<YOUR_PASSWORD>' };
const newPassword = '<YOUR_NEW_PASSWORD>';
const change = { currentPassword: '<YOUR_CURRENT_PASSWORD>', newPassword };
const admin = { authenticated: true, username: 'admin-demo', expiresAt: '2026-12-18T05:30:00Z', scope: '<scope>', mustChangePassword: false };
const queueSettings = { domain: 'compute', name: '统计示例', weight: 2, maxRunningTasks: 2 };
const queue = { id, ownerId, ...queueSettings, maxPendingTasks: 1000, status: 'ACTIVE', createdAt, updatedAt: createdAt };
const submit = { domain: 'compute', queueId: id, taskType: 'statistics', executorRequirement: { capabilities: ['NUMERIC'] },
  timeoutMs: 5000, payload: { values: [1, 2, 3, 4, 5] } };
const execution = { taskId, attemptId, executorId, executorInstanceId, workerSlotId, startedAt: createdAt, completedAt,
  durationMs: 120, resultPayload: { count: 5, min: 1, max: 5, sum: 15, mean: 3 }, metrics: {} };
const job = { taskId, status: 'SUCCEEDED', attemptCount: 1, metadata: null, completedAt,
  executorRequirement: { ...submit.executorRequirement, instanceAffinity: 'NONE' } };
const task = { schemaVersion: 1, taskId, traceId, ...submit, priority: 0, executorRequirement: job.executorRequirement,
  resourceRequirement: { cpuUnits: 1, memoryMB: 64, maxConcurrency: 4, exclusiveResource: true },
  retryPolicy: { maxAttempts: 3, retryableErrorCodes: ['PROCESS_EXIT', 'IPC_ERROR', 'HEARTBEAT_LOST', 'INTERRUPTED', 'START_TIMEOUT'],
    initialDelayMs: 250, maxDelayMs: 8000, backoffMultiplier: 2 },
  idempotencyKey: null, metadata: null, createdAt, status: 'QUEUED', attemptCount: 0, waitReason: null,
  startedAt: null, completedAt: null, ownerId, readyAt: createdAt, version: 1, currentAttemptId: null, maxAttempts: 3, result: null };
const executor = { executorId, executorType: 'STATISTICS', version: '1.0.0', supportedCapabilities: ['NUMERIC', 'SINGLE_THREAD'],
  supportedTaskTypes: ['statistics'], enabled: true, healthStatus: 'READY', maxInstances: 4, maxConcurrency: 4,
  resourceProfile: { memoryMB: 80 }, crashes: 0, lostHeartbeats: 0, lastHeartbeatAt: completedAt };
const requestExamples = {
  createSession: login, registerAccount: login, createAdminSession: { ...login, username: admin.username },
  updateAccountProfile: { nickname, avatar: null }, changeAccountPassword: change, changeAdminPassword: change,
  resetUserPassword: { username, newPassword }, createQueue: queueSettings, changeQueue: { weight: 3 }, submitTask: submit,
};

export function addExamples(operations, snapshot) {
  const op = name => operations.get(name).op;
  const json = body => body?.content?.['application/json'];
  const batch = json(op('createBatch').responses[201]).example;
  const settings = json(op('createRoom').requestBody).example.settings;
  const room = { mode: 'online', variant: 'xiangqi', roomId: id, code: '012345', host: nickname, phase: 'waiting', settings,
    revision: 1, rulesVersion: 1, playerSlots: 1, spectatorSlots: 6 };
  const responses = {
    updateAccountProfile: profile, listBatches: { items: [batch], activeId: batch.id, nextCursor: null },
    getBatch: snapshot, controlBatch: { ...batch, status: 'paused', controlVersion: 1, revision: 1 },
    listQueues: [{ ...queue, _count: { tasks: 0 }, application: { managed: false } }],
    createQueue: queue, changeQueue: { ...queue, weight: 3 }, pauseQueue: { ...queue, status: 'PAUSED' },
    resumeQueue: queue, stopQueue: { ...queue, status: 'STOPPED' },
    getQueueSummary: { queueId: id, status: queue.status, weight: queue.weight, maxRunningTasks: queue.maxRunningTasks,
      worker: 'ready', counts: { SUCCEEDED: 1 }, active: [], history: [{ ...job, attempts: [{ worker: { ordinal: 1 }, durationMs: 120 }] }] },
    listTasks: [{ ...job, domain: task.domain, taskType: task.taskType, waitReason: null, createdAt, startedAt: createdAt }],
    submitTask: task, getTask: { ...task, ...job, version: 4, startedAt: createdAt, result: { ...execution, status: 'SUCCESS' } },
    cancelTask: { ...task, status: 'CANCELLED', version: 2, completedAt }, retryTask: { ...task, version: 5, attemptCount: 1, maxAttempts: 2 },
    getAttempts: [{ ...execution, attemptNumber: 1, status: 'SUCCEEDED', acceptedAt: createdAt, heartbeatAt: createdAt,
      errorCode: null, errorMessage: null, outcome: 'SUCCESS' }],
    getEvents: [{ id, taskId, attemptId: null, version: 1, status: task.status, createdAt }],
    listWorkers: [{ workerSlotId, ordinal: 1, status: 'IDLE', currentTaskId: null, currentAttemptId: null, currentExecutorId: null,
      currentInstanceId: null, startedAt: null, lastHeartbeatAt: completedAt, totalCompletedTasks: 1, totalFailedTasks: 0 }],
    listExecutors: [{ ...executor, instanceCount: 1, idle: 1 }], enableExecutor: executor, disableExecutor: { ...executor, enabled: false },
    listInstances: [{ instanceId: executorInstanceId, executorId, processId: 1234, status: 'IDLE', currentTaskId: null,
      currentWorkerSlotId: null, memoryUsageMB: 48, peakMemoryMB: 56, totalExecutedTasks: 1, lastUsedAt: completedAt,
      createdAt, lastHeartbeatAt: completedAt }],
    getResources: { service: 'ready', latest: { createdAt: completedAt, data: { budgetMB: 1024, usedMB: 240, level: 'NORMAL',
      peakMB: 256, rssMB: 192, heapMB: 48, cpuPercent: 7, childRssMB: 48, childCpuPercent: 0, cgroupMB: null,
      sampledChildren: 1, instances: 1, busy: 0, slots: 4 } }, workers: { IDLE: 4 }, tasks: { SUCCEEDED: 1 }, windowSeconds: 3600,
      waiting: [], performance: [{ executorId, attempts: 1, meanMs: 120, p95Ms: 120, timeoutRate: 0, retryRate: 0 }] },
    getRoomSession: { variant: room.variant, jieqiVersion: 1, guestId: 'player-red', nickname, scope: '<scope>', protocolVersion: 1, rulesVersion: 1, lobbyVersion: 1, applicationWatch: true },
    listRooms: { items: [room], total: 1, offset: 0, limit: 12 },
    createRoom: { ...room, memberId: 'player-red', resumeToken: '<resumeToken>', inviteUrl: 'https://example.invalid/rooms/online',
      invitation: { mode: room.mode, variant: room.variant, roomId: id, code: room.code, inviteToken: '<inviteToken>', expiresAt: Date.parse(createdAt) + 600000 } },
    lookupRoom: room, createRoomTicket: { ticket: '<ticket>', expiresAt: Date.parse(createdAt) + 20000 },
    readRoomGame: { gameId, roomId: id, mode: room.mode, variant: room.variant, players: { red: { id: 'player-red', nickname }, black: { id: 'player-black', nickname: '棋友小江' } },
      initialBoard: '89abcba98/000000000/0d00000d0/e0e0e0e0e/000000000/000000000/707070707/060000060/000000000/123454321',
      initialHash: '717603e6922979eb', rulesVersion: 1, settings, usedMs: { red: 1200, black: 0 }, step: 1, hash: 'fc996fac7e6a4320',
      moveTimesMs: [1200], aiSteps: [],
      expiresAt: null, outcome: null, record: { format: 'xiangqi-record', version: 1, initialTurn: 'red', turn: 'black', cursor: 1,
        moves: [['red', 1, 7, 4, 7]], annotations: {}, result: '*' } },
    createAdminSession: admin, listAdminUsers: { total: 1, items: [{ id: ownerId, username, nickname, isAdmin: false, sessions: 1, activeBatches: 0 }] },
    resetUserPassword: { revoked: 1 }, listAdminJobs: { total: 1, items: [{ id: taskId, username, kind: 'task', name: queue.name, type: task.taskType,
      status: 'queued', createdAt, completed: null, total: null, version: 1 }] },
    stopAdminJob: { status: 'stopped', affected: 1 }, listAdminEvents: { total: 1, items: [{ id, actor: admin.username, action: 'STOP_TASK',
      target: username, targetId: taskId, affected: 1, createdAt: completedAt }] },
  };
  const capabilities = json(op('getArenaCapabilities').responses[200]);
  const enabled = { ...capabilities.example, scheduler: { operator: false, domains: [] } };
  delete capabilities.example;
  capabilities.examples = {
    guest: { summary: '未登录', value: { ...enabled, authenticated: false } },
    player: { summary: '已登录', value: { ...enabled, authenticated: true, scope: '0'.repeat(64), account: { ...profile, isAdmin: false } } },
    offline: { summary: '服务受限', value: { enabled: false, authenticated: false, acceptNew: false, maxThreads: { cpp: 0, pikafish: 0, js: 0 } } },
  };
  json(op('getAdminSession').responses[200]).examples = {
    guest: { summary: '未登录', value: { authenticated: false } }, signedIn: { summary: '已登录', value: admin },
  };
  for (const [name, { op: operation }] of operations) {
    const body = json(operation.requestBody);
    if (body) body.example ??= requestExamples[name] ?? body.schema.example;
    for (const p of operation.parameters) {
      if (p.in === 'path' || (p.in === 'query' && p.required)) {
        p.example = ({ taskId, executorId, number: 1, through: 17 })[p.name] ?? (p.name === 'id' ?
          ({ stopAdminJob: taskId, resetUserPassword: ownerId, readRoomGame: gameId })[name] : id);
      } else if (p.name === 'limit' && name === 'listGameSteps') p.example = 2;
    }
    for (const [status, reply] of Object.entries(operation.responses)) {
      const media = json(reply);
      if (media && !media.examples && /^2/.test(status)) media.example ??= responses[name];
    }
  }
}
