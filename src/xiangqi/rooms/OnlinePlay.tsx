/**
 * 联网对弈：大厅与房间在同一个界面里切换。
 *
 * 会话（RoomSession）必须和界面同生共死，跨路由传 session 反而更容易丢连接，
 * 所以这里用 snapshot.stage 决定渲染大厅还是房间。
 */
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, FlatList, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View,
} from 'react-native';
import { AppIcon } from '../AppIcon';
import { useAppearance, type AppAppearance } from '../appearance';
import { copyText } from '../clipboard';
import { BoardWorkspace } from '../render/BoardWorkspace';
import { CheckNotice } from '../render/CheckNotice';
import { Sheet } from '../render/Sheet';
import { SoundEffectsContext, useGameAudio } from '../useGameAudio';
import { useWindowLayout } from '../windowLayout';
import { namedMove } from '../studyInput';
import { RoomBoardView } from './RoomBoardView';
import { JieqiRoomBoardView } from '../../jieqi/RoomBoard';
import { ReviewPlayer } from '../../jieqi/ReviewPlayer';
import { RoomReplay } from '../../jieqi/ReviewScreen';
import { moveLabel } from '../../jieqi/labels';
import { saveJieqiArchive } from '../../jieqi/archive';
import type { Move as JieqiMove } from '../../../modules/jieqi-engine/rules';
import { useRoomAI } from './useRoomAI';
import {
  defaultRoomAIPreference, normalizeRoomAIPreference, readRoomAIPreference, roomAIChoices, roomAIOnline,
  roomAITimeOptions, saveRoomAIPreference, type RoomAIPreference,
} from './roomAI';
import {
  defaultSettings, errorText, overtimeOptions, reasonText, resultText, roomDestination, settingsSummary, type Color, type Role,
  type LookupView, type RoomPage, type RoomSettings, type RoomVariant,
} from './protocol';
import {
  saveOnlineRecord, useNow, useRoomSession, useRoomsService,
} from './useRoom';
import { clockLeft, formatClock, formatElapsed, type RoomSession, type RoomSnapshot } from './session';
import type { RoomsService } from './service';

const roomEmojis = ['😀', '😂', '🤔', '😅', '😎', '🥳', '😭', '😤', '👍', '👏', '🙏', '🤝', '❤️', '🔥', '🎉', '🏆'];

export function OnlinePlay({ lan = false, variant = 'xiangqi' }: { lan?: boolean; variant?: RoomVariant }) {
  const rooms = useRoomsService(lan, variant);
  return <RoomScreen key={`${variant}-${rooms.origin}`} rooms={rooms} lan={lan}/>;
}

