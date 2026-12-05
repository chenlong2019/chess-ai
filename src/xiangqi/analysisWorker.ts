import { compute } from './analysisJobs';
import type { Input, Jobs } from './analysisJobs';

self.onmessage = ({ data }: MessageEvent<{ id: number; kind: keyof Jobs; input: Input; reportProgress?: boolean }>) => {
  const { id, kind, input } = data;
  self.postMessage({ id, result: compute(kind, input, true, data.reportProgress ? progress => self.postMessage({ id, progress }) : undefined) });
};
