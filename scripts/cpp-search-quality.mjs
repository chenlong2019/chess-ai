// Keep the server's opt-in switches and the arena's per-player switches identical.
export const qualityFlags = {
  threatOrdering: '--threat-ordering',
  cycleSearch: '--cycle-search',
  tacticalVerification: '--tactical-verification',
};

export function searchExperiments(value = '') {
  const list = value.trim();
  if (!list || list === 'off') return [];
  if (list === 'all') return Object.keys(qualityFlags);
  const names = new Set(list.split(',').map(s => s.trim()));
  for (const name of names) {
    if (!Object.hasOwn(qualityFlags, name))
      throw Error(`CHESS_CPP_SEARCH_QUALITY 只支持 off、all 或以下项目的逗号分隔列表 ${Object.keys(qualityFlags).join('、')}`);
  }
  return [...names];
}
