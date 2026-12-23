import type { Side } from '../../modules/jieqi-engine/rules';

export const engines = {
  auto: { label: '自动', detail: '优先经典 C++，离线用 JS' },
  js: { label: 'JS · 经典', detail: '本机计算，按揭子概率搜索' },
  'jq2-js': { label: 'JS · JQ2', detail: '本机采样模拟，按局面估值' },
  cpp: { label: 'C++ · 经典', detail: 'V2.2 概率搜索，全明时逐层加深' },
  basic: { label: 'C++ · 入门', detail: 'JQ2 模拟，主要比较双方子力' },
  static: { label: 'C++ · 进阶', detail: 'JQ2 模拟，兼顾位置与将帅安全' },
  tactical: { label: 'C++ · 高级', detail: 'JQ2 模拟，额外搜索吃子和杀棋' },
} as const;

export type EngineId = keyof typeof engines;
export type SimulationProfile = Exclude<EngineId, 'auto' | 'js' | 'cpp'>;
export type CppProfile = Exclude<EngineId, 'auto' | 'js' | 'jq2-js'>;
export type EnginePair = Readonly<Record<Side, EngineId>>;
export const automatic: EnginePair = { red: 'auto', black: 'auto' };
export const engineIds = Object.keys(engines) as EngineId[];

export function isCpp(id: EngineId): id is CppProfile {
  return id !== 'auto' && id !== 'js' && id !== 'jq2-js';
}
export const cppIds = engineIds.filter(isCpp);

export function isSimulation(id: unknown): id is SimulationProfile {
  return id === 'jq2-js' || id === 'basic' || id === 'static' || id === 'tactical';
}

// A damaged or newer preference only affects the side that cannot be read.
export function readEngines(value: unknown): EnginePair {
  if (!value || typeof value !== 'object') return automatic;
  const item = value as Partial<EnginePair>;
  const valid = (id?: EngineId) => id && engineIds.includes(id) ? id : 'auto';
  return { red: valid(item.red), black: valid(item.black) };
}