function RoomScreen({ rooms, lan }: { rooms: ReturnType<typeof useRoomsService>; lan: boolean }) {
  const colors = useAppearance();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const params = useLocalSearchParams<{ roomId?: string; code?: string; invite?: string; mode?: string }>();
  const { session, snapshot } = useRoomSession(rooms.status === 'ready' ? rooms.service : null, rooms.guest);
  const joined = useRef(false);
  const seat = snapshot.recoverable;
  const [settings, setSettings] = useState<RoomSettings>(defaultSettings);
  const [creating, setCreating] = useState(false);
  const [pendingPoll, setPendingPoll] = useState<{ roomId: string; count: number } | null>(null);
  const [code, setCode] = useState(typeof params.code === 'string' ? params.code : '');
  const [lookup, setLookup] = useState<Awaited<ReturnType<typeof rooms.service.lookup>> | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [busy, setBusy] = useState('');
  const [savedId, setSavedId] = useState('');
  const [failedSaveId, setFailedSaveId] = useState('');

  const jieqi = rooms.service.variant === 'jieqi';
  const destination = roomDestination(params, lan, rooms.service.variant);
  const loginRequired = !lan && (rooms.error === 'AUTH_REQUIRED' || snapshot.error === 'AUTH_REQUIRED' || lookupError === 'AUTH_REQUIRED');
  useEffect(() => {
    if (loginRequired) router.replace(`/login?next=${encodeURIComponent(destination)}` as never);
  }, [destination, loginRequired]);

  // 邀请链接/房间号直达：查一次房间，按剩余席位直接申请。
  useEffect(() => {
    const roomId = params.roomId;
    const invite = params.invite;
    const inviteCode = typeof params.code === 'string' ? params.code.replace(/\D/g, '') : '';
    if (!session || joined.current || rooms.status !== 'ready' || !rooms.guest) return;
    if (!roomId && inviteCode.length !== 6) return;
    joined.current = true;
    const current = rooms.guest.seat;
    if (current) {
      if (roomId ? current.roomId === roomId : current.code === inviteCode) void session.resume(current);
      return;
    }
    void (async () => {
      setBusy('join');
      try {
        // 带邀请令牌按 roomId 查，只有房间号时按号查。
        const found = roomId && invite
          ? await rooms.service.lookup({ roomId, invite, code: inviteCode || undefined })
          : await rooms.service.lookup({ code: inviteCode });
        await session.join(found, found.playerSlots > 0 ? 'player' : 'spectator');
      } catch (error) {
        setLookupError((error as { code?: string }).code ?? 'NETWORK');
      } finally { setBusy(''); }
    })();
  }, [session, params.roomId, params.invite, params.code, rooms]);

  // 切后台挂起连接，回来再 RESUME，别把前后台切换当成掉线。
  useEffect(() => {
    if (!session) return;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') session.reconnect();
      else session.background();
    });
    return () => subscription.remove();
  }, [session]);

  const me = snapshot.me?.id ?? '';
  const archived = snapshot.archive;

  useEffect(() => {
    let active = true;
    if (archived) {
      const save = archived.variant === 'jieqi' ? saveJieqiArchive(archived, me) : saveOnlineRecord(archived, me);
      void save.then(() => { if (active) setSavedId(archived.gameId); })
        .catch(() => { if (active) setFailedSaveId(archived.gameId); });
    }
    return () => { active = false; };
  }, [archived, me]);

  async function find() {
    if (rooms.status !== 'ready' || !rooms.guest) { setLookupError('NO_SERVICE'); return; }
    setLookupError('');
    setBusy('lookup');
    try {
      const found = await rooms.service.lookup({ code: code.replace(/\D/g, '') });
      setLookup(found);
    } catch (error) {
      setLookup(null);
      setLookupError((error as { code?: string }).code ?? 'NETWORK');
    } finally { setBusy(''); }
  }

  async function enter(role: Role, room = lookup) {
    if (!session || !room || busy || seat) return;
    setBusy('join');
    setLookup(null);
    setCode('');
    await session.join(room, role);
    setBusy('');
  }

  async function create() {
    if (!session) return;
    setBusy('create');
    await session.create(settings);
    setCreating(false);
    setBusy('');
  }

  const stage = snapshot.stage;
  const inRoom = stage === 'room' || stage === 'pending';
  const seatRoomId = seat?.roomId;
  const watchApplications = !inRoom && !!seat?.invite && rooms.service.supportsApplicationWatch;
  const pendingApplications = watchApplications && snapshot.connection === 'online' ? snapshot.applications.length
    : seatRoomId && pendingPoll?.roomId === seatRoomId
    ? pendingPoll.count : seat?.pendingApplications ?? 0;
  const canFind = !!session && !busy && !seat && code.length === 6;

  useEffect(() => {
    if (watchApplications) {
      session?.watchApplications();
      return;
    }
    // Older account servers can report a pending count but cannot stream requests in the lobby.
    if (lan || inRoom || !seatRoomId || !seat?.invite || !rooms.guest) return;
    let cancelled = false;
    const check = async () => {
      try {
        const current = await rooms.service.identity();
        if (cancelled) return;
        setPendingPoll({ roomId: seatRoomId, count: current.seat?.roomId === seatRoomId ? current.seat.pendingApplications ?? 0 : 0 });
      } catch (error) {
        if (!cancelled && (error as { code?: string }).code === 'AUTH_REQUIRED') setLookupError('AUTH_REQUIRED');
      }
    };
    void check();
    const timer = setInterval(() => void check(), 3000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [inRoom, lan, rooms.guest, rooms.service, seatRoomId, seat?.invite, session, watchApplications]);

  return <View style={styles.root}>
    {!inRoom && <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.iconButton}
          onPress={() => (router.canGoBack() ? router.back() : router.replace(jieqi ? '/jieqi' : '/'))}>
          <AppIcon name="back" color={colors.accent} size={20}/>
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>{jieqi ? '揭棋 · 联网对弈' : lan ? '局域网对弈' : '联网对弈'}</Text>
        <View style={styles.iconButton}/>
      </View>

      <ServiceBar styles={styles} colors={colors} rooms={rooms}/>

      {!!seat && <Pressable accessibilityRole="button" style={[styles.card, styles.resumeCard,
        pendingApplications > 0 && { borderColor: colors.accent, borderWidth: 1 }]} onPress={() => {
        if (!session) return;
        joined.current = true;
        void session.resume(seat);
      }}>
        <AppIcon name="history" color={colors.accent}/>
        <View style={styles.flex}>
          <Text style={styles.cardTitle}>回到房间 {seat.code}</Text>
          <Text style={styles.muted}>{watchApplications ? '房主席位已保留' : seat.invite
            ? pendingApplications > 0 ? `有 ${pendingApplications} 条入房申请，进入房间处理` : '进入房间处理入房申请和对局'
            : '恢复原来的席位和局面'}</Text>
        </View>
        {!watchApplications && pendingApplications > 0 && <Text style={[styles.badge, { color: colors.accent, backgroundColor: colors.tint }]}>
          待处理 {pendingApplications}
        </Text>}
        <AppIcon name="chevron" color={colors.secondaryText} size={16}/>
      </Pressable>}

      {watchApplications && <ApplicationList styles={styles} snapshot={snapshot} session={session} lobby/>}
      {!!snapshot.notice && <Banner styles={styles} tone="info" text={snapshot.notice} onClose={() => session?.dismissNotice()}/>}
      {!!snapshot.error && <Banner styles={styles} tone="error" text={errorText(snapshot.error)} onClose={() => session?.dismissError()}/>}

      <View style={styles.card}>
        <Text style={styles.sectionLabel}>加入房间</Text>
        <View style={styles.row}>
          <TextInput value={code} onChangeText={value => { setLookup(null); setLookupError(''); setCode(value.replace(/\D/g, '').slice(0, 6)); }}
            placeholder="6 位房间号" placeholderTextColor={colors.secondaryText} keyboardType="number-pad"
            style={styles.input} accessibilityLabel="房间号" onSubmitEditing={() => { if (canFind) void find(); }}/>
          <Pressable accessibilityRole="button" disabled={!canFind}
            onPress={() => void find()} style={[styles.smallButton, !canFind && styles.disabled]}>
            <Text style={styles.smallButtonText}>查询</Text>
          </Pressable>
        </View>
        {!!lookupError && <Text accessibilityRole="alert" style={styles.error}>{errorText(lookupError)}</Text>}
        {!!lookup && <RoomSummary styles={styles} room={lookup} disabled={!!busy} enter={enter}/>}
      </View>

      <Pressable accessibilityRole="button" disabled={!session || !!busy || !!seat} onPress={() => setCreating(true)}
        style={[styles.card, styles.createCard, (!session || !!busy || !!seat) && styles.disabled]}>
        <View style={styles.row}>
          <View style={styles.createIcon}><AppIcon name="users" color={colors.onAccent}/></View>
          <View style={styles.flex}>
            <Text style={styles.cardTitle}>创建房间</Text>
            <Text style={styles.muted}>{settingsSummary(settings)}</Text>
          </View>
          <AppIcon name="chevron" color={colors.secondaryText} size={16}/>
        </View>
      </Pressable>

      {session && !seat && !code && (rooms.service.supportsLobby
        ? <RoomDirectory styles={styles} colors={colors} service={rooms.service} busy={!!busy} enter={enter} onAuthError={setLookupError}/>
        : <View style={styles.card}>
          <View style={styles.row}>
            <Text accessibilityRole="header" style={[styles.cardTitle, styles.flex]}>房间列表</Text>
            <Pressable accessibilityRole="button" disabled={!!busy} style={[styles.iconButtonWide, !!busy && styles.disabled]}
              onPress={() => void rooms.connect()}><Text style={styles.smallButtonText}>重新检测</Text></Pressable>
          </View>
          <Text style={styles.muted}>当前服务版本较旧，仍可按房间号加入。服务升级后，点「重新检测」即可查看房间列表并使用 AI 测试。</Text>
        </View>)}
    </ScrollView>}

    {inRoom && <RoomView styles={styles} colors={colors} snapshot={snapshot} session={session}
      saved={!!archived && savedId === archived.gameId} saveFailed={!!archived && failedSaveId === archived.gameId}/>}

    <Sheet visible={creating} onClose={() => setCreating(false)}>
      <ScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled">
        <View style={styles.row}>
          <Text accessibilityRole="header" style={[styles.sheetTitle, styles.flex]}>创建房间</Text>
          <Pressable accessibilityRole="button" style={styles.iconButtonWide} onPress={() => setCreating(false)}>
            <Text style={styles.smallButtonText}>关闭</Text>
          </Pressable>
        </View>
        <Segmented styles={styles} colors={colors} label="总用时（分钟）" value={settings.totalMinutes}
          options={[5, 10, 15, 30, 60]} onChange={totalMinutes => setSettings(current => ({ ...current, totalMinutes }))}/>
        <Segmented styles={styles} colors={colors} label="每手时限（秒）" value={settings.stepSeconds}
          options={[30, 60, 120, 180]} onChange={stepSeconds => setSettings(current => ({
            ...current, stepSeconds, overtimeSeconds: Math.min(current.overtimeSeconds, stepSeconds),
          }))}/>
        <Segmented styles={styles} colors={colors} label="每手加时（秒）" value={settings.overtimeSeconds}
          options={overtimeOptions.filter(value => value <= settings.stepSeconds)}
          onChange={overtimeSeconds => setSettings(current => ({ ...current, overtimeSeconds }))}/>
        <Segmented styles={styles} colors={colors} label="房主执子" value={settings.hostColor}
          options={['random', 'red', 'black'] as const} labels={['随机', '红方', '黑方']}
          onChange={hostColor => setSettings(current => ({ ...current, hostColor }))}/>
        <Toggle styles={styles} colors={colors} label="允许观战" value={settings.allowSpectators}
          onChange={allowSpectators => setSettings(current => ({ ...current, allowSpectators }))}/>
        <Toggle styles={styles} colors={colors} label="允许聊天" value={settings.chatEnabled}
          onChange={chatEnabled => setSettings(current => ({ ...current, chatEnabled }))}/>
        {rooms.service.supportsLobby && <>
          <Toggle styles={styles} colors={colors} label="在房间列表中显示" value={settings.listed}
            onChange={listed => setSettings(current => ({ ...current, listed }))}/>
          <Toggle styles={styles} colors={colors} label="允许 AI 测试" value={settings.allowAI}
            onChange={allowAI => setSettings(current => ({ ...current, allowAI }))}/>
          <Text style={styles.hint}>{settings.listed ? '其他棋友可查看房号和房主昵称，入房需你同意。' : '仅通过房间号或邀请链接申请加入。'}
            {settings.allowAI ? jieqi ? '双方均可使用揭棋 AI，AI 只使用当前棋手可见的信息。' : '双方均可使用 AI 代走或托管。' : ''}</Text>
        </>}
        <Pressable accessibilityRole="button" disabled={busy === 'create'} onPress={() => void create()}
          style={[styles.primary, busy === 'create' && styles.disabled]}>
          {busy === 'create' ? <ActivityIndicator color={colors.onAccent}/> : <Text style={styles.primaryText}>创建并进入</Text>}
        </Pressable>
        {!!snapshot.error && <Text accessibilityRole="alert" style={styles.error}>{errorText(snapshot.error)}</Text>}
      </ScrollView>
    </Sheet>
  </View>;
}

type EnterRoom = (role: Role, room: LookupView) => Promise<void>;

function ApplicationList({ styles, snapshot, session, lobby = false }: {
  styles: Styles; snapshot: RoomSnapshot; session: RoomSession | null; lobby?: boolean;
}) {
  const [handling, setHandling] = useState('');
  const online = snapshot.connection === 'online';
  const disabled = !session || !online || !!handling;
  async function review(id: string, accept: boolean) {
    if (disabled) return;
    setHandling(id);
    try { await session?.approve(id, accept); }
    finally { setHandling(''); }
  }
  return <View style={styles.card}>
    <View style={styles.row}>
      <Text accessibilityRole="header" style={[styles.cardTitle, styles.flex]}>{lobby ? '入房申请' : '待处理的申请'}</Text>
      {online && <Text accessibilityLiveRegion="polite" style={styles.badge}>待处理 {snapshot.applications.length}</Text>}
    </View>
    {!online && lobby && (snapshot.connection === 'idle'
      ? <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => session?.watchApplications()}>
        <Text style={styles.smallButtonText}>重新连接申请列表</Text>
      </Pressable>
      : <Text style={styles.muted}>正在同步入房申请…</Text>)}
    {online && !snapshot.applications.length && <Text style={styles.muted}>暂无待处理申请</Text>}
    {snapshot.applications.map(item => <View key={item.applicationId} style={styles.row}>
      <Text style={[styles.flex, styles.body]}>{item.nickname} 申请{item.role === 'player' ? '执子' : '观战'}</Text>
      <Pressable accessibilityRole="button" disabled={disabled} style={[styles.smallButton, disabled && styles.disabled]}
        onPress={() => void review(item.applicationId, true)}>
        <Text style={styles.smallButtonText}>同意</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={disabled} style={[styles.smallButton, styles.ghost, disabled && styles.disabled]}
        onPress={() => void review(item.applicationId, false)}>
        <Text style={styles.smallButtonText}>拒绝</Text>
      </Pressable>
    </View>)}
  </View>;
}

