import { load } from 'js-yaml';
import { addExamples } from './api-examples.mjs';

export const sources = new Map([
  ['admin/contracts/arena-v1.openapi.yaml', 'api-arena'],
  ['admin/contracts/scheduler-v1.openapi.json', 'api-scheduler'],
  ['admin/contracts/rooms-v1.openapi.yaml', 'api-rooms'],
  ['admin/contracts/admin-v1.openapi.yaml', 'api-admin'],
]);

// New operations must be reviewed before they become callable from the public reader.
// Each entry records the exact method, route, access level, and endpoint-specific errors.
const groups = {
  账号与会话: {
    getArenaCapabilities: 'GET /capabilities public',
    createSession: 'POST /session public AUTH_REQUIRED ADMIN_PASSWORD_REQUIRED LOGIN_LIMIT',
    deleteSession: 'DELETE /session game',
    registerAccount: 'POST /session/register public USERNAME_TAKEN REGISTER_LIMIT',
    updateAccountProfile: 'PATCH /account/profile game',
    changeAccountPassword: 'POST /account/password game INVALID_PASSWORD ADMIN_PASSWORD',
  },
  云端对弈: {
    listBatches: 'GET /arena/batches game',
    createBatch: 'POST /arena/batches game CONFLICT BATCH_LIMIT THREAD_LIMIT',
    getBatch: 'GET /arena/batches/{batchId} game NOT_FOUND',
    controlBatch: 'POST /arena/batches/{batchId}/actions game NOT_FOUND CONFLICT BATCH_LIMIT',
    listGameSteps: 'GET /arena/batches/{batchId}/games/{number}/steps game NOT_FOUND INCOMPLETE',
  },
  任务与队列: {
    listQueues: 'GET /queues game',
    createQueue: 'POST /queues domain MANAGED_QUEUE QUEUE_LIMIT',
    changeQueue: 'PATCH /queues/{queueId} domain NOT_FOUND MANAGED_QUEUE CONFLICT',
    getQueueSummary: 'GET /queues/{queueId}/summary game NOT_FOUND SCHEDULER_DENIED',
    pauseQueue: 'POST /queues/{queueId}/pause domain NOT_FOUND MANAGED_QUEUE CONFLICT',
    resumeQueue: 'POST /queues/{queueId}/resume domain NOT_FOUND MANAGED_QUEUE CONFLICT',
    stopQueue: 'POST /queues/{queueId}/stop domain NOT_FOUND MANAGED_QUEUE',
    listTasks: 'GET /tasks game NOT_FOUND SCHEDULER_DENIED',
    submitTask: 'POST /tasks domain NOT_FOUND CONFLICT MANAGED_QUEUE QUEUE_FULL UNSUPPORTED_CAPABILITY',
    getTask: 'GET /tasks/{taskId} game NOT_FOUND SCHEDULER_DENIED',
    getAttempts: 'GET /tasks/{taskId}/attempts game NOT_FOUND SCHEDULER_DENIED',
    getEvents: 'GET /tasks/{taskId}/events game NOT_FOUND SCHEDULER_DENIED',
    cancelTask: 'POST /tasks/{taskId}/cancel domain NOT_FOUND MANAGED_QUEUE',
    retryTask: 'POST /tasks/{taskId}/retry domain NOT_FOUND MANAGED_QUEUE CONFLICT QUEUE_FULL',
  },
  资源管理: {
    listWorkers: 'GET /workers operator',
    listExecutors: 'GET /executors operator',
    listInstances: 'GET /executors/{executorId}/instances operator NOT_FOUND',
    enableExecutor: 'POST /executors/{executorId}/enable operator NOT_FOUND',
    disableExecutor: 'POST /executors/{executorId}/disable operator NOT_FOUND',
    getResources: 'GET /resources operator',
  },
  联网房间: {
    getRoomSession: 'GET /rooms/session game BAD_MODE',
    listRooms: 'GET /rooms game BAD_MODE BAD_REQUEST BAD_ROLE RATE_LIMIT',
    createRoom: 'POST /rooms game BAD_MODE BAD_REQUEST BAD_SETTINGS BAD_OVERTIME BAD_COLOR ALREADY_IN_ROOM RATE_LIMIT NO_FREE_CODE',
    lookupRoom: 'POST /rooms/lookup game BAD_REQUEST BAD_CODE BAD_INVITE BAD_MODE ROOM_NOT_FOUND INVITE_EXPIRED RATE_LIMIT',
    createRoomTicket: 'POST /rooms/tickets game BAD_MODE RATE_LIMIT',
    connectRoom: 'GET /rooms/play ticket',
    readRoomGame: 'GET /rooms/games/{id} reader BAD_MODE READ_TOKEN_REQUIRED RECORD_NOT_FOUND',
  },
  管理后台: {
    getAdminSession: 'GET /admin/session public',
    createAdminSession: 'POST /admin/session public ADMIN_LOGIN LOGIN_LIMIT',
    deleteAdminSession: 'DELETE /admin/session admin',
    changeAdminPassword: 'POST /admin/password admin INVALID_PASSWORD NEW_PASSWORD LOGIN_LIMIT',
    listAdminUsers: 'GET /admin/users admin',
    resetUserPassword: 'POST /admin/users/{id}/password admin ADMIN_NOT_FOUND ADMIN_CONFLICT PROTECTED_ACCOUNT ALREADY_APPLIED LOGIN_LIMIT',
    listAdminJobs: 'GET /admin/jobs admin',
    stopAdminJob: 'POST /admin/jobs/{id}/stop admin ADMIN_NOT_FOUND ADMIN_CONFLICT ALREADY_APPLIED NOT_FOUND CONFLICT',
    listAdminEvents: 'GET /admin/events admin',
  },
};

