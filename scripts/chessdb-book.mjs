import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createCloudBookLookup } from '../src/xiangqi/cloudBook.ts';
export { cloudBookPhase, queryCloudBook } from '../src/xiangqi/cloudBook.ts';

const run = promisify(execFile);

export async function checkBookMove(engine, board, turn, move, reversible, signal) {
  const {origin, first, moves} = reversible;
  const {stdout} = await run(engine, ['bookcheck', board, turn, move, origin, first, moves.join('') || '-'],
    {signal, windowsHide:true, maxBuffer:1024});
  return stdout.trim() === 'ok';
}

export function createBookLookup(transport) {
  if (transport !== 'http' && transport !== 'https') throw Error('Invalid ChessDB transport');
  const lookup = createCloudBookLookup(transport);
  return input => lookup({...input, allowed:(move, signal) =>
    checkBookMove(input.engine, input.board, input.turn, move, input.reversible, signal)});
}
