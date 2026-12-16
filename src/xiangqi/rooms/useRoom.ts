/**
 * 联网对弈的 React 胶水层：服务连接、会话订阅、倒计时插值、棋谱落库。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { BoardState, GridPoint } from '../types';
import { saveRecord } from '../recordLibrary';
import type { SavedRecord } from '../recordLibrary.types';
import {
  emptyRoomSnapshot, RoomSession, type RoomSnapshot,
} from './session';
import {
  guessOrigin, normalizeOrigin, readGuest, readOrigin, RoomsError, RoomsService, saveOrigin,
  type StoredSeat,
} from './service';
import type { ArchivedGame, GuestSession } from './protocol';

export type ServiceStatus = 'loading' | 'ready' | 'error';

export interface RoomsHandle {
  service: RoomsService;
  guest: GuestSession | null;
  origin: string;
  status: ServiceStatus;
  error: string;
  /** 连接（或切换）服务地址；返回是否可用。 */
  connect: (input?: string) => Promise<boolean>;
}

/**
 * 服务地址 + 客人身份。地址默认跟着当前访问的主机走，也可手填覆盖；
 * 客人身份按地址分别缓存（服务端会话只存在于单台机器内存里）。
 */
export function useRoomsService(): RoomsHandle {
  const [origin, setOrigin] = useState(() => guessOrigin());
  const [guest, setGuest] = useState<GuestSession | null>(null);
  const [status, setStatus] = useState<ServiceStatus>('loading');
  const [error, setError] = useState('');
  const originRef = useRef(origin);
  useEffect(() => { originRef.current = origin; }, [origin]);
  const service = useMemo(() => new RoomsService(origin), [origin]);

  const connect = useCallback(async (input?: string) => {
    const target = input === undefined || input === '' ? originRef.current : normalizeOrigin(input);
    if (!target) { setError('BAD_REQUEST'); setStatus('error'); return false; }
    const next = new RoomsService(target);
    setStatus('loading');
    setError('');
    try {
      await next.health();
      const session = await next.guest(undefined, await readGuest(next.origin));
      await saveOrigin(next.origin);
      setOrigin(next.origin);
      setGuest(session);
      setStatus('ready');
      return true;
    } catch (failure) {
      setError(failure instanceof RoomsError ? failure.code : 'NETWORK');
      setStatus('error');
      return false;
    }
  }, []);

  useEffect(() => { void readOrigin().then(saved => connect(saved)); }, [connect]);

  return { service, guest, origin, status, error, connect };
}

const noopSubscribe = () => () => {};

/** 一个房间界面对应一个会话；组件卸载即释放连接。 */
export function useRoomSession(service: RoomsService | null, guest: GuestSession | null) {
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
  snapshot: RoomSnapshot, selected: GridPoint | null, targets: GridPoint[],
): BoardState {
  const last = snapshot.lastMove;
  return {
    turn: snapshot.board.turn,
    pieces: snapshot.board.pieces,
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
      pgnHeaders: {
        Event: '联网对弈', Red: red.nickname, Black: black.nickname,
        Result: archive.outcome?.result ?? '*', GameId: archive.gameId,
      },
    }),
    result: outcome,
    player: mine === 'red' ? red.nickname : mine === 'black' ? black.nickname : undefined,
  };
  await saveRecord(record);
  return record.id;
}

export type { RoomSnapshot, StoredSeat };
