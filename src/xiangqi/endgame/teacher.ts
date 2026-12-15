import type { Answer } from './training';

type TeacherScores = {
  sha256:string;
  config:{version:number; perspective:string; budgets:number[]};
  estimates:Record<string,Record<string,(string|number)[]>>;
};

/** For the practice feedback panel only. Never infer a verdict, expected
 * result or recommendation from the teacher's two forced-move searches. */
export function estimateText(scores:TeacherScores, source:string, answer:Answer, canHold=false) {
  if (answer.verdict!=='unknown' || answer.actual!==undefined || !answer.code || scores.sha256!==source ||
      scores.config.version!==1 || scores.config.perspective!=='sideToMove') return;
  const values=scores.estimates[answer.id]?.[answer.code];
  if (!values || values.length!==3) return;
  const [unit,a,b]=values;
  if (typeof a!=='number' || typeof b!=='number' || !Number.isSafeInteger(a) || !Number.isSafeInteger(b) ||
      Math.sign(a)!==Math.sign(b)) return;
  const red=answer.id[0]==='r';
  if (unit==='mate' && a!==0) {
    if (canHold && a<0) return;
    const side=red===(a>0)?'红':'黑';
    return a===b ? `教师两次均报${side}方 ${Math.abs(a)} 回合杀，尚未证明。`
      : `教师估计${side}方有杀，两次为 ${Math.abs(a)} 和 ${Math.abs(b)} 回合，尚未证明。`;
  }
  if (unit!=='cp') return;
  const signed=(n:number)=>n>0?'+'+n:String(n);
  const side=red?'红':'黑';
  return `教师估分（${side}方视角）${a===b?`两次均为 ${signed(a)}`:`${signed(a)}、${signed(b)}`} cp。正分利${side}，仅供参考。`;
}
