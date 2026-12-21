import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { requestAnalysis, requestCpp, requestPikafish, usesCpp, usesPikafish } from '../analysisClient';
import type { Input, Jobs } from '../analysisJobs';

export type RoomAIEngine = 'pikafish' | 'cpp' | 'js';
export interface RoomAIChoice { value: RoomAIEngine; label: string }
export interface RoomAIPreference { engine: RoomAIEngine; timeMs: number }

export const roomAIMaxTimeMs = 1000;
export const roomAITimeOptions = [200, 500, 800, roomAIMaxTimeMs] as const;
export const roomAIOnline = Platform.OS === 'web';
const preferenceKey = 'xiangqi.rooms.ai-preference';

export const roomAIChoices: readonly RoomAIChoice[] = roomAIOnline
  ? [{ value: 'pikafish', label: '在线 Pikafish' }]
  : [
      ...(usesPikafish ? [{ value: 'pikafish' as const, label: 'Pikafish' }] : []),
      ...(usesCpp ? [{ value: 'cpp' as const, label: 'C++' }] : []),
      { value: 'js' as const, label: 'JS' },
    ];

export function defaultRoomAIPreference(): RoomAIPreference {
  return { engine: roomAIChoices[0].value, timeMs: roomAIMaxTimeMs };
}

export function normalizeRoomAIPreference(value: unknown, choices = roomAIChoices): RoomAIPreference {
  const raw = value && typeof value === 'object' ? value as { engine?: unknown; timeMs?: unknown } : {};
  const engine = choices.find(choice => choice.value === raw.engine)?.value ?? choices[0].value;
  const requested = typeof raw.timeMs === 'number' && Number.isFinite(raw.timeMs) ? raw.timeMs : roomAIMaxTimeMs;
  const timeMs = roomAITimeOptions.reduce((best, option) =>
    Math.abs(option - requested) < Math.abs(best - requested) ? option : best, roomAIMaxTimeMs);
  return { engine, timeMs };
}

export async function readRoomAIPreference(): Promise<RoomAIPreference> {
  try {
    const raw = await AsyncStorage.getItem(preferenceKey);
    return raw ? normalizeRoomAIPreference(JSON.parse(raw)) : defaultRoomAIPreference();
  } catch { return defaultRoomAIPreference(); }
}

export function saveRoomAIPreference(preference: RoomAIPreference) {
  return AsyncStorage.setItem(preferenceKey, JSON.stringify(normalizeRoomAIPreference(preference))).catch(() => {});
}

/** Reserve a small transport margin and never spend more than 1000 ms on a room AI move. */
export function constrainRoomAITime(timeMs: number, remainingMs: number) {
  const available = Math.max(50, Math.floor(remainingMs - 350));
  return Math.max(50, Math.min(roomAIMaxTimeMs, Math.round(timeMs), available));
}

export async function requestRoomAIMove(engine: RoomAIEngine, input: Input, signal: AbortSignal): Promise<Jobs['move']> {
  const timeMs = Math.max(50, Math.min(roomAIMaxTimeMs, Math.round(input.timeMs ?? roomAIMaxTimeMs)));
  // Web never falls back to a browser or native engine: it always calls the online Pikafish service.
  const selected = roomAIOnline ? 'pikafish' : engine;
  if (selected === 'pikafish') {
    return requestPikafish({ ...input, timeMs, book: false, cloudBook: undefined }, signal);
  }
  if (selected === 'cpp' && usesCpp) {
    return requestCpp({ ...input, timeMs, book: false, cloudBook: undefined }, signal);
  }
  return requestAnalysis('move', { ...input, timeMs, book: true, cloudBook: undefined, gameplaySearch: true }, undefined, signal);
}
