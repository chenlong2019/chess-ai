import { analyze } from '../../modules/jieqi-engine/ai/engine';
import { analyze as analyzeV2 } from '../../modules/jieqiv2-engine/js/engine';
import type { SearchInput } from './aiSearch';

self.onmessage = ({ data }: MessageEvent<{ input: SearchInput; until: number }>) => {
  const { input, until } = data;
  const timeMs = Math.max(0, until - Date.now());
  self.postMessage('view' in input ? analyzeV2(input.view, { timeMs }) : analyze(input.position, { timeMs }));
};
self.postMessage('ready');
