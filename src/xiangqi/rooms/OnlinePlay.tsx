/**
 * 联网对弈：大厅与房间在同一个界面里切换。
 *
 * 会话（RoomSession）必须和界面同生共死，跨路由传 session 反而更容易丢连接，
 * 所以这里用 snapshot.stage 决定渲染大厅还是房间。
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppIcon } from '../AppIcon';
import { useAppearance, type AppAppearance } from '../appearance';
import { copyText } from '../clipboard';
import { Board } from '../render/BoardSurface';
import { CheckNotice } from '../render/CheckNotice';
import { Sheet } from '../render/Sheet';
import { boardNotice, legalTargets } from './board';
import {
  defaultSettings, errorText, overtimeOptions, reasonText, resultText, roomDestination, settingsSummary, type Color, type Role,
  type RoomSettings,
} from './protocol';
import {
  boardStateOf, saveOnlineRecord, useNow, useRoomSession, useRoomsService,
} from './useRoom';
import { clockLeft, formatClock, type RoomSession, type RoomSnapshot } from './session';
import type { GridPoint } from '../types';

const same = (a: GridPoint, b: GridPoint) => a.col === b.col && a.row === b.row;
const BOARD_MAX = 520;

export function OnlinePlay({ lan = false }: { lan?: boolean }) {
  const rooms = useRoomsService(lan);
  return <RoomScreen key={rooms.origin} rooms={rooms} lan={lan}/>;
}

function RoomScreen({ rooms, lan }: { rooms: ReturnType<typeof useRoomsService>; lan: boolean }) {
  const colors = useAppearance();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const params = useLocalSearchParams<{ roomId?: string; code?: string; invite?: string; mode?: string }>();
  const { session, snapshot } = useRoomSession(rooms.status === 'ready' ? rooms.service : null, rooms.guest);
  const now = useNow(!!snapshot.game?.clock.running);
  const joined = useRef(false);
  const seat = snapshot.recoverable;
  const [settings, setSettings] = useState<RoomSettings>(defaultSettings);
  const [creating, setCreating] = useState(false);
  const [code, setCode] = useState(typeof params.code === 'string' ? params.code : '');
  const [lookup, setLookup] = useState<Awaited<ReturnType<typeof rooms.service.lookup>> | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [busy, setBusy] = useState('');
  const [savedId, setSavedId] = useState('');

  const destination = roomDestination(params, lan);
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
    if (archived) void saveOnlineRecord(archived, me).then(() => { if (active) setSavedId(archived.gameId); }).catch(() => {});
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

  async function enter(role: Role) {
    if (!session || !lookup) return;
    setBusy('join');
    setLookup(null);
    await session.join(lookup, role);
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
  const canFind = !!session && !busy && !seat && code.length === 6;

  return <SafeAreaView style={styles.root}>
    {!inRoom && <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.iconButton}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
          <AppIcon name="back" color={colors.accent} size={20}/>
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>{lan ? '局域网对弈' : '联网对弈'}</Text>
        <View style={styles.iconButton}/>
      </View>

      <ServiceBar styles={styles} colors={colors} rooms={rooms}/>

      {!!seat && <Pressable accessibilityRole="button" style={[styles.card, styles.resumeCard]} onPress={() => {
        if (!session) return;
        joined.current = true;
        void session.resume(seat);
      }}>
        <AppIcon name="history" color={colors.accent}/>
        <View style={styles.flex}>
          <Text style={styles.cardTitle}>回到房间 {seat.code}</Text>
          <Text style={styles.muted}>恢复原来的席位和局面</Text>
        </View>
        <AppIcon name="chevron" color={colors.secondaryText} size={16}/>
      </Pressable>}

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
        {!!lookup && <View style={styles.lookup}>
          <Text style={styles.cardTitle}>房间 {lookup.code} · 房主 {lookup.host}</Text>
          <Text style={styles.muted}>{settingsSummary(lookup.settings)} · 棋手席位 {lookup.playerSlots} · 观战 {lookup.spectatorSlots}</Text>
          <View style={styles.row}>
            {lookup.playerSlots > 0 && <Pressable accessibilityRole="button" style={styles.smallButton} disabled={busy === 'join'}
              onPress={() => void enter('player')}><Text style={styles.smallButtonText}>申请执子</Text></Pressable>}
            {lookup.spectatorSlots > 0 && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]}
              disabled={busy === 'join'} onPress={() => void enter('spectator')}><Text style={styles.smallButtonText}>申请观战</Text></Pressable>}
          </View>
        </View>}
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

      {!!snapshot.notice && <Banner styles={styles} tone="info" text={snapshot.notice} onClose={() => session?.dismissNotice()}/>}
      {!!snapshot.error && <Banner styles={styles} tone="error" text={errorText(snapshot.error)} onClose={() => session?.dismissError()}/>}
    </ScrollView>}

    {inRoom && <RoomView styles={styles} colors={colors} snapshot={snapshot} session={session} now={now}
      saved={!!archived && savedId === archived.gameId}/>}

    <Sheet visible={creating} onClose={() => setCreating(false)}>
      <ScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={styles.sheetTitle}>创建房间</Text>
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
        <Pressable accessibilityRole="button" disabled={busy === 'create'} onPress={() => void create()}
          style={[styles.primary, busy === 'create' && styles.disabled]}>
          {busy === 'create' ? <ActivityIndicator color={colors.onAccent}/> : <Text style={styles.primaryText}>创建并进入</Text>}
        </Pressable>
        {!!snapshot.error && <Text accessibilityRole="alert" style={styles.error}>{errorText(snapshot.error)}</Text>}
      </ScrollView>
    </Sheet>
  </SafeAreaView>;
}

// ------------------------------------------------------------------ 房间

function RoomView({ styles, colors, snapshot, session, now, saved }: {
  styles: Styles; colors: AppAppearance; snapshot: RoomSnapshot; session: RoomSession | null; now: number;
  saved: boolean;
}) {
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  const [chat, setChat] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [selected, setSelected] = useState<GridPoint | null>(null);
  const [flipped, setFlipped] = useState<boolean | null>(null);
  const [draft, setDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const game = snapshot.game;
  const board = snapshot.board;
  const myTurn = snapshot.connection === 'online' && snapshot.role === 'player' && game?.phase === 'playing' && snapshot.side === board.turn;
  // 不是自己走棋时丢弃选中态，省掉一次「跟着回合清空」的 effect。
  const pick = myTurn ? selected : null;
  const targets = useMemo(() => (pick ? legalTargets(board, pick) : []), [pick, board]);
  const state = boardStateOf(snapshot, pick, targets);
  const notice = game && (game.phase === 'playing' || game.phase === 'finished') ? boardNotice(board) : null;
  const left = clockLeft(game, snapshot.receivedAt, now);
  const viewFlipped = flipped ?? snapshot.side === 'black';
  const ask = snapshot.applications;

  function press(at: GridPoint) {
    if (!session || !myTurn) return;
    // Board 已经把翻转后的点击换算回原始坐标，这里直接用。
    if (pick && same(pick, at)) { setSelected(null); return; }
    if (pick && targets.some(item => same(item, at))) {
      void session.move(pick, at);
      setSelected(null);
      return;
    }
    const piece = board.pieces.find(item => same(item.at, at) && item.color === board.turn);
    setSelected(piece ? at : null);
  }

  function submit() {
    const body = draft.trim();
    if (!body || !session) return;
    setDraft('');
    void session.send(body);
  }

  const title = `房间 ${snapshot.code || ''}`;
  const starting = snapshot.phase === 'starting' || snapshot.phase === 'countdown';
  const waiting = snapshot.phase === 'idle' && snapshot.connection === 'online';
  const canStart = snapshot.members.filter(member => member.role === 'player' && member.ready && member.connected).length === 2;
  const seat = (side: Color) => <SeatCard styles={styles} colors={colors} snapshot={snapshot} side={side}
    left={game ? left[side] : snapshot.settings.totalMinutes * 60_000}
    active={game?.clock.turn === side} running={left.running}/>;

  return <View style={styles.root}>
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" style={styles.iconButton}
          onPress={() => setConfirmLeave(true)}>
          <AppIcon name="back" color={colors.accent} size={20}/>
        </Pressable>
        <View style={styles.flex}>
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          <Text style={styles.muted}>{phaseText(snapshot)}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="菜单" style={styles.iconButton} onPress={() => setMenu(true)}>
          <AppIcon name="menu" color={colors.accent} size={20}/>
        </Pressable>
      </View>

      {!!snapshot.notice && <Banner styles={styles} tone="info" text={snapshot.notice} onClose={() => session?.dismissNotice()}/>}
      {!!snapshot.error && <Banner styles={styles} tone="error" text={errorText(snapshot.error)} onClose={() => session?.dismissError()}/>}
      {snapshot.connection !== 'online' && <Banner styles={styles} tone="warn"
        text={snapshot.connection === 'connecting' ? '正在连接房间' : '正在重连，席位会为你保留'}/>}

      {snapshot.stage === 'pending' && <View style={styles.card}>
        <Text style={styles.cardTitle}>已提交申请</Text>
        <Text style={styles.muted}>等待房主确认{session ? '，确认后自动进入房间' : ''}。</Text>
        <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]} onPress={() => void session?.leave()}>
          <Text style={styles.smallButtonText}>返回大厅</Text>
        </Pressable>
      </View>}

      {snapshot.stage === 'room' && <>
        {seat(viewFlipped ? 'red' : 'black')}
        <View style={styles.boardWrap}>
          <Board state={state} maxWidth={BOARD_MAX} darkAppearance={colors.darkBoard}
            flipped={viewFlipped} showTargets onPressPoint={press}/>
          {notice && <CheckNotice label={notice} key={board.moves.length + notice + board.turn}/>}
          {game?.phase === 'paused' && <View style={styles.pauseMask}>
            <Text style={styles.pauseTitle}>{game.replayRequired ? '局面校验中' : '对局暂停'}</Text>
            <Text style={styles.pauseBody}>{game.replayRequired ? '两端重新对齐后自动继续' : '等待对手回到房间'}
              {game.protectionMs > 0 ? ` · 保护 ${Math.ceil(game.protectionMs / 1000)} 秒` : ''}</Text>
          </View>}
          {game?.phase === 'confirming' && <View style={styles.pauseMask}>
            <Text style={styles.pauseTitle}>等待确认结果</Text>
            <Text style={styles.pauseBody}>{game.pending ? reasonText(game.pending.reason) : ''}</Text>
          </View>}
        </View>
        {seat(viewFlipped ? 'black' : 'red')}

        {!!game && <Clock styles={styles} colors={colors} step={left.step} turn={left.turn} turnSide={game.clock.turn}
          overtime={game.clock.inOvertime} moves={board.moves.length}/>}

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
          {!!game && game.phase !== 'finished' && snapshot.role === 'player' && <>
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
          {snapshot.settings.chatEnabled && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={() => setChat(true)}>
            <Text style={styles.smallButtonText}>聊天{unread(snapshot) ? ` · ${unread(snapshot)}` : ''}</Text>
          </Pressable>}
          {snapshot.role === 'spectator' && waiting && snapshot.members.filter(member => member.role === 'player').length < 2 && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]}
            onPress={() => void session?.requestSeat()}>
            <Text style={styles.smallButtonText}>申请执子</Text>
          </Pressable>}
        </View>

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
        {!!ask.length && <View style={styles.card}>
          <Text style={styles.sectionLabel}>待处理的申请</Text>
          {ask.map(item => <View key={item.applicationId} style={styles.row}>
            <Text style={styles.flex}>{item.nickname} 申请{item.role === 'player' ? '执子' : '观战'}</Text>
            <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => void session?.approve(item.applicationId, true)}>
              <Text style={styles.smallButtonText}>同意</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]} onPress={() => void session?.approve(item.applicationId, false)}>
              <Text style={styles.smallButtonText}>拒绝</Text>
            </Pressable>
          </View>)}
        </View>}
        <Text style={styles.hint}>邀请：把房间号 {snapshot.code} 发给对手，或复制邀请链接。</Text>
      </>}
    </ScrollView>

    <Sheet visible={!!game && game.phase === 'finished'} onClose={() => setMenu(true)}>
      <View style={styles.sheet}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>{game?.outcome ? resultText(game.outcome, snapshot.side ?? undefined) : '对局结束'}</Text>
        <Text style={styles.muted}>{game?.outcome ? reasonText(game.outcome.reason) : ''} · 共 {board.moves.length} 手</Text>
        <Text style={styles.muted}>
          {saved ? '棋谱已存入我的棋谱' : snapshot.archive ? '棋谱已存档，可在菜单里查看' : '正在获取棋谱存档…'}
        </Text>
        <View style={styles.row}>
          {snapshot.role === 'player' && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]}
            disabled={snapshot.members.some(member => member.id === snapshot.memberId && member.rematch)}
            onPress={() => void session?.rematch(true)}>
            <Text style={styles.smallButtonText}>{snapshot.members.some(member => member.id === snapshot.memberId && member.rematch) ? '等待对手' : '再来一局'}</Text>
          </Pressable>}
          <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow, styles.ghost]}
            onPress={() => void session?.leave()}>
            <Text style={styles.smallButtonText}>返回大厅</Text>
          </Pressable>
        </View>
      </View>
    </Sheet>

    <Sheet visible={chat} onClose={() => setChat(false)}>
      <View style={styles.sheet}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>聊天</Text>
        <ScrollView style={styles.chatScroll}>
          {snapshot.chat.length === 0 && <Text style={styles.muted}>还没有消息</Text>}
          {snapshot.chat.map(line => <Text key={line.sequence} style={[styles.chatLine, line.mine && styles.chatMine]}>
            {line.sender}：{line.text}
          </Text>)}
        </ScrollView>
        <View style={styles.row}>
          <TextInput value={draft} onChangeText={setDraft} placeholder="说点什么…" placeholderTextColor={colors.secondaryText}
            maxLength={100} style={styles.input} accessibilityLabel="聊天内容" onSubmitEditing={submit}/>
          <Pressable accessibilityRole="button" style={styles.smallButton} onPress={submit}>
            <Text style={styles.smallButtonText}>发送</Text>
          </Pressable>
        </View>
      </View>
    </Sheet>

    <Sheet visible={menu} onClose={() => setMenu(false)}>
      <View style={styles.sheet}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>房间 {snapshot.code}</Text>
        <Text style={styles.muted}>{settingsSummary(snapshot.settings)}</Text>
        <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => {
          void copyText(inviteLink(snapshot, !!session?.service.lan)).then(() => setCopied(true)).catch(() => setCopied(false));
        }}>
          <Text style={styles.smallButtonText}>{copied ? '邀请链接已复制' : '复制邀请链接'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => { setMenu(false); void session?.syncNow(); }}>
          <Text style={styles.smallButtonText}>重新同步局面</Text>
        </Pressable>
        {!!snapshot.archive && <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]}
          onPress={() => { setMenu(false); router.push({ pathname: '/records/[id]', params: { id: `online-${snapshot.archive!.gameId}`, source: 'rooms' } }); }}>
          <Text style={styles.smallButtonText}>查看本局棋谱</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" style={[styles.smallButton, styles.ghost]}
          onPress={() => { setMenu(false); setConfirmLeave(true); }}>
          <Text style={[styles.smallButtonText, { color: colors.danger }]}>{snapshot.host ? '解散房间' : '离开房间'}</Text>
        </Pressable>
      </View>
    </Sheet>

    <Sheet visible={confirmLeave} onClose={() => setConfirmLeave(false)} alert>
      <View style={styles.sheet}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>{snapshot.host ? '解散房间？' : '离开房间？'}</Text>
        <Text style={styles.muted}>{game && game.phase !== 'finished' && snapshot.role === 'player' ? '对局中请先认输或等对局结束。' : snapshot.host ? '房间会立即关闭。' : '确定离开当前房间？'}</Text>
        <View style={styles.row}>
          <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow]} onPress={() => setConfirmLeave(false)}>
            <Text style={styles.smallButtonText}>取消</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={[styles.smallButton, styles.grow, styles.ghost]} onPress={() => {
            setConfirmLeave(false);
            void session?.leave();
          }}>
            <Text style={[styles.smallButtonText, { color: colors.danger }]}>确认</Text>
          </Pressable>
        </View>
      </View>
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
  return origin + roomDestination(snapshot, lan);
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

function SeatCard({ styles, colors, snapshot, side, left, active, running }: {
  styles: Styles; colors: AppAppearance; snapshot: RoomSnapshot; side: Color;
  left: number; active: boolean; running: boolean;
}) {
  const random = !snapshot.players && snapshot.settings.hostColor === 'random';
  const label = random ? (side === 'red' ? '房主' : '对手') : (side === 'red' ? '红方' : '黑方');
  const player = snapshot.players?.[side];
  const host = side === (random ? 'red' : snapshot.settings.hostColor);
  const member = snapshot.members.find(item => player ? item.id === player.id : item.role === 'player' && item.host === host);
  const name = player?.nickname ?? member?.nickname ?? `等待${label}`;
  const online = member?.connected ?? false;
  const me = member?.id === snapshot.memberId;
  return <View style={[styles.seat, active && { borderColor: colors.accent }]}>
    <View style={[styles.seatDot, { backgroundColor: random ? colors.secondaryText : side === 'red' ? colors.danger : colors.text }]}/>
    <View style={styles.flex}>
      <Text style={styles.cardTitle} numberOfLines={1}>{name}{me ? '（你）' : ''}</Text>
      <Text style={styles.muted}>
        {label}
        {member && !online ? ' · 掉线' : member && !snapshot.game ? member.ready ? ' · 已准备' : ' · 未准备' : ''}
      </Text>
    </View>
    <Text style={[styles.clock, active && styles.clockActive]}>{formatClock(left)}</Text>
    {!member && <Text style={styles.badge}>空位</Text>}
    {running && active ? <View style={[styles.liveDot, { backgroundColor: colors.accent }]}/> : null}
  </View>;
}

function Clock({ styles, colors, step, turn, turnSide, overtime, moves }: {
  styles: Styles; colors: AppAppearance; step: number; turn: number; turnSide?: Color; overtime: boolean; moves: number;
}) {
  return <View style={styles.card}>
    <View style={styles.row}>
      <Text style={styles.flex}>{turnSide ? `${turnSide === 'red' ? '红方' : '黑方'}行棋` : '对局'} · 第 {moves + 1} 手</Text>
      <Text style={[styles.muted, overtime && { color: colors.danger }]}>
        本手 {formatClock(Math.min(step, turn))}{overtime ? ' · 加时' : ''}
      </Text>
    </View>
    <View style={styles.bar}><View style={[styles.barFill, { width: `${Math.max(0, Math.min(1, turn / 60_000)) * 100}%`,
      backgroundColor: turn < 10_000 ? colors.danger : colors.accent }]}/></View>
  </View>;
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
      <Text style={styles.flex}>{member.nickname}{member.host ? ' · 房主' : ''}{member.role === 'spectator' ? ' · 观战' : ''}{member.muted ? ' · 已禁言' : ''}</Text>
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
  styles: Styles; colors: AppAppearance; label: string; value: T; options: readonly T[]; labels?: string[];
  onChange: (value: T) => void;
}) {
  return <View style={styles.field}>
    <Text style={styles.sectionLabel}>{label}</Text>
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
    <Text style={styles.flex}>{label}</Text>
    <Switch value={value} onValueChange={onChange} trackColor={{ true: colors.accent, false: colors.secondarySurface }}/>
  </View>;
}

// ------------------------------------------------------------------ 样式

type Styles = ReturnType<typeof createStyles>;

function createStyles(colors: AppAppearance) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    page: { width: '100%', maxWidth: 720, alignSelf: 'center', padding: 16, paddingBottom: 40, gap: 12 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
    title: { fontSize: 22, lineHeight: 28, fontWeight: '700', color: colors.text },
    muted: { fontSize: 13, lineHeight: 18, color: colors.secondaryText },
    hint: { fontSize: 12, lineHeight: 18, color: colors.secondaryText },
    error: { fontSize: 13, color: colors.danger },
    flex: { flex: 1 },
    grow: { flex: 1, minWidth: 78, paddingHorizontal: 6 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    iconButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
    card: { backgroundColor: colors.surface, borderRadius: 14, padding: 14, gap: 8 },
    cardTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
    sectionLabel: { fontSize: 12, fontWeight: '600', color: colors.secondaryText, textTransform: 'uppercase' },
    resumeCard: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    createCard: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.separator },
    createIcon: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.hero },
    lookup: { gap: 8, paddingTop: 4 },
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
    seat: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, backgroundColor: colors.surface,
      borderWidth: 1.5, borderColor: 'transparent' },
    seatDot: { width: 10, height: 10, borderRadius: 5 },
    clock: { fontSize: 20, fontWeight: '700', color: colors.secondaryText, fontVariant: ['tabular-nums'] },
    clockActive: { color: colors.text },
    badge: { fontSize: 11, color: colors.secondaryText, backgroundColor: colors.secondarySurface, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
    liveDot: { width: 8, height: 8, borderRadius: 4 },
    boardWrap: { position: 'relative', alignItems: 'center' },
    pauseMask: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center',
      justifyContent: 'center', gap: 6, backgroundColor: colors.backdrop, borderRadius: 12 },
    pauseTitle: { fontSize: 18, fontWeight: '700', color: colors.onAccent },
    pauseBody: { fontSize: 13, color: colors.onAccent, textAlign: 'center', paddingHorizontal: 24 },
    actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    bar: { height: 6, borderRadius: 3, backgroundColor: colors.secondarySurface, overflow: 'hidden' },
    barFill: { height: '100%', borderRadius: 3 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    tinyButton: { paddingHorizontal: 8, paddingVertical: 4 },
    tinyText: { fontSize: 12, color: colors.accent },
    chatScroll: { maxHeight: 260 },
    chatLine: { fontSize: 14, lineHeight: 20, color: colors.text, paddingVertical: 3 },
    chatMine: { color: colors.accent },
  });
}