function RoomSummary({ styles, room, disabled, enter }: {
  styles: Styles; room: LookupView; disabled: boolean; enter: EnterRoom;
}) {
  const phase = room.phase === 'waiting' ? room.playerSlots ? '等待对手' : '等待开局'
    : room.phase === 'paused' ? '暂停中' : room.phase === 'finished' ? '已结束' : '对弈中';
  return <View style={styles.lookup}>
    <View style={styles.row}>
      <Text style={styles.cardTitle}>房间 {room.code}</Text>
      <Text style={styles.badge}>{phase}</Text>
    </View>
    <Text style={styles.body}>房主 {room.host}</Text>
    <Text style={styles.muted}>{settingsSummary(room.settings)}</Text>
    <View style={styles.row}>
      {room.playerSlots > 0 && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} disabled={disabled}
        onPress={() => void enter('player', room)}><Text style={styles.smallButtonText}>申请执子</Text></Pressable>}
      {room.spectatorSlots > 0 && <Pressable accessibilityRole="button" accessibilityLabel="申请观战" disabled={disabled}
        style={[styles.smallButton, styles.grow, styles.ghost]} onPress={() => void enter('spectator', room)}>
        <Text style={styles.smallButtonText}>申请观战 · 余 {room.spectatorSlots} 席</Text></Pressable>}
      {!room.playerSlots && !room.spectatorSlots && <Text style={styles.muted}>暂无可申请的席位</Text>}
    </View>
  </View>;
}

function RoomDirectory({ styles, colors, service, busy, enter, onAuthError }: {
  styles: Styles; colors: AppAppearance; service: RoomsService; busy: boolean; enter: EnterRoom; onAuthError: (code: string) => void;
}) {
  const [query, setQuery] = useState<{ role: Role | 'all'; offset: number }>({ role: 'all', offset: 0 });
  const [result, setResult] = useState<{ query: typeof query; page?: RoomPage; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void service.list(query.role === 'all' ? undefined : query.role, query.offset, signal).then(page => {
      if (signal.aborted) return;
      if (query.offset && !page.items.length) setQuery({ ...query, offset: 0 });
      else setResult({ query, page });
    }).catch(error => {
      if (signal.aborted) return;
      if (error.code === 'AUTH_REQUIRED') onAuthError(error.code);
      setResult({ query, error: error.code ?? 'NETWORK' });
    });
    return () => controller.abort();
  }, [service, query, onAuthError]);
  const loading = result?.query !== query;
  const page = !loading && result?.page;
  return <View style={styles.card}>
    <View style={styles.row}>
      <Text accessibilityRole="header" style={[styles.cardTitle, styles.flex]}>房间列表{page ? ` · ${page.total}` : ''}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="刷新房间列表" disabled={loading} style={styles.iconButtonWide}
        onPress={() => setQuery({ ...query, offset: 0 })}><Text style={styles.smallButtonText}>刷新</Text></Pressable>
    </View>
    <Segmented styles={styles} colors={colors} value={query.role} options={['all', 'player', 'spectator'] as const}
      labels={['全部', '可执子', '可观战']} onChange={role => setQuery({ role, offset: 0 })}/>
    {loading ? <ActivityIndicator color={colors.accent}/> : result?.error ? <Text accessibilityRole="alert" style={styles.error}>
      {errorText(result.error)}</Text> : null}
    {page && !page.items.length && <Text style={styles.muted}>暂无符合条件的公开房间</Text>}
    {page && page.items.map(room => <RoomSummary key={room.roomId} styles={styles} room={room} disabled={busy} enter={enter}/>)}
    {page && page.total > page.limit && <View style={styles.row}>
      <Pressable accessibilityRole="button" disabled={!page.offset} style={[styles.smallButton, !page.offset && styles.disabled]}
        onPress={() => setQuery({ ...query, offset: Math.max(0, page.offset - page.limit) })}><Text style={styles.smallButtonText}>上一页</Text></Pressable>
      <Text style={styles.muted}>{page.offset / page.limit + 1} / {Math.ceil(page.total / page.limit)}</Text>
      <Pressable accessibilityRole="button" disabled={page.offset + page.limit >= page.total}
        style={[styles.smallButton, page.offset + page.limit >= page.total && styles.disabled]}
        onPress={() => setQuery({ ...query, offset: page.offset + page.limit })}><Text style={styles.smallButtonText}>下一页</Text></Pressable>
    </View>}
  </View>;
}

// ------------------------------------------------------------------ 房间

type RoomPopup = 'times' | 'chat' | 'menu' | 'leave' | 'dissolve';