const errors = {
  AUTH_REQUIRED: [401, '请登录游戏账号，或核对账号、密码和当前会话。'],
  ADMIN_PASSWORD_REQUIRED: [401, '请先在管理后台修改初始密码。'],
  LOGIN_LIMIT: [429, '操作过于频繁，请按 Retry-After 指示等待。'],
  REGISTER_LIMIT: [429, '注册过于频繁，请稍后再试。'],
  USERNAME_TAKEN: [409, '用户名已被使用，请更换用户名。'],
  INVALID_PASSWORD: [400, '当前密码不正确。'],
  ADMIN_PASSWORD: [403, '管理员请在管理后台修改密码。'],
  ORIGIN_DENIED: [403, '请核对站点来源与 X-XQ-Client。'],
  INVALID_INPUT: [422, '请检查必填项、参数范围与 JSON 格式。请求体上限为 32 KiB。'],
  UNAVAILABLE: [503, '云端服务或依赖暂不可用，请稍后重试。'],
  NOT_FOUND: [404, '找不到目标资源，请核对 ID 和所属账号。'],
  CONFLICT: [409, '状态、版本或幂等键冲突，请先刷新目标信息。'],
  BATCH_LIMIT: [429, '已有活动批次或队列已满。'],
  THREAD_LIMIT: [422, '新建批次时每个实例的 threads 必须为 1。'],
  INCOMPLETE: [503, '已提交步骤不完整，请携带请求编号反馈。'],
  SCHEDULER_DENIED: [403, '缺少相应的领域权限或全局资源管理权限。'],
  MANAGED_QUEUE: [409, '托管队列须通过所属业务控制。'],
  QUEUE_LIMIT: [429, '活动队列已达上限。'],
  QUEUE_FULL: [429, '队列已满，请等待部分任务完成。'],
  UNSUPPORTED_CAPABILITY: [422, '没有匹配任务类型、能力和版本要求的执行器。'],
  BAD_REQUEST: [400, '请核对房间请求的字段类型和数值范围。'],
  BAD_SETTINGS: [400, '房间设置包含不支持的字段。'],
  BAD_OVERTIME: [400, '加时选项无效或超过每步时限。'],
  BAD_COLOR: [400, '执子颜色无效。'],
  BAD_ROLE: [400, '席位筛选只接受 player 或 spectator，也可省略。'],
  BAD_CODE: [400, '请检查六位房间号，保留前导零。'],
  BAD_INVITE: [400, '邀请信息与房间不匹配。'],
  BAD_MODE: [400, '账号房间使用 online 模式，棋种须为 xiangqi 或 jieqi。'],
  ALREADY_IN_ROOM: [409, '请先退出已有房间。'],
  RATE_LIMIT: [429, '房间请求过于频繁，请稍后再试。'],
  NO_FREE_CODE: [503, '暂时没有可用房间号。'],
  ROOM_NOT_FOUND: [404, '房间不存在或已关闭。'],
  INVITE_EXPIRED: [410, '邀请已过期，请联系房主。'],
  READ_TOKEN_REQUIRED: [403, '缺少本人棋谱读取凭据。'],
  RECORD_NOT_FOUND: [404, '棋谱不存在、已过期或读取凭据不匹配。'],
  ADMIN_REQUIRED: [401, '请重新登录管理后台并核对管理会话。'],
  ADMIN_LOGIN: [401, '账号或密码错误，或账号没有管理员权限。'],
  PASSWORD_REQUIRED: [403, '请先修改管理员初始密码。'],
  NEW_PASSWORD: [422, '新密码不能为空或与原密码相同。'],
  ADMIN_NOT_FOUND: [404, '目标账号或任务不存在。'],
  ADMIN_CONFLICT: [409, '目标状态已变更，请刷新列表后核对。'],
  PROTECTED_ACCOUNT: [403, '不能通过用户列表重置管理员密码。'],
  ALREADY_APPLIED: [409, '该操作已执行，请核对审计记录。'],
};

