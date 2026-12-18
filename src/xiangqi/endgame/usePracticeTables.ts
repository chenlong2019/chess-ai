import type { PieceColor } from '../types';

// Native tables are already available synchronously.
export function usePracticeTables(_setup:string | undefined, _turn:PieceColor) {
  return {ready:true,failed:false,retry:()=>{}};
}