function RoomView({ styles, colors, snapshot, session, saved, saveFailed }: {
  styles: Styles; colors: AppAppearance; snapshot: RoomSnapshot; session: RoomSession | null; saved: boolean; saveFailed: boolean;
}) {
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  const layout = useWindowLayout();
  const availableWidth = layout.split ? layout.railWidth : layout.width;
  const [popup, setPopup] = useState<{ name: RoomPopup; key: string } | null>(null);
  const [flipped, setFlipped] = useState<boolean | null>(null);
  const [draft, setDraft] = useState('');
  const [showEmoji, setShowEmoji] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dismissedId, setDismissedId] = useState('');
  const [reviewKey, setReviewKey] = useState('');
  const [completed, setCompleted] = useState<RoomSnapshot['feedback']>(null);
  const [aiPreference, setAiPreference] = useState<RoomAIPreference>(defaultRoomAIPreference);
  const { game, board, feedback, settings, applications: ask, aiMode } = snapshot;
  const jieqi = board.variant === 'jieqi';
  const liveReview = jieqi && !!game && game.phase !== 'finished';
  const reviewInHeader = liveReview && availableWidth >= 310;
  const compact = availableWidth < (jieqi ? 370 : 320);
  const inlineAI = jieqi && settings.allowAI && availableWidth < (reviewInHeader ? 435 : 370);
  const rowHeight = layout.height < 660 ? 30 : layout.split ? 44 : 36;
  const [landed, setLanded] = useState<JieqiMove | null>(null);
  const closeReview = useCallback(() => {
    // Returning to a running clock should allow an immediate move, even after an opponent's reply.
    setLanded(feedback?.motion ?? null);
    setReviewKey('');
  }, [feedback]);
  const motion = feedback?.motion && feedback.motion !== landed ? feedback.motion : null;
  const viewFlipped = flipped ?? snapshot.side === 'black';
  const notice = !motion && feedback?.label;
  const noticeComplete = useCallback(() => setCompleted(feedback), [feedback]);
  const animatingEnd = (!!motion && game?.phase === 'finished') || (!!notice && notice !== '将军' && feedback !== completed);
  const resultVisible = game?.phase === 'finished' && !animatingEnd && dismissedId !== game.gameId;
  // Don't reopen a sheet from a previous round or before checkmate when the result closes.
  const popupKey = `${game?.gameId ?? ''}-${game?.phase === 'finished'}`;
  const openPopup = (name: RoomPopup) => setPopup({ name, key: popupKey });
  const visiblePopup = animatingEnd ? null : resultVisible ? 'result' : popup?.key === popupKey ? popup.name : null;
  function closePopup() {
    if (resultVisible) setDismissedId(game?.gameId ?? '');
    setPopup(null);
  }
  const defaultSound = useContext(SoundEffectsContext);
  const [sound, setSound] = useState(defaultSound);
  useGameAudio(false, sound, motion && feedback?.label ? undefined : feedback ?? undefined, notice === '绝杀');
  const thinking = useRoomAI(session, snapshot, aiPreference);
  const canStepAI = aiMode === 'once' || (!!session?.myTurn && aiMode !== 'auto');
  const outcome = game?.outcome;
  const resultLabel = outcome ? resultText(outcome, snapshot.side ?? undefined) : '对局结束';
  const resultTone = !outcome || outcome.result === '*' ? 'neutral'
    : outcome.result === '1/2-1/2' ? 'draw'
      : snapshot.side ? (resultLabel === '胜' ? 'win' : 'loss') : 'win';
  const resultColor = resultTone === 'win' ? colors.switchOn : resultTone === 'loss' ? colors.danger : colors.accent;
  const resultBackdrop = resultTone === 'win' ? colors.tint : colors.secondarySurface;
  const resultIcon = resultTone === 'win' ? 'trophy' : resultTone === 'loss' ? 'flag'
    : resultTone === 'draw' ? 'users' : 'info';
  const rematching = snapshot.members.some(member => member.id === snapshot.memberId && member.rematch);

  useEffect(() => {
    if (jieqi) return;
    let active = true;
    void readRoomAIPreference().then(value => { if (active) setAiPreference(value); });
    return () => { active = false; };
  }, [jieqi]);

  function chooseAI(change: Partial<RoomAIPreference>) {
    setAiPreference(current => {
      const next = normalizeRoomAIPreference({ ...current, ...change });
      void saveRoomAIPreference(next);
      return next;
    });
  }

  function addEmoji(emoji: string) {
    setDraft(current => current.length + emoji.length <= 100 ? current + emoji : current);
  }

  function submit() {
    const body = draft.trim();
    if (!body || !session) return;
    setDraft('');
    void session.send(body);
  }

  const title = `${jieqi ? '揭棋 ' : ''}房间 ${snapshot.code || ''}`;
  const starting = snapshot.phase === 'starting' || snapshot.phase === 'countdown';
  const waiting = snapshot.phase === 'idle' && snapshot.connection === 'online';
  const canStart = snapshot.members.filter(member => member.role === 'player' && member.ready && member.connected).length === 2;
  const playing = game?.phase === 'playing' && snapshot.connection === 'online';
  function review() {
    closePopup();
    setReviewKey(popupKey);
  }
  // Keep the same seat and socket. Finishing or starting a new game always exits live review.
  if (jieqi && game && reviewKey === popupKey) {
    return <View style={styles.root}>
      <Stack.Screen options={{ gestureEnabled: false }}/>
      {game.phase === 'finished' ? <RoomReplay key={game.gameId} me={snapshot.me?.id ?? ''} sound={sound} onBack={closeReview}
        archive={snapshot.archive?.variant === 'jieqi' && snapshot.archive.gameId === game.gameId ? snapshot.archive : undefined}
        error={!!snapshot.archiveFailed} retry={() => void session?.fetchArchive()} />
        : <ReviewPlayer room live={{ board, game, receivedAt: snapshot.receivedAt, side: snapshot.side }} sound={sound} onBack={closeReview} />}
    </View>;
  }
  const header = <View style={[styles.roomHeader, compact && styles.compactHeader]}>
    <View style={[styles.header, compact && styles.tightRow]}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.iconButton}
        onPress={() => snapshot.stage === 'pending' ? void session?.leave() : openPopup('leave')}>
        <AppIcon name="back" color={colors.accent} size={20}/>
      </Pressable>
      <View style={styles.flex}>
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.roomTitle, compact && styles.compactTitle]}>{title}</Text>
        <View style={styles.phaseRow}>
          <Text numberOfLines={1} style={[styles.muted, styles.shrink]}>{thinking ? 'AI 思考中' : phaseText(snapshot)}</Text>
          {inlineAI && <Text style={styles.inlineAI} accessibilityLabel="AI 测试">{compact ? 'AI' : 'AI 测试'}</Text>}
        </View>
      </View>
      {settings.allowAI && !inlineAI && <Text style={styles.aiBadge} accessibilityLabel="AI 测试">{compact ? 'AI' : 'AI 测试'}</Text>}
      {reviewInHeader && <Pressable accessibilityRole="button" style={styles.reviewButton} onPress={review}>
        <Text style={styles.smallButtonText}>复盘</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel={sound ? '关闭音效' : '开启音效'}
        style={[styles.iconButton, !sound && styles.disabled]} onPress={() => setSound(!sound)}>
        <AppIcon name="volume" color={colors.accent} size={20}/>
        {!sound && <View style={styles.muteSlash}/>}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="菜单" style={styles.iconButton} onPress={() => openPopup('menu')}>
        <AppIcon name="menu" color={colors.accent} size={20}/>
      </Pressable>
    </View>
    {snapshot.stage === 'room' && <RoomClocks styles={styles} colors={colors} snapshot={snapshot} width={availableWidth}
      onTimes={() => openPopup('times')}/>}
  </View>;
  const panel = <ScrollView style={styles.panel} contentContainerStyle={styles.details} keyboardShouldPersistTaps="handled">
      {!!snapshot.notice && <Banner styles={styles} tone="info" text={snapshot.notice} onClose={() => session?.dismissNotice()}/>}
      {!!snapshot.error && <Banner styles={styles} tone="error" text={errorText(snapshot.error)} onClose={() => session?.dismissError()}/>}
      {snapshot.connection !== 'online' && <Banner styles={styles} tone="warn"
        text={snapshot.connection === 'connecting' ? '正在连接房间' : '正在重连，席位会为你保留'}/>}

      {snapshot.stage === 'pending' && <View style={styles.card}>
        <Text style={styles.cardTitle}>已提交申请</Text>
        <Text style={styles.muted}>等待房主确认，确认后自动进入房间。申请有效期为 60 秒。</Text>
        <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]} onPress={() => void session?.leave()}>
          <Text style={styles.smallButtonText}>取消申请并返回大厅</Text>
        </Pressable>
      </View>}

      {snapshot.stage === 'room' && <>
        {!!ask.length && <ApplicationList styles={styles} snapshot={snapshot} session={session}/>}
        {playing && settings.allowAI && snapshot.role === 'player' && <View style={styles.actions}>
          <Pressable accessibilityRole="button" disabled={!canStepAI}
            style={[styles.smallButton, styles.grow, !canStepAI && styles.disabled]}
            onPress={() => session?.setAI(aiMode === 'once' ? null : 'once')}>
            <Text style={styles.smallButtonText}>{aiMode === 'once' ? '取消代走' : 'AI 走一步'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: aiMode === 'auto' }}
            style={[styles.smallButton, styles.grow, aiMode === 'auto' && styles.aiActive]}
            onPress={() => session?.setAI(aiMode === 'auto' ? null : 'auto')}>
            <Text style={aiMode === 'auto' ? styles.primaryText : styles.smallButtonText}>{aiMode === 'auto' ? '停止托管' : 'AI 托管'}</Text>
          </Pressable>
        </View>}
        <View style={styles.actions}>
          {snapshot.role === 'player' && waiting && <Pressable accessibilityRole="button" style={[styles.primary, styles.grow]}
            onPress={() => void session?.setReady(!ready(snapshot))}>
            <Text style={styles.primaryText}>{ready(snapshot) ? '取消准备' : '准备'}</Text>
          </Pressable>}
          {snapshot.host && waiting && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow, !canStart && styles.disabled]}
            disabled={!canStart}
            onPress={() => void session?.start()}>
            <Text style={styles.smallButtonText}>开始对局</Text>
          </Pressable>}
          {snapshot.role === 'player' && starting && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]}
            onPress={() => void session?.cancelStart()}><Text style={styles.smallButtonText}>取消开局</Text></Pressable>}
          {game?.phase === 'finished' && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]}
            onPress={() => setDismissedId('')}><Text style={styles.smallButtonText}>查看结果</Text></Pressable>}
          {jieqi && game && !reviewInHeader && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={review}>
            <Text style={styles.smallButtonText}>复盘</Text>
          </Pressable>}
          {playing && snapshot.role === 'player' && <>
            <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={() => void session?.offerDraw()}>
              <Text style={styles.smallButtonText}>提和</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={() => void session?.resign()}>
              <Text style={[styles.smallButtonText, { color: colors.danger }]}>认输</Text>
            </Pressable>
          </>}
          <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={() => setFlipped(!viewFlipped)}>
            <Text style={styles.smallButtonText}>{viewFlipped ? '红方在下' : '黑方在下'}</Text>
          </Pressable>
          {snapshot.settings.chatEnabled && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={() => openPopup('chat')}>
            <Text style={styles.smallButtonText}>聊天{unread(snapshot) ? ` · ${unread(snapshot)}` : ''}</Text>
          </Pressable>}
          {snapshot.role === 'spectator' && waiting && snapshot.members.filter(member => member.role === 'player').length < 2 && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]}
            onPress={() => void session?.requestSeat()}>
            <Text style={styles.smallButtonText}>申请执子</Text>
          </Pressable>}
        </View>

        {jieqi && <Text style={styles.hint} accessibilityLiveRegion="polite">
          {board.position.moves.length ? `第 ${board.moves.length} 手 · ${moveLabel(board.position.moves.at(-1)!)}`
            : '暗子按原位走第一步，落子后揭开。被吃的暗子只有吃子方能看见棋种。'}
        </Text>}
        {jieqi && settings.allowAI && snapshot.role === 'player' && <Text style={styles.hint}>揭棋 AI 在服务端按揭子概率计算，每步最多 1000 毫秒，计入本方用时。</Text>}
        {!jieqi && settings.allowAI && snapshot.role === 'player' && <View style={styles.card}>
          <View style={styles.row}>
            <Text accessibilityRole="header" style={[styles.cardTitle, styles.flex]}>AI 引擎</Text>
            <Text style={styles.badge}>{roomAIOnline ? '在线' : '本机'}</Text>
          </View>
          {roomAIChoices.length > 1
            ? <Segmented styles={styles} colors={colors} value={aiPreference.engine}
                options={roomAIChoices.map(choice => choice.value)}
                labels={roomAIChoices.map(choice => choice.label)}
                onChange={engine => chooseAI({ engine })}/>
            : <Text style={styles.body}>{roomAIChoices[0].label}</Text>}
          <Segmented styles={styles} colors={colors} label="每步计算上限（毫秒）" value={aiPreference.timeMs}
            options={roomAITimeOptions} labels={roomAITimeOptions.map(String)}
            onChange={timeMs => chooseAI({ timeMs })}/>
          <Text style={styles.hint}>
            {roomAIOnline ? '由线上 Pikafish 计算，每步不超过 1000 毫秒。'
              : `由本机 ${roomAIChoices.find(choice => choice.value === aiPreference.engine)?.label ?? ''} 计算，每步不超过 1000 毫秒。`}
          </Text>
        </View>}

        {snapshot.role === 'player' && !!game?.drawOffer && game.drawOffer.side !== snapshot.side && game.phase === 'playing' && <View style={styles.card}>
          <Text style={styles.cardTitle}>对手提和</Text>
          <Text style={styles.muted}>剩余 {Math.ceil((game.drawOffer.leftMs ?? 0) / 1000)} 秒，超时视为拒绝</Text>
          <View style={styles.row}>
            <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => void session?.answerDraw(true)}>
              <Text style={styles.smallButtonText}>接受和棋</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]} onPress={() => void session?.answerDraw(false)}>
              <Text style={styles.smallButtonText}>继续对局</Text>
            </Pressable>
          </View>
        </View>}

        <Members styles={styles} colors={colors} snapshot={snapshot} session={session}/>
        {waiting && <Text style={styles.hint}>{settings.listed ? '房间已在大厅展示。' : '房间未在大厅展示。'}可分享房间号 {snapshot.code} 或从菜单复制邀请链接。</Text>}
      </>}
    </ScrollView>;

  return <View style={[styles.root, !layout.split && styles.narrowRoom]}>
    <Stack.Screen options={{ gestureEnabled: false }}/>
    {snapshot.stage === 'pending' ? <>{header}{panel}</> : <BoardWorkspace layout={layout} header={header} footer={null}
      fullBleed boardInsetHeight={jieqi ? rowHeight * 2 : 0} minPanelHeight={settings.allowAI ? 144 : 122} panel={() => panel}>
      {width => <View style={[styles.boardWrap, { width }]}>
        {jieqi ? <JieqiRoomBoardView board={board} rowHeight={rowHeight} width={width} flipped={viewFlipped}
          dark={colors.darkBoard} session={session} motion={motion} onMotionEnd={setLanded}/>
          : <RoomBoardView width={width} flipped={viewFlipped} dark={colors.darkBoard} board={board} lastMove={snapshot.lastMove}
            session={session} enabled={!!session?.myTurn && !aiMode}/>}
        <LowTimeBadge styles={styles} colors={colors} snapshot={snapshot}/>
        {notice && feedback !== completed && <CheckNotice key={`${game?.gameId}-${board.moves.length}`} label={notice} onComplete={noticeComplete}/>}
        {game?.phase === 'paused' && <View style={styles.pauseMask}>
          <Text style={styles.pauseTitle}>{game.replayRequired ? '局面校验中' : '对局暂停'}</Text>
          <Text style={styles.pauseBody}>{game.replayRequired ? '两端重新对齐后自动继续' : '等待对手回到房间'}
            {game.protectionMs > 0 ? ` · 保护 ${Math.ceil(game.protectionMs / 1000)} 秒` : ''}</Text>
        </View>}
        {game?.phase === 'confirming' && !animatingEnd && <View style={styles.pauseMask}>
          <Text style={styles.pauseTitle}>等待确认结果</Text>
          <Text style={styles.pauseBody}>{game.pending ? reasonText(game.pending.reason) : ''}</Text>
        </View>}
      </View>}
    </BoardWorkspace>}

    <Sheet visible={!!visiblePopup} onClose={closePopup} alert={visiblePopup === 'leave' || visiblePopup === 'dissolve'}>
      {visiblePopup === 'result' && <ScrollView contentContainerStyle={[styles.sheet, styles.resultSheet]}>
        <View style={[styles.resultHero, { backgroundColor: resultBackdrop }]}>
          <View style={[styles.resultMedal, { backgroundColor: colors.surface, borderColor: resultColor }]}>
            <AppIcon name={resultIcon} color={resultColor} size={32}/>
          </View>
          <Text accessibilityRole="header" style={[styles.resultLabel, { color: resultColor }]}>{resultLabel}</Text>
          <Text style={styles.resultReason}>
            {outcome ? reasonText(outcome.reason) : '对局结束'}{outcome?.result === '*' ? '' : ` · 共 ${board.moves.length} 手`}
          </Text>
        </View>
        <View style={[styles.resultArchive, saved && { borderColor: colors.switchOn }]}>
          {snapshot.archiveFailed ? <AppIcon name="alert" color={colors.danger} size={20}/> : saved ? <AppIcon name="saved" color={colors.switchOn} size={20}/>
            : snapshot.archive ? <AppIcon name="book" color={colors.secondaryText} size={20}/>
              : <ActivityIndicator size="small" color={colors.secondaryText}/>}
          <Text style={[styles.body, styles.flex, saved && { color: colors.switchOn }]}>
            {snapshot.archiveFailed ? '棋谱获取失败，请重新同步' : saved ? jieqi ? '棋谱已存入揭棋复盘' : '棋谱已存入我的棋谱'
              : saveFailed ? '棋谱未能保存到本机，可查看本局着法和用时' : snapshot.archive ? '正在保存棋谱…' : '正在获取棋谱存档…'}
          </Text>
        </View>
        {jieqi && <Pressable accessibilityRole="button" style={styles.resultAction} onPress={review}>
          <AppIcon name="history" color={colors.accent} size={18}/>
          <Text style={styles.smallButtonText}>复盘本局</Text>
        </Pressable>}
        {snapshot.role === 'player' && <Pressable accessibilityRole="button"
          disabled={rematching} style={[styles.primary, rematching && styles.disabled]}
          onPress={() => void session?.rematch(true)}>
          <Text style={styles.primaryText}>{rematching ? '等待对手' : '再来一局'}</Text>
        </Pressable>}
        {snapshot.role !== 'player' && <Pressable accessibilityRole="button" style={styles.primary}
          onPress={() => void session?.leave()}>
          <Text style={styles.primaryText}>返回大厅</Text>
        </Pressable>}
        <View style={styles.resultActions}>
          {!!board.moves.length && <Pressable accessibilityRole="button" style={[styles.resultAction, styles.grow]}
            onPress={() => { setDismissedId(game?.gameId ?? ''); openPopup('times'); }}>
            <AppIcon name="history" color={colors.accent} size={18}/>
            <Text style={styles.smallButtonText}>查看每手用时</Text>
          </Pressable>}
          {snapshot.role === 'player' && <Pressable accessibilityRole="button" style={[styles.resultAction, styles.grow]}
            onPress={() => void session?.leave()}>
            <AppIcon name="back" color={colors.accent} size={18}/>
            <Text style={styles.smallButtonText}>返回大厅</Text>
          </Pressable>}
        </View>
      </ScrollView>}
      {visiblePopup === 'times' && <View style={[styles.sheet, styles.shrink]}>
        <View style={styles.row}>
          <Text accessibilityRole="header" style={[styles.sheetTitle, styles.flex]}>每手用时</Text>
          <Pressable accessibilityRole="button" style={styles.iconButtonWide} onPress={closePopup}>
            <Text style={styles.smallButtonText}>关闭</Text>
          </Pressable>
        </View>
        <FlatList style={styles.timeList} data={board.moves} keyExtractor={item => String(item.step)}
          ListEmptyComponent={<Text style={styles.muted}>落子后将显示每手用时。</Text>}
          renderItem={({ item, index }) => {
            const notation = jieqi ? moveLabel(board.position.moves[index]) : namedMove(board.history[index].before, board.history[index].move).name;
            return <View style={styles.timeRow}>
              <Text style={styles.muted}>第 {item.step} 手</Text>
              <Text style={[styles.body, styles.flex]}>{item.side === 'red' ? '红' : '黑'} · {notation}</Text>
              {item.ai && <Text style={styles.aiBadge}>AI</Text>}
              <Text style={styles.digits}>{item.elapsedMs !== undefined ? formatElapsed(item.elapsedMs) : '—'}</Text>
            </View>;
          }}/>
      </View>}
      {visiblePopup === 'chat' && <View style={[styles.sheet, styles.shrink]}>
        <View style={styles.row}>
          <Text accessibilityRole="header" style={[styles.sheetTitle, styles.flex]}>聊天</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭聊天" style={styles.iconButtonWide} onPress={closePopup}>
            <Text style={styles.smallButtonText}>关闭</Text>
          </Pressable>
        </View>
        <ScrollView style={styles.chatScroll}>
          {snapshot.chat.length === 0 && <Text style={styles.muted}>还没有消息</Text>}
          {snapshot.chat.map(line => <Text key={line.sequence} style={[styles.chatLine, line.mine && styles.chatMine]}>
            {line.sender}：{line.text}
          </Text>)}
        </ScrollView>
        <View style={styles.row}>
          <Pressable accessibilityRole="button" accessibilityLabel={showEmoji ? '收起表情' : '选择表情'}
            accessibilityState={{ expanded: showEmoji }}
            style={[styles.emojiToggle, showEmoji && { backgroundColor: colors.tint }]}
            onPress={() => setShowEmoji(value => !value)}>
            <AppIcon name="smile" color={colors.accent} size={21}/>
          </Pressable>
          <TextInput value={draft} onChangeText={setDraft} placeholder="说点什么…" placeholderTextColor={colors.secondaryText}
            maxLength={100} style={styles.input} accessibilityLabel="聊天内容" onSubmitEditing={submit}/>
          <Pressable accessibilityRole="button" style={styles.smallButton} onPress={submit}>
            <Text style={styles.smallButtonText}>发送</Text>
          </Pressable>
        </View>
        {showEmoji && <View style={styles.emojiPanel}>
          {roomEmojis.map(emoji => <Pressable key={emoji} accessibilityRole="button"
            accessibilityLabel={`添加表情 ${emoji}`} style={styles.emojiButton} onPress={() => addEmoji(emoji)}>
            <Text style={styles.emojiText}>{emoji}</Text>
          </Pressable>)}
        </View>}
      </View>}
      {visiblePopup === 'menu' && <ScrollView contentContainerStyle={styles.sheet}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>房间 {snapshot.code}</Text>
        <Text style={styles.muted}>{settingsSummary(snapshot.settings)}</Text>
        <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => {
          void copyText(inviteLink(snapshot, !!session?.service.lan)).then(() => setCopied(true)).catch(() => setCopied(false));
        }}>
          <Text style={styles.smallButtonText}>{copied ? '邀请链接已复制' : '复制邀请链接'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => { closePopup(); void session?.syncNow(); }}>
          <Text style={styles.smallButtonText}>重新同步局面</Text>
        </Pressable>
        {!!snapshot.archive && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]}
          onPress={() => {
            if (jieqi) { review(); return; }
            if (!saved) { openPopup('times'); return; }
            closePopup();
            router.push({ pathname: '/records/[id]', params: { id: `online-${snapshot.archive!.gameId}`, source: 'rooms' } });
          }}>
          <Text style={styles.smallButtonText}>{saved || jieqi ? '查看本局棋谱' : '查看本局着法'}</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]}
          onPress={() => openPopup('leave')}>
          <Text style={styles.smallButtonText}>退出房间</Text>
        </Pressable>
        {snapshot.host && <Pressable accessibilityRole="button"
          disabled={!!game && game.phase !== 'finished'}
          style={[styles.smallButton, styles.ghost, !!game && game.phase !== 'finished' && styles.disabled]}
          onPress={() => openPopup('dissolve')}>
          <Text style={[styles.smallButtonText, { color: colors.danger }]}>
            {!!game && game.phase !== 'finished' ? '解散房间（对局结束后）' : '解散房间'}
          </Text>
        </Pressable>}
      </ScrollView>}
      {visiblePopup === 'leave' && <View style={[styles.sheet, styles.shrink]}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>退出房间？</Text>
        <Text style={styles.muted}>{game && game.phase !== 'finished' && snapshot.role === 'player'
          ? '对局中请先认输或等对局结束。' : snapshot.host
            ? session?.service.supportsApplicationWatch
              ? '退出后房间和席位仍然保留。你可以在大厅直接处理入房申请。'
              : '退出后房间仍然保留，点「回到房间」可处理入房申请。'
            : '确定退出当前房间？房间不会因此关闭。'}</Text>
        <View style={styles.row}>
          <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={closePopup}>
            <Text style={styles.smallButtonText}>取消</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow, styles.ghost]} onPress={() => {
            closePopup();
            void session?.leave();
          }}>
            <Text style={styles.smallButtonText}>确认退出</Text>
          </Pressable>
        </View>
      </View>}
      {visiblePopup === 'dissolve' && <View style={[styles.sheet, styles.shrink]}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>解散房间？</Text>
        <Text style={styles.muted}>解散后所有成员会立即离开房间，席位和邀请链接都将失效。</Text>
        <View style={styles.row}>
          <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={closePopup}>
            <Text style={styles.smallButtonText}>取消</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow, styles.ghost]} onPress={() => {
            closePopup();
            void session?.dissolve();
          }}>
            <Text style={[styles.smallButtonText, { color: colors.danger }]}>确认解散</Text>
          </Pressable>
        </View>
      </View>}
    </Sheet>
  </View>;
}