function describeErrors(op, access, method, extra) {
  if (access === 'ticket') return;
  const codes = new Set(extra);
  if (access === 'admin') {
    codes.add('ADMIN_REQUIRED');
    if (!['changeAdminPassword', 'deleteAdminSession'].includes(op.operationId)) codes.add('PASSWORD_REQUIRED');
  } else if (access !== 'public' && op.operationId !== 'deleteSession') codes.add('AUTH_REQUIRED');
  if (['domain', 'operator'].includes(access)) codes.add('SCHEDULER_DENIED');
  if (method !== 'GET') codes.add('ORIGIN_DENIED');
  if (op.requestBody || op.parameters.some(p => p.in !== 'header')) codes.add('INVALID_INPUT');
  codes.add('UNAVAILABLE');
  for (const code of codes) {
    const [status, message] = errors[code];
    const response = op.responses[status] ??= { description: message,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } };
    (response['x-errors'] ??= {})[code] = message;
  }
  for (const reply of Object.values(op.responses)) {
    const media = reply.content?.['application/json'];
    if (!media || !reply['x-errors']) continue;
    const [code, message] = Object.entries(reply['x-errors'])[0];
    media.example = { code, message, requestId: '4b8b1294-5f88-4335-b9ae-48b88e8e4711' };
  }
}

function resolve(spec, item) {
  if (!item.$ref) return item;
  const match = /^#\/components\/(responses|parameters)\/(\w+)$/.exec(item.$ref);
  const value = match && spec.components[match[1]]?.[match[2]];
  if (!value) throw Error(`接口引用无效：${item.$ref}`);
  return structuredClone(value);
}

function validate(value, components) {
  if (!value || typeof value !== 'object') return;
  if (value.$ref) {
    const match = /^#\/components\/schemas\/(\w+)$/.exec(value.$ref);
    if (!match || !Object.hasOwn(components.schemas, match[1])) throw Error(`未知的模型引用：${value.$ref}`);
  }
  if (value.nullable === true && typeof value.type === 'string') {
    value.type = [value.type, 'null'];
    delete value.nullable;
  }
  for (const child of Object.values(value)) validate(child, components);
}

export async function openapi(readSource) {
  const components = { schemas: {}, securitySchemes: {} };
  const paths = {}, operations = new Map();
  for (const [file, article] of sources) {
    const input = await readSource(file);
    const spec = file.endsWith('.json') ? JSON.parse(input) : load(input);
    if (spec.openapi !== '3.1.0' || spec.servers.length !== 1 || spec.servers[0].url !== '/api/v1') throw Error(`请复核接口版本和地址：${file}`);
    for (const section of Object.keys(components)) {
      for (const [key, value] of Object.entries(spec.components[section])) {
        if (Object.hasOwn(components[section], key)) throw Error(`重复组件：${key}`);
        components[section][key] = value;
      }
    }
    for (const [path, resource] of Object.entries(spec.paths)) {
      for (const [verb, op] of Object.entries(resource)) {
        if (verb === 'parameters') continue;
        if (!op.operationId || operations.has(op.operationId) || resource.servers || op.servers) throw Error(`请复核接口：${verb} ${path}`);
        const params = new Map();
        for (const item of [...resource.parameters ?? [], ...op.parameters ?? []]) {
          const p = resolve(spec, item);
          params.set(`${p.in}:${p.name}`, p);
        }
        if (verb !== 'get') {
          if (!params.has('header:Origin')) params.set('header:Origin', { name: 'Origin', in: 'header', required: true, schema: { type: 'string', format: 'uri' } });
          if (!params.has('header:X-XQ-Client')) params.set('header:X-XQ-Client', { name: 'X-XQ-Client', in: 'header', required: true, schema: { type: 'string', const: 'web' } });
        }
        op.parameters = [...params.values()];
        op.security ??= spec.security;
        for (const [status, value] of Object.entries(op.responses)) op.responses[status] = resolve(spec, value);
        op['x-article'] = article;
        operations.set(op.operationId, { op, verb, path });
      }
    }
  }
  addExamples(operations, JSON.parse(await readSource('admin/contracts/arena-v1.example.json')).snapshot);
  for (const [group, items] of Object.entries(groups)) {
    for (const [name, review] of Object.entries(items)) {
      const [method, route, access, ...extra] = review.split(' ');
      const { op, verb, path } = operations.get(name) ?? {};
      if (!op || verb !== method.toLowerCase() || path !== route || paths[path]?.[verb]) throw Error(`请复核接口：${name}`);
      operations.delete(name);
      op.tags = [group];
      op['x-access'] = access;
      describeErrors(op, access, method, extra);
      (paths[path] ??= {})[verb] = op;
    }
  }
  if (operations.size) throw Error(`请复核新接口：${[...operations.keys()]}`);
  const spec = { openapi: '3.1.0', info: { title: '中国象棋 API', version: '1.0.0',
    description: '文档公开。调试使用当前站点的真实服务和会话。写操作请先核对目标账号与数据。' },
    servers: [{ url: '/api/v1' }], tags: Object.keys(groups).map(name => ({ name })), paths, components };
  validate(spec, components);
  return spec;
}
