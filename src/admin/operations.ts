import { AdminError, adminRequest, type Operation, type Admin, type EventRow, type JobRow } from './api';
export const dateTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
export const auditLabels: Record<string, string> = {
  LOGIN: '登录后台',
  LOGOUT: '退出后台',
  CREATE_ADMIN: '创建管理员',
  GRANT_ADMIN: '授予管理权限',
  REVOKE_ADMIN: '撤销管理权限',
  RESET_ADMIN: '重置管理员密码',
  CHANGE_PASSWORD: '修改本人密码',
  RESET_PASSWORD: '重置用户密码',
  STOP_TASK: '停止计算任务',
  STOP_BATCH: '停止训练批次',
};
export const canStopJob = (job: JobRow) =>
  ['running', 'queued', 'paused'].includes(job.status) || (job.kind === 'batch' && job.status === 'failed');
export const effectLabel = (e: EventRow) =>
  e.action.startsWith('STOP_')
    ? `${e.affected} 个子任务`
    : ['LOGIN', 'LOGOUT', 'CREATE_ADMIN'].includes(e.action)
      ? '本账号'
      : `${e.affected} 个会话失效`;
export function operationTitle(operation: Operation, first: boolean) {
  return operation.action === 'change'
    ? first
      ? '设置管理员新密码'
      : '修改管理员密码'
    : operation.action === 'reset'
      ? '重置用户密码'
      : operation.job.kind === 'batch'
        ? '停止训练批次'
        : '停止计算任务';
}
export async function performOperation(
  admin: Admin,
  operation: Operation,
  key: string,
  {
    currentPassword,
    newPassword,
    confirm,
  }: { currentPassword: string; newPassword: string; confirm: string },
) {
  if (operation.action === 'stop') {
    const { job } = operation;
    const result = await adminRequest<{ status: string }>(`jobs/${job.id}/stop`, {
      admin,
      key,
      body: { kind: job.kind, version: job.version },
    });
    return `${job.name} · ${job.id.slice(0, 8)} ${result.status === 'stopping' ? '已请求停止，正在等待执行器确认' : '已停止'}`;
  }
  if (!newPassword.trim() || newPassword.length < 12 || newPassword.length > 256)
    throw new AdminError(422, '请输入 12–256 个字符的新密码');
  if (newPassword !== confirm) throw new AdminError(422, '两次输入的新密码不一致');
  if (operation.action === 'reset') {
    const { user } = operation;
    const result = await adminRequest<{ revoked: number }>(`users/${user.id}/password`, {
      admin,
      key,
      body: { username: user.username, newPassword },
    });
    return `${user.username} 的密码已重置，已退出 ${result.revoked} 个会话`;
  }
  if (!currentPassword) throw new AdminError(422, '请输入当前密码');
  if (currentPassword === newPassword) throw new AdminError(422, '新密码不能与当前密码相同');
  await adminRequest('password', { admin, body: { currentPassword, newPassword } });
  return '管理员密码已更新，请使用新密码重新登录';
}