const ready = (snapshot: RoomSnapshot) => {
  const self = snapshot.members.find(member => member.id === snapshot.memberId);
  return self?.ready ?? false;
};
const unread = (snapshot: RoomSnapshot) => snapshot.unread;

/** 邀请链接优先用当前页面的 origin：Web 上就是在浏览器里打开的那台机器。 */
function inviteLink(snapshot: RoomSnapshot, lan: boolean) {
  const origin = typeof location !== 'undefined' && location.origin ? location.origin : lan ? 'xiangqi:/' : snapshot.origin;
  return origin + roomDestination(snapshot, lan, snapshot.board.variant);
}

const phaseText = (snapshot: RoomSnapshot) => {
  if (snapshot.connection === 'reconnecting') return '重连中';
  if (snapshot.stage === 'pending') return '等待房主确认';
  const watching = snapshot.role === 'spectator';
  switch (snapshot.phase) {
    case 'idle': return snapshot.members.filter(member => member.role === 'player').length < 2 ? '等待对手加入' : '等待双方准备';
    case 'starting': return '双方确认局面';
    case 'countdown': return '即将开始';
    case 'playing':
      if (watching) return '观战中';
      return snapshot.board.turn === snapshot.side ? '轮到你走' : '等待对手落子';
    case 'paused': return '对局暂停';
    case 'confirming': return '等待确认结果';
    case 'finished': return '对局结束';
    case 'storage': return '服务端存储异常';
    default: return '';
  }
};

