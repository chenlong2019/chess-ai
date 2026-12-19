import type { ReactNode } from 'react';
import { jobStates, type EventRow, type JobRow, type Operation, type UserRow } from './api';
import { Icon } from './Brand.web';

import { dateTime, auditLabels, canStopJob, effectLabel } from './operations';
function Table({ cols, children }: { cols: string[]; children: ReactNode }) {
  return (
    <table>
      <thead>
        <tr>
          {cols.map((c) => (
            <th scope="col" key={c}>
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}
export function Users({
  items,
  open,
  jobs,
}: {
  items: UserRow[];
  open: (op: Operation) => void;
  jobs: (user: string) => void;
}) {
  return (
    <Table cols={['账号 / 昵称', '角色', '前台会话', '活动批次', '操作']}>
      {items.map((u) => (
        <tr key={u.id}>
          <td>
            <div className="ac-person">
              <span aria-hidden="true" className={'ac-avatar ac-a' + (u.username.codePointAt(0)! % 4)}>
                {Array.from(u.username)[0]?.toUpperCase()}
              </span>
              <div>
                <strong>{u.username}</strong>
                {u.nickname && u.nickname !== u.username && <small>{u.nickname}</small>}
              </div>
            </div>
          </td>
          <td data-label="角色">
            <span className={'ac-role' + (u.isAdmin ? ' ac-privileged' : '')}>
              {u.isAdmin ? '管理员' : '普通用户'}
            </span>
          </td>
          <td data-label="前台会话">{u.sessions}</td>
          <td data-label="活动批次">
            {u.activeBatches ? (
              <button className="ac-text ac-inline" onClick={() => jobs(u.username)}>
                {u.activeBatches} 个批次 <Icon name="chevron" size={14} />
              </button>
            ) : (
              '0'
            )}
          </td>
          <td>
            {u.isAdmin ? (
              <span className="ac-protected">
                <Icon name="lock" size={15} />
                受保护
              </span>
            ) : (
              <button className="ac-small" onClick={() => open({ action: 'reset', user: u })}>
                <Icon name="key" size={16} />
                重置密码
              </button>
            )}
          </td>
        </tr>
      ))}
    </Table>
  );
}
export function Jobs({ items, open }: { items: JobRow[]; open: (op: Operation) => void }) {
  return (
    <Table cols={['任务 / 编号', '所属账号', '状态', '进度 / 类型', '创建时间', '操作']}>
      {items.map((job) => {
        const canStop = canStopJob(job);
        return (
          <tr key={job.kind + job.id}>
            <td>
              <strong>{job.name}</strong>
              <code title={job.id}>
                {job.id.slice(0, 8)}…{job.id.slice(-4)}
              </code>
            </td>
            <td data-label="所属账号">{job.username}</td>
            <td data-label="状态">
              <span className={'ac-status ac-' + job.status}>{jobStates[job.status]}</span>
            </td>
            <td data-label="进度 / 类型">
              {job.kind === 'batch' ? (
                <span className="ac-meter">
                  {job.completed} / {job.total} 局<progress value={job.completed ?? 0} max={job.total ?? 1} />
                </span>
              ) : job.type === 'statistics' ? (
                '数值统计'
              ) : (
                job.type
              )}
            </td>
            <td data-label="创建时间">
              <time>{dateTime.format(new Date(job.createdAt))}</time>
            </td>
            <td>
              {canStop ? (
                <button className="ac-small ac-danger" onClick={() => open({ action: 'stop', job })}>
                  <Icon name="stop" size={15} />
                  {job.kind === 'batch' ? '停止批次' : '停止任务'}
                </button>
              ) : (
                <span className="ac-protected">{job.status === 'stopping' ? '等待确认' : '已结束'}</span>
              )}
            </td>
          </tr>
        );
      })}
    </Table>
  );
}
export function Events({ items }: { items: EventRow[] }) {
  return (
    <Table cols={['操作', '管理员', '对象', '影响范围', '时间']}>
      {items.map((e) => {
        const stopped = e.action.startsWith('STOP_');
        return (
          <tr key={e.id}>
            <td>
              <strong>{auditLabels[e.action] ?? e.action}</strong>
            </td>
            <td data-label="管理员">{e.actor === '[CLI]' ? '系统命令行' : e.actor}</td>
            <td data-label="对象">
              <div>
                {e.target}
                {stopped && (
                  <code title={e.targetId}>
                    {e.targetId.slice(0, 8)}…{e.targetId.slice(-4)}
                  </code>
                )}
              </div>
            </td>
            <td data-label="影响范围">{effectLabel(e)}</td>
            <td>
              <time>{dateTime.format(new Date(e.createdAt))}</time>
            </td>
          </tr>
        );
      })}
    </Table>
  );
}
