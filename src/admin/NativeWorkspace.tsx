import { router } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  RefreshControl,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AppIcon } from '../xiangqi/AppIcon';
import { useAppearance } from '../xiangqi/appearance';
import { jobStates, type Admin, type EventRow, type JobRow, type Section, type UserRow } from './api';
import { auditLabels, canStopJob, dateTime, effectLabel } from './operations';
import { Action, Dialog, Notice, s } from './NativeControls';
import { OperationForm } from './NativeForms';
import { sections, timeLabel, useConsole } from './useConsole';

type ConsoleState = ReturnType<typeof useConsole>;
const kinds: Record<string, string> = { all: '全部类型', batch: '象棋训练', task: '通用计算' };
const states: Record<string, string> = { active: '未结束', all: '全部状态', ...jobStates };
function Filter({
  title,
  items,
  value,
  select,
}: {
  title: string;
  items: Record<string, string>;
  value: string;
  select: (value: string) => void;
}) {
  const c = useAppearance();
  const [opened, show] = useState(false);
  return (
    <View style={s.flex}>
      <Pressable
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${title}，${items[value]}`}
        onPress={() => {
          Keyboard.dismiss();
          show(true);
        }}
        style={({ pressed }) => [
          s.row,
          styles.filter,
          { backgroundColor: c.surface, borderColor: c.separator },
          pressed && s.pressed,
        ]}
      >
        <Text style={[s.label, s.flex, { color: c.text }]}>{items[value]}</Text>
        <View style={{ transform: [{ rotate: '90deg' }] }}>
          <AppIcon name="chevron" size={14} color={c.secondaryText} />
        </View>
      </Pressable>
      {opened && (
        <Dialog dismiss={() => show(false)}>
          <Text accessibilityRole="header" style={[s.title, { color: c.text }]}>
            {title}
          </Text>
          <View>
            {Object.entries(items).map(([key, name]) => (
              <Pressable
                key={key}
                accessibilityRole="radio"
                accessibilityLabel={name}
                accessibilityState={{ checked: key === value }}
                onPress={() => {
                  select(key);
                  show(false);
                }}
                style={({ pressed }) => [
                  styles.choice,
                  s.row,
                  { borderBottomColor: c.separator },
                  pressed && s.pressed,
                ]}
              >
                <Text style={{ color: key === value ? c.accent : c.text, fontSize: 16 }}>{name}</Text>
                {key === value && <AppIcon name="check" color={c.accent} size={20} />}
              </Pressable>
            ))}
          </View>
          <Action label="取消" press={() => show(false)} />
        </Dialog>
      )}
    </View>
  );
}
function Card({ children }: { children: ReactNode }) {
  const c = useAppearance();
  return (
    <View style={[styles.card, { backgroundColor: c.surface, borderColor: c.separator }]}>{children}</View>
  );
}
function User({ row: u, model: m }: { row: UserRow; model: ConsoleState }) {
  const c = useAppearance();
  return (
    <Card>
      <View style={s.inline}>
        <View style={[s.avatar, { backgroundColor: c.tint }]}>
          <Text style={[s.title, { color: c.accent }]}>{Array.from(u.username)[0]?.toUpperCase()}</Text>
        </View>
        <View style={s.flex}>
          <Text selectable style={[s.title, { color: c.text }]}>
            {u.username}
          </Text>
          {!!u.nickname && u.nickname !== u.username && (
            <Text style={[s.copy, { color: c.secondaryText }]}>{u.nickname}</Text>
          )}
        </View>
        <Text style={[s.meta, { color: u.isAdmin ? c.accent : c.secondaryText }]}>
          {u.isAdmin ? '管理员' : '普通用户'}
        </Text>
      </View>
      <View style={[s.row, styles.cardFooter, { borderTopColor: c.separator }]}>
        <View style={[s.flex, { gap: 2 }]}>
          <Text style={[s.meta, { color: c.secondaryText }]}>前台会话 {u.sessions}</Text>
          {u.activeBatches ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`查看 ${u.username} 的任务`}
              style={[s.inline, { minHeight: 44 }]}
              onPress={() => m.navigate('jobs', u.username)}
            >
              <Text style={[s.label, { color: c.accent }]}>{u.activeBatches} 个活动批次</Text>
              <AppIcon name="chevron" size={13} color={c.accent} />
            </Pressable>
          ) : (
            <Text style={[s.meta, { color: c.secondaryText }]}>活动批次 0</Text>
          )}
        </View>
        {u.isAdmin ? (
          <View style={s.inline}>
            <AppIcon name="lock" size={16} color={c.secondaryText} />
            <Text style={[s.copy, { color: c.secondaryText }]}>受保护</Text>
          </View>
        ) : (
          <Action
            label="重置密码"
            icon="lock"
            tone="tint"
            press={() => m.open({ action: 'reset', user: u })}
          />
        )}
      </View>
    </Card>
  );
}
function Job({ job: j, model: m }: { job: JobRow; model: ConsoleState }) {
  const c = useAppearance();
  const tint =
    j.status === 'failed'
      ? c.danger
      : ['running', 'stopping', 'queued'].includes(j.status)
        ? c.accent
        : j.status === 'done'
          ? c.dark
            ? '#72d9a1'
            : '#207741'
          : c.secondaryText;
  const batch = j.kind === 'batch';
  return (
    <Card>
      <View style={s.row}>
        <Text style={[s.title, s.flex, { color: c.text }]}>{j.name}</Text>
        <View style={[s.inline, { gap: 6 }]}>
          <View style={[styles.dot, { backgroundColor: tint }]} />
          <Text style={[s.label, { color: tint }]}>{jobStates[j.status]}</Text>
        </View>
      </View>
      <View style={{ gap: 4 }}>
        <Text style={[s.copy, { color: c.text }]}>
          {j.username} ·{' '}
          {batch
            ? `已完成 ${j.completed ?? 0} / ${j.total ?? 0} 局`
            : j.type === 'statistics'
              ? '数值统计'
              : j.type}
        </Text>
        <Text selectable style={[s.meta, { color: c.secondaryText }]}>
          {j.id}
        </Text>
      </View>
      {batch && (
        <View
          style={[styles.bar, { backgroundColor: c.secondarySurface }]}
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: j.total ?? 1, now: j.completed ?? 0 }}
        >
          <View
            style={{
              height: 5,
              width: `${Math.min(100, (100 * (j.completed ?? 0)) / Math.max(1, j.total ?? 1))}%`,
              backgroundColor: c.accent,
            }}
          />
        </View>
      )}
      <View style={[s.row, styles.cardFooter, { borderTopColor: c.separator }]}>
        <Text style={[s.meta, s.flex, { color: c.secondaryText }]}>
          {dateTime.format(new Date(j.createdAt))}
        </Text>
        {canStopJob(j) ? (
          <Action
            label={batch ? '停止批次' : '停止任务'}
            tone="danger"
            press={() => m.open({ action: 'stop', job: j })}
          />
        ) : j.status === 'stopping' ? (
          <Text style={[s.meta, { color: c.secondaryText }]}>等待确认</Text>
        ) : null}
      </View>
    </Card>
  );
}
function Event({ row: e }: { row: EventRow }) {
  const c = useAppearance();
  return (
    <Card>
      <View style={s.row}>
        <Text style={[s.title, s.flex, { color: c.text }]}>{auditLabels[e.action] ?? e.action}</Text>
        <Text style={[s.meta, { color: c.accent }]}>{effectLabel(e)}</Text>
      </View>
      <View style={{ gap: 3 }}>
        <Text style={[s.copy, { color: c.text }]}>
          {e.actor === '[CLI]' ? '系统命令行' : e.actor} → {e.target}
        </Text>
        {e.action.startsWith('STOP_') && (
          <Text selectable style={[s.meta, { color: c.secondaryText }]}>
            {e.targetId}
          </Text>
        )}
        <Text style={[s.meta, { color: c.secondaryText }]}>{dateTime.format(new Date(e.createdAt))}</Text>
      </View>
    </Card>
  );
}
export function Workspace({
  admin,
  expired,
  logout,
}: {
  admin: Admin;
  expired: (message?: string) => void;
  logout: () => Promise<void>;
}) {
  const c = useAppearance();
  const scroll = useRef<ScrollViewInstance>(null);
  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  const m = useConsole(admin, expired, top, logout);
  const { result, item, section, page, pages, loading } = m;
  const refresh = () => m.refresh((t) => t + 1);
  function go(n: number) {
    m.setPage(n);
    top();
  }
  if (admin.mustChangePassword)
    return (
      <OperationForm
        operation={{ action: 'change' }}
        admin={admin}
        expired={expired}
        dismiss={() => void m.logout()}
        success={m.success}
        logoutError={m.error}
        loggingOut={m.busy}
      />
    );
  return (
    <View style={[s.flex, styles.frame]}>
      <View accessibilityRole="tablist" style={[styles.tabs, { backgroundColor: c.secondarySurface }]}>
        {(Object.keys(sections) as Section[]).map((k) => {
          const on = k === section;
          return (
            <Pressable
              key={k}
              testID={`admin-tab-${k}`}
              accessibilityRole="tab"
              accessibilityLabel={sections[k].name}
              accessibilityState={{ selected: on }}
              onPress={() => {
                Keyboard.dismiss();
                m.navigate(k);
              }}
              style={({ pressed }) => [
                styles.tab,
                on && { backgroundColor: c.surface },
                pressed && s.pressed,
              ]}
            >
              <Text
                style={{
                  color: on ? c.accent : c.secondaryText,
                  fontSize: 15,
                  fontWeight: on ? '700' : '500',
                  textAlign: 'center',
                }}
              >
                {sections[k].name}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <ScrollView
        style={s.flex}
        ref={scroll}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl refreshing={loading && !!result} onRefresh={refresh} tintColor={c.accent} />
        }
      >
        <View style={[s.row, styles.search, { backgroundColor: c.surface, borderColor: c.separator }]}>
          <AppIcon name="search" color={c.secondaryText} size={18} />
          <TextInput
            accessibilityLabel={item.search}
            value={m.search}
            onChangeText={m.setSearch}
            autoCorrect={false}
            autoCapitalize="none"
            maxLength={100}
            returnKeyType="search"
            placeholder={item.search}
            placeholderTextColor={c.secondaryText}
            style={[s.flex, styles.searchInput, { color: c.text }]}
          />
          {!!m.search && <Action label="清除" press={() => m.setSearch('')} />}
        </View>
        {section === 'jobs' && (
          <View style={s.inline}>
            <Filter
              title="任务类型"
              items={kinds}
              value={m.kind}
              select={(v) => {
                m.setKind(v);
                go(1);
              }}
            />
            <Filter
              title="任务状态"
              items={states}
              value={m.state}
              select={(v) => {
                m.setFilter(v);
                go(1);
              }}
            />
          </View>
        )}
        <View style={s.row}>
          <Text accessibilityLiveRegion="polite" style={[s.meta, s.flex, { color: c.secondaryText }]}>
            {result
              ? `共 ${result.total} 条${section === 'jobs' ? ' · 每 5 秒刷新' : m.last ? ' · ' + timeLabel(m.last) + ' 更新' : ''}`
              : loading
                ? '正在加载…'
                : '加载失败'}
          </Text>
          <Action label="刷新" press={refresh} disabled={loading} />
        </View>
        <Notice>{m.notice}</Notice>
        <Notice error>{m.error}</Notice>
        {result?.items.length ? (
          result.items.map((row) =>
            section === 'users' ? (
              <User key={row.id} row={row as UserRow} model={m} />
            ) : section === 'jobs' ? (
              <Job key={row.id} job={row as JobRow} model={m} />
            ) : (
              <Event key={row.id} row={row as EventRow} />
            ),
          )
        ) : (
          <View style={styles.empty}>
            {loading ? (
              <ActivityIndicator color={c.accent} />
            ) : (
              <>
                <AppIcon name={item.icon} size={30} color={c.secondaryText} />
                <Text style={[s.copy, { color: c.secondaryText }]}>
                  {m.error ? '列表加载失败' : item.empty}
                </Text>
                {m.error ? (
                  <Action label="重试" press={refresh} />
                ) : m.q || m.kind !== 'all' || m.state !== 'active' ? (
                  <Action label="清除筛选" press={() => m.navigate(section)} />
                ) : section === 'jobs' ? (
                  <Action label="查看全部任务" press={() => m.setFilter('all')} />
                ) : null}
              </>
            )}
          </View>
        )}
        {pages > 1 && (
          <View style={s.row}>
            <Action label="上一页" disabled={loading || page <= 1} icon="back" press={() => go(page - 1)} />
            <Text style={[s.copy, { color: c.secondaryText }]}>
              {page} / {pages}
            </Text>
            <Action label="下一页" disabled={loading || page >= pages} press={() => go(page + 1)} />
          </View>
        )}
        <Action label="文档中心" icon="book" disabled={m.busy} press={() => router.push('/docs')} />
      </ScrollView>
      <View style={[s.row, styles.account, { borderTopColor: c.separator }]}>
        <View style={s.flex}>
          <Text numberOfLines={1} style={[s.label, { color: c.text }]}>
            {admin.username}
          </Text>
          <Text style={[s.meta, { color: c.secondaryText }]}>
            {timeLabel(new Date(admin.expiresAt))} 到期
          </Text>
        </View>
        <Action label="修改密码" disabled={m.busy} press={() => m.open({ action: 'change' })} />
        <Action label="退出登录" busy={m.busy} press={() => void m.logout()} />
      </View>
      {m.operation && (
        <OperationForm
          admin={admin}
          operation={m.operation}
          expired={expired}
          dismiss={() => m.open(null)}
          success={m.success}
        />
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  frame: { width: '100%', maxWidth: 760, alignSelf: 'center' },
  tabs: { flexDirection: 'row', gap: 3, padding: 3, marginHorizontal: 14, marginTop: 12, borderRadius: 13 },
  tab: {
    flex: 1,
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 10,
    padding: 4,
  },
  scroll: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 22, gap: 10 },
  search: { paddingLeft: 13, paddingRight: 5, borderRadius: 13, borderWidth: StyleSheet.hairlineWidth },
  searchInput: { minHeight: 46, fontSize: 16, paddingVertical: 9, paddingRight: 4 },
  filter: { minHeight: 46, paddingHorizontal: 12, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12 },
  choice: {
    minHeight: 48,
    paddingHorizontal: 4,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  card: { padding: 15, gap: 12, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  cardFooter: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 },
  empty: { alignItems: 'center', justifyContent: 'center', padding: 20, gap: 10, minHeight: 158 },
  account: {
    minHeight: 62,
    paddingVertical: 8,
    paddingLeft: 16,
    paddingRight: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 0,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  bar: { height: 5, borderRadius: 3, overflow: 'hidden' },
});