// ------------------------------------------------------------------ 局部组件

function ServiceBar({ styles, colors, rooms }: { styles: Styles; colors: AppAppearance; rooms: ReturnType<typeof useRoomsService> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const label = rooms.status === 'ready' ? '服务已连接' : rooms.status === 'loading' ? '正在连接服务' : '服务连接失败';
  return <View style={styles.card}>
    <View style={styles.row}>
      <View style={[styles.dot, { backgroundColor: rooms.status === 'ready' ? colors.switchOn : rooms.status === 'loading' ? colors.secondaryText : colors.danger }]}/>
      <View style={styles.flex}>
        <Text style={styles.cardTitle}>{label}</Text>
        <Text style={styles.muted} numberOfLines={1}>{rooms.service.lan ? rooms.origin : rooms.guest?.nickname ?? '游戏账号'}</Text>
      </View>
      {rooms.service.lan && <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => { setValue(rooms.origin); setEditing(true); }}>
        <Text style={styles.smallButtonText}>地址</Text>
      </Pressable>}
    </View>
    {rooms.status === 'error' && <>
      <Text accessibilityRole="alert" style={styles.error}>{errorText(rooms.error)}</Text>
      <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => void rooms.connect()}>
        <Text style={styles.smallButtonText}>重试</Text>
      </Pressable>
    </>}
    <Sheet visible={editing} onClose={() => setEditing(false)}>
      <View style={styles.sheet}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>房间服务地址</Text>
        <Text style={styles.muted}>填运行房间服务那台机器的地址，例如 http://192.168.1.10:8083</Text>
        <TextInput value={value} onChangeText={setValue} autoCapitalize="none" autoCorrect={false}
          style={styles.input} accessibilityLabel="服务地址" placeholder="http://192.168.1.10:8083"
          placeholderTextColor={colors.secondaryText}/>
        <Pressable accessibilityRole="button" style={styles.primary} onPress={() => { setEditing(false); void rooms.connect(value); }}>
          <Text style={styles.primaryText}>连接</Text>
        </Pressable>
      </View>
    </Sheet>
  </View>;
}

