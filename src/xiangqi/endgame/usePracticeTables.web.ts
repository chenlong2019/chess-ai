import { useEffect, useState } from 'react';
import type { PieceColor } from '../types';
import { prepareTables } from './builtin.web';
import { readBoard } from './library';

export function usePracticeTables(setup:string | undefined, turn:PieceColor) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{key:string; ok:boolean}>();
  const key = `${turn}:${setup}:${attempt}`;
  useEffect(()=>{
    if (!setup) return;
    let active = true;
    prepareTables(readBoard(setup),turn).then(
      ()=>{ if (active) setResult({key,ok:true}); },
      ()=>{ if (active) setResult({key,ok:false}); },
    );
    return ()=>{ active=false; };
  },[key,setup,turn]);
  return {ready:!setup || (result?.key===key && result.ok),failed:result?.key===key && !result.ok,
    retry:()=>setAttempt(value=>value+1)};
}
