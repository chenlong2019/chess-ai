import { analyze, type SearchPosition } from '../../modules/jieqi-engine/ai/engine';

self.onmessage = ({ data }: MessageEvent<{ position: SearchPosition; until: number }>) => {
  const { position, until } = data;
  self.postMessage(analyze(position, { timeMs: Math.max(0, until - Date.now()) }));
};