function LowTimeBadge({ styles, colors, snapshot }: {
  styles: Styles; colors: AppAppearance; snapshot: RoomSnapshot;
}) {
  const { game, receivedAt } = snapshot;
  const active = snapshot.connection === 'online' && game?.phase === 'playing' && game.clock.running;
  const now = useNow(!!active, 100);
  const left = clockLeft(game, receivedAt, now).turn;
  if (!active || left <= 0 || left > 10_000) return null;
  const seconds = Math.ceil(left / 1000);
  return <View pointerEvents="none" testID="room-low-time" style={styles.lowTimeLayer}>
    <View style={[styles.lowTimeBadge, {
      borderColor: colors.danger,
      backgroundColor: colors.dark ? 'rgba(20,20,24,0.88)' : 'rgba(24,24,31,0.82)',
    }]}>
      <Text accessibilityLabel={`剩余 ${seconds} 秒`} style={styles.lowTimeText}>{seconds}</Text>
      <Text style={styles.lowTimeUnit}>秒</Text>
    </View>
  </View>;
}

/** The clock ticks independently so the board and its input overlay stay still. */
function RoomClocks({ styles, colors, snapshot, width, onTimes }: {
  styles: Styles; colors: AppAppearance; snapshot: RoomSnapshot; width: number; onTimes: () => void;
}) {
  const { game, board, settings, receivedAt } = snapshot;
  const compact = width < 320;
  const now = useNow(!!game?.clock.running && snapshot.connection === 'online', 100);
  const left = clockLeft(game, receivedAt, now);
  const ended = game?.phase === 'finished' || game?.phase === 'confirming';
  const turn = game?.clock.turn;
  const overtime = turn && settings.overtimeSeconds > 0 && left[turn] <= 0;
  const limit = left.turn + left.elapsed;
  const latest = board.moves.at(-1);
  const seat = (side: Color) => {
    const random = !snapshot.players && settings.hostColor === 'random';
    const label = random ? (side === 'red' ? '房主' : '对手') : (side === 'red' ? '红方' : '黑方');
    const player = snapshot.players?.[side];
    const host = side === (random ? 'red' : settings.hostColor);
    const member = snapshot.members.find(item => player ? item.id === player.id : item.role === 'player' && item.host === host);
    const name = player?.nickname ?? member?.nickname ?? '空位';
    const me = member?.id === snapshot.memberId;
    const active = turn === side && !ended;
    const last = latest?.side === side ? latest : board.moves.at(-2);
    const status = !member ? '等待加入' : !member.connected ? '已掉线' : !game ? member.ready ? '已准备' : '未准备'
      : !last ? '尚未走棋' : last.elapsedMs === undefined ? '上手 —' : `${last.ai ? 'AI ' : ''}上手 ${formatElapsed(last.elapsedMs)}`;
    return <View style={[styles.seat, width < 360 && styles.compactSeat, active && { borderColor: colors.accent }]}>
      <View style={[styles.seatLine, width < 360 && styles.tightRow]}>
        <View style={[styles.seatDot, { backgroundColor: random ? colors.secondaryText : side === 'red' ? colors.danger : colors.text }]}/>
        <Text style={styles.seatLabel}>{label}</Text>
        <Text style={[styles.seatLabel, styles.flex]} numberOfLines={1}>{name}{me ? '（你）' : ''}</Text>
      </View>
      <View style={compact ? styles.stackedTime : styles.seatLine}>
        <Text style={[styles.clock, width < 360 && styles.compactClock, active && styles.clockActive]}>{formatClock(game ? left[side] : settings.totalMinutes * 60_000)}</Text>
        <Text style={[styles.lastTime, !compact && styles.flex, width < 360 && styles.compactTime]} numberOfLines={1} adjustsFontSizeToFit>{status}</Text>
      </View>
    </View>;
  };
  return <>
    <View style={styles.seats}>{seat('red')}{seat('black')}</View>
    {game ? <Pressable accessibilityRole="button" accessibilityLabel="每手用时" onPress={onTimes} style={styles.stepBar}>
      <View style={[styles.seatLine, compact && styles.tightRow]}>
        {ended ? <Text style={[styles.digits, styles.flex]}>共 {board.moves.length} 手{latest?.elapsedMs !== undefined ? ` · 最后一手 ${formatElapsed(latest.elapsedMs)}` : ''}</Text>
          : <>
            <Text style={[styles.digits, styles.flex]}>{turn === 'red' ? '红' : '黑'} · 第 {board.moves.length + 1} 手</Text>
            <Text style={styles.digits}>用时 {formatElapsed(left.elapsed)}</Text>
            <Text style={[styles.digits, (overtime || left.turn < 10_000) && { color: colors.danger }]}>
              {overtime ? '加时' : '剩余'} {formatClock(left.turn)}
            </Text>
          </>}
        <AppIcon name="chevron" size={14} color={colors.secondaryText}/>
      </View>
      <View style={styles.bar}><View style={[styles.barFill, { width: `${ended || !limit ? 0 : left.turn / limit * 100}%`,
        backgroundColor: left.turn < 10_000 ? colors.danger : colors.accent }]}/></View>
    </Pressable> : <Text style={styles.muted}>{settingsSummary(settings)}</Text>}
  </>;
}

function Members({ styles, colors, snapshot, session }: {
  styles: Styles; colors: AppAppearance; snapshot: RoomSnapshot; session: RoomSession | null;
}) {
  const others = snapshot.members.filter(member => member.id !== snapshot.memberId);
  if (!others.length && !snapshot.settings.chatEnabled) return null;
  return <View style={styles.card}>
    <Text style={styles.sectionLabel}>房间成员 {snapshot.members.length}</Text>
    {others.map(member => <View key={member.id} style={styles.row}>
      <View style={[styles.dot, { backgroundColor: member.connected ? colors.switchOn : colors.secondaryText }]}/>
      <Text style={[styles.flex, styles.body]}>{member.nickname}{member.host ? ' · 房主' : ''}{member.role === 'spectator' ? ' · 观战' : ''}{member.muted ? ' · 已禁言' : ''}</Text>
      {snapshot.host && member.role === 'spectator' && <>
        <Pressable accessibilityRole="button" style={styles.tinyButton} onPress={() => void session?.mute(member.id, !member.muted)}>
          <Text style={styles.tinyText}>{member.muted ? '取消禁言' : '禁言'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.tinyButton} onPress={() => void session?.remove(member.id)}>
          <Text style={[styles.tinyText, { color: colors.danger }]}>移出</Text>
        </Pressable>
      </>}
    </View>)}
    {!others.length && <Text style={styles.muted}>还没有其他人</Text>}
  </View>;
}

function Banner({ styles, tone, text, onClose }: { styles: Styles; tone: 'info' | 'warn' | 'error'; text: string; onClose?: () => void }) {
  const colors = useAppearance();
  const tint = tone === 'error' ? colors.danger : tone === 'warn' ? colors.accent : colors.secondaryText;
  return <View style={[styles.banner, { borderColor: tint }]}>
    <Text accessibilityRole="alert" style={[styles.bannerText, { color: tint }]}>{text}</Text>
    {!!onClose && <Pressable accessibilityRole="button" accessibilityLabel="关闭提示" onPress={onClose} style={styles.bannerClose}>
      <Text style={styles.bannerCloseText}>×</Text>
    </Pressable>}
  </View>;
}

