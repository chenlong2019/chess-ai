import { parentPort, workerData } from 'node:worker_threads';
import { analyze, type SearchPosition } from '../../../modules/jieqi-engine/ai/engine.ts';

// A private deal is never part of workerData. The deadline includes worker startup.
const { position, until }: { position: SearchPosition; until: number } = workerData;
parentPort!.postMessage(analyze(position, { timeMs: Math.max(0, until - Date.now()) }).best);
