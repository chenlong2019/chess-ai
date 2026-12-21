/**
 * 联网对弈的 React 胶水层：服务连接、会话订阅、倒计时插值、棋谱落库。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { BoardState, GridPoint } from '../types';
import { insertRecordIfAbsent } from '../recordLibrary';
import type { SavedRecord } from '../recordLibrary.types';
import {
  emptyRoomSnapshot, formatElapsed, RoomSession, type RoomSnapshot,
} from './session';
import {
  guessOrigin, normalizeOrigin, readOrigin, RoomsError, RoomsService, saveOrigin,
  type RoomIdentity, type StoredSeat,
} from './service';
import type { ArchivedGame, RoomVariant } from './protocol';
import type { RoomBoard } from './board';

export type ServiceStatus = 'loading' | 'ready' | 'error';

export interface RoomsHandle {
  service: RoomsService;
  guest: RoomIdentity | null;
  origin: string;
  status: ServiceStatus;
  error: string;
  /** 连接（或切换）服务地址；返回是否可用。 */
  connect: (input?: string) => Promise<boolean>;
}

export function useRoomsService(lan: boolean, variant: RoomVariant = 'xiangqi'): RoomsHandle {
  const [service, setService] = useState(() => new RoomsService(lan ? guessOrigin() : undefined, variant));
  const [guest, setGuest] = useState<RoomIdentity | null>(null);
  const [status, setStatus] = useState<ServiceStatus>('loading');
  const [error, setError] = useState('');
  const attempt = useRef<AbortController | null>(null);
  const address = useRef('');

  const load = useCallback(async (input?: string) => {
    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    try {
      if (lan) {
        const target = input !== undefined ? normalizeOrigin(input) : address.current || await readOrigin();
        if (controller.signal.aborted) return false;
        if (!target) throw new RoomsError('BAD_REQUEST');
        address.current = target;
      }
      const next = new RoomsService(lan ? address.current : undefined, variant);
      const session = await next.identity(controller.signal);
      if (controller.signal.aborted) return false;
      setService(next);
      if (lan) void saveOrigin(next.origin);
      setGuest(session);
      setStatus('ready');
      return true;
    } catch (failure) {
      if (controller.signal.aborted) return false;
      if (lan && address.current) setService(new RoomsService(address.current));
      setError(failure instanceof RoomsError ? failure.code : 'NETWORK');
      setStatus('error');
      return false;
    }
  }, [lan, variant]);

  useEffect(() => {
    void load();
    return () => { attempt.current?.abort(); };
  }, [load]);

  const connect = (input?: string) => {
    setStatus('loading');
    setError('');
    setGuest(null);
    return load(input);
  };

  return { service, guest, origin: service.origin, status, error, connect };
}

const noopSubscribe = () => () => {};

/** 一个房间界面对应一个会话；组件卸载即释放连接。 */
export function useRoomSession(service: RoomsService | null, guest: RoomIdentity | null) {
  const session = useMemo(
    () => (service && guest ? new RoomSession(service, guest) : null),
    [service, guest],
  );
  useEffect(() => () => { session?.dispose(); }, [session]);
  const subscribe = useCallback(
    (listener: () => void) => (session ? session.subscribe(listener) : noopSubscribe()),
    [session],
  );
  const snapshotOf = useCallback(() => (session ? session.getSnapshot() : emptyRoomSnapshot), [session]);
  const snapshot = useSyncExternalStore(subscribe, snapshotOf, snapshotOf);
  return { session, snapshot };
}

/** 只在需要走字的时候每 200 毫秒推一帧，避免整页重渲染。 */
export function useNow(active: boolean, interval = 200) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [active, interval]);
  return now;
}

/** 会话快照 → 现有棋盘组件的入参。 */
export function boardStateOf(
  board: RoomBoard, last: RoomSnapshot['lastMove'], selected: GridPoint | null, targets: GridPoint[],
): BoardState {
  return {
    turn: board.turn,
    pieces: board.pieces,
    selected,
    legalTargets: targets,
    lastMove: last
      ? { from: { col: last.from[0], row: last.from[1] }, to: { col: last.to[0], row: last.to[1] } }
      : undefined,
  };
}

/**
 * 把服务端棋谱存档写进本机棋谱库（与单机/人机棋谱同一个库，可复盘）。
 * id 用 gameId 派生，重复保存不会产生多份。
 */
export async function saveOnlineRecord(archive: ArchivedGame, me?: string) {
  const { red, black } = archive.players;
  const annotations = { ...archive.record.annotations };
  const aiSteps = new Set(archive.aiSteps);
  archive.record.moves.forEach((_, index) => {
    const step = index + 1;
    const ms = archive.moveTimesMs?.[index];
    const note = [aiSteps.has(step) && 'AI 走棋', ms != null && `用时 ${formatElapsed(ms)}`].filter(Boolean).join(' · ');
    if (note) annotations[step] = [annotations[step], note].filter(Boolean).join('\n');
  });
  const result = archive.outcome?.result;
  const mine = me === red.nickname || me === red.id ? 'red' : me === black.nickname || me === black.id ? 'black' : null;
  const outcome: SavedRecord['result'] =
    !result || result === '*' ? '已结束'
      : result === '1/2-1/2' ? '和棋'
        : mine ? ((result === '1-0') === (mine === 'red') ? '胜利' : '失败')
          : '已结束';
  const record: SavedRecord = {
    id: `online-${archive.gameId}`,
    folderId: null,
    saved: Date.now(),
    title: `联网对弈 ${red.nickname} 对 ${black.nickname}`,
    plies: archive.step,
    body: JSON.stringify({
      ...archive.record,
      annotations,
      pgnHeaders: {
        Event: '联网对弈', Red: red.nickname, Black: black.nickname,
        Result: archive.outcome?.result ?? '*', GameId: archive.gameId,
      },
    }),
    result: outcome,
    player: mine === 'red' ? red.nickname : mine === 'black' ? black.nickname : undefined,
  };
  // Reopening the finished room must preserve any notes already edited in review.
  await insertRecordIfAbsent(record);
  return record.id;
}

export type { RoomSnapshot, StoredSeat };