function Segmented<T extends string | number>({ styles, colors, label, value, options, labels, onChange }: {
  styles: Styles; colors: AppAppearance; label?: string; value: T; options: readonly T[]; labels?: string[];
  onChange: (value: T) => void;
}) {
  return <View style={styles.field}>
    {label && <Text style={styles.sectionLabel}>{label}</Text>}
    <View style={styles.segments}>
      {options.map((option, index) => {
        const active = option === value;
        return <Pressable key={String(option)} accessibilityRole="radio" accessibilityState={{ checked: active }}
          onPress={() => onChange(option)} style={[styles.segment, active && { backgroundColor: colors.accent }]}>
          <Text style={[styles.segmentText, active && { color: colors.onAccent }]}>{labels?.[index] ?? String(option)}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

function Toggle({ styles, colors, label, value, onChange }: {
  styles: Styles; colors: AppAppearance; label: string; value: boolean; onChange: (value: boolean) => void;
}) {
  return <View style={[styles.field, styles.row]}>
    <Text style={[styles.flex, styles.body]}>{label}</Text>
    <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: colors.accent, false: colors.secondarySurface }}/>
  </View>;
}

// ------------------------------------------------------------------ 样式

type Styles = ReturnType<typeof createStyles>;

function createStyles(colors: AppAppearance) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    page: { width: '100%', maxWidth: 720, alignSelf: 'center', padding: 16, paddingBottom: 40, gap: 12 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
    narrowRoom: { width: '100%', maxWidth: 720, alignSelf: 'center' },
    roomHeader: { gap: 6, paddingHorizontal: 10, paddingTop: 4, paddingBottom: 6 },
    compactHeader: { paddingHorizontal: 6, gap: 3 },
    tightRow: { gap: 3 },
    compactTitle: { fontSize: 15 },
    compactSeat: { paddingHorizontal: 5, paddingVertical: 5, gap: 2 },
    compactClock: { fontSize: 16 },
    compactTime: { fontSize: 11 },
    stackedTime: { alignItems: 'flex-start' },
    shrink: { flexShrink: 1 },
    roomTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
    body: { fontSize: 14, lineHeight: 20, color: colors.text },
    iconButtonWide: { minWidth: 52, minHeight: 40, justifyContent: 'center', alignItems: 'center' },
    reviewButton: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
    phaseRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    inlineAI: { fontSize: 12, fontWeight: '600', color: colors.accent },
    muteSlash: { position: 'absolute', width: 24, height: 2, backgroundColor: colors.accent, transform: [{ rotate: '-45deg' }] },
    panel: { flex: 1, minHeight: 0 },
    details: { gap: 10, padding: 10, paddingBottom: 24 },
    aiBadge: { fontSize: 12, fontWeight: '600', color: colors.accent, backgroundColor: colors.tint, paddingHorizontal: 7, paddingVertical: 4, borderRadius: 6 },
    aiActive: { backgroundColor: colors.accent },
    title: { fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.text },
    muted: { fontSize: 13, lineHeight: 18, color: colors.secondaryText },
    hint: { fontSize: 12, lineHeight: 18, color: colors.secondaryText },
    error: { fontSize: 13, color: colors.danger },
    flex: { flex: 1 },
    grow: { flex: 1, minWidth: 68, paddingHorizontal: 6 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    iconButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
    card: { backgroundColor: colors.surface, borderRadius: 14, padding: 14, gap: 8 },
    cardTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
    sectionLabel: { fontSize: 12, fontWeight: '600', color: colors.secondaryText, textTransform: 'uppercase' },
    resumeCard: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    createCard: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.separator },
    createIcon: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.hero },
    lookup: { gap: 8, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator },
    input: { flex: 1, minHeight: 40, borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: colors.text,
      backgroundColor: colors.secondarySurface },
    smallButton: { minHeight: 40, paddingHorizontal: 14, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
      backgroundColor: colors.tint },
    ghost: { backgroundColor: 'transparent', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.separator },
    smallButtonText: { fontSize: 14, fontWeight: '600', color: colors.accent },
    primary: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent },
    primaryText: { fontSize: 16, fontWeight: '700', color: colors.onAccent },
    disabled: { opacity: 0.45 },
    sheet: { gap: 14, paddingHorizontal: 18, paddingBottom: 26, paddingTop: 6 },
    sheetTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
    field: { gap: 8 },
    segments: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    segment: { paddingHorizontal: 14, minHeight: 36, borderRadius: 9, alignItems: 'center', justifyContent: 'center',
      backgroundColor: colors.secondarySurface },
    segmentText: { fontSize: 14, fontWeight: '600', color: colors.text },
    banner: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 10, borderWidth: 1 },
    bannerText: { flex: 1, fontSize: 13 },
    bannerClose: { paddingHorizontal: 6 },
    bannerCloseText: { fontSize: 18, color: colors.secondaryText },
    seats: { flexDirection: 'row', gap: 8 },
    seat: { flex: 1, minWidth: 0, gap: 4, paddingHorizontal: 8, paddingVertical: 7, borderRadius: 12,
      backgroundColor: colors.surface, borderWidth: 1.5, borderColor: 'transparent' },
    seatLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    seatDot: { width: 8, height: 8, borderRadius: 4 },
    seatLabel: { fontSize: 13, color: colors.text, fontWeight: '600' },
    clock: { fontSize: 18, fontWeight: '700', color: colors.secondaryText, fontVariant: ['tabular-nums'] },
    clockActive: { color: colors.text },
    lastTime: { fontSize: 12, color: colors.secondaryText, fontVariant: ['tabular-nums'], textAlign: 'right' },
    stepBar: { gap: 6, paddingTop: 4, paddingBottom: 2 },
    digits: { fontSize: 13, color: colors.text, fontWeight: '500', fontVariant: ['tabular-nums'] },
    timeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40,
      borderBottomColor: colors.separator, borderBottomWidth: StyleSheet.hairlineWidth },
    timeList: { maxHeight: 420, flexShrink: 1 },
    badge: { fontSize: 11, color: colors.secondaryText, backgroundColor: colors.secondarySurface, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
    boardWrap: { position: 'relative', alignItems: 'center' },
    pauseMask: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center',
      justifyContent: 'center', gap: 6, backgroundColor: colors.backdrop, borderRadius: 12 },
    pauseTitle: { fontSize: 18, fontWeight: '700', color: '#fff' },
    pauseBody: { fontSize: 13, color: '#fff', textAlign: 'center', paddingHorizontal: 24 },
    actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    bar: { height: 4, borderRadius: 3, backgroundColor: colors.secondarySurface, overflow: 'hidden' },
    barFill: { height: '100%', borderRadius: 3 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    tinyButton: { paddingHorizontal: 8, paddingVertical: 4 },
    tinyText: { fontSize: 12, color: colors.accent },
    chatScroll: { maxHeight: 260 },
    chatLine: { fontSize: 14, lineHeight: 20, color: colors.text, paddingVertical: 3 },
    chatMine: { color: colors.accent },
    emojiToggle: { width: 44, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
      backgroundColor: colors.secondarySurface },
    emojiPanel: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingTop: 2 },
    emojiButton: { width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
      backgroundColor: colors.secondarySurface },
    emojiText: { fontSize: 24, lineHeight: 30 },
    lowTimeLayer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
      alignItems: 'center', justifyContent: 'center' },
    lowTimeBadge: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 3,
      minWidth: 70, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 16, borderWidth: 2 },
    lowTimeText: { color: '#fff', fontSize: 40, lineHeight: 44, fontWeight: '800', fontVariant: ['tabular-nums'] },
    lowTimeUnit: { color: '#fff', fontSize: 14, fontWeight: '700', paddingBottom: 6 },
    resultSheet: { paddingTop: 16, paddingBottom: 24 },
    resultHero: { alignItems: 'center', gap: 7, paddingVertical: 22, paddingHorizontal: 16, borderRadius: 16 },
    resultMedal: { width: 64, height: 64, borderRadius: 32, borderWidth: 2, alignItems: 'center', justifyContent: 'center',
      marginBottom: 2 },
    resultLabel: { fontSize: 36, lineHeight: 42, fontWeight: '800' },
    resultReason: { fontSize: 14, lineHeight: 20, color: colors.secondaryText, textAlign: 'center' },
    resultArchive: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12,
      paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.separator,
      backgroundColor: colors.secondarySurface },
    resultActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    resultAction: { minHeight: 44, paddingHorizontal: 10, borderRadius: 10, flexDirection: 'row', alignItems: 'center',
      justifyContent: 'center', gap: 6, backgroundColor: colors.tint },
  });
}
