import type { Input, Jobs } from '../analysisJobs';

export async function searchService(endpoint: string, input: Input, signal: AbortSignal, hintDepth?: number, send:typeof fetch=fetch): Promise<Jobs['move']> {
  const budget = hintDepth === undefined ? input.timeMs ?? 5000 : 0;
  const workers = input.arena?.threads ?? input.cppThreads ?? 'auto';
  const cloudBook = hintDepth === undefined ? input.cloudBook : undefined;
  const response = await send(endpoint + '/api/search', {method:'POST', headers:{'Content-Type':'application/json'},
    signal, body:JSON.stringify({board:input.board, turn:input.red ? 'red' : 'black', banned:input.banned,
      ply:input.ply, reversible:input.reversible, quietPlies:input.reversible?.moves.length,
      history:input.history?.slice(-128).map(h => h.toString(16)), threads:workers,
      endgameHint:hintDepth === undefined ? input.endgameHint : undefined,
      tablebase:hintDepth === undefined ? input.tablebase : undefined,
      blindTest:input.blindTest,
      book:cloudBook !== undefined, cloudBook, ...(hintDepth === undefined ? {timeMs:budget, gameplaySearch:input.gameplaySearch} : {hintDepth})})});
  const data = await response.json();
  if (!response.ok) throw Error(data.error || `HTTP ${response.status}`);
  if (input.blindTest && (data.blindTest !== true || data.graph || data.tablebase || data.book || data.endgameHint !== undefined || data.teacherHint !== undefined))
    throw Error('当前 C++ 服务不支持无库测试，请更新服务');
  if (data.engine !== 'chess-cpp' || typeof data.move !== 'string' || !/^[0-8][0-9][0-8][0-9]$/.test(data.move))
    throw Error('C++ 未返回有效着法');
  const graphProof = data.graph && Number.isSafeInteger(data.graph.positions) && data.graph.positions >= 0 &&
    typeof data.graph.cached === 'boolean' && (data.graph.distance === null || (Number.isSafeInteger(data.graph.distance) && data.graph.distance >= 0));
  if (data.graph !== undefined && !graphProof) throw Error('C++ 返回的残局结果无效');
  if (hintDepth !== undefined && (data.hintDepth !== hintDepth || data.book !== undefined ||
      data.depth < 0 || data.depth > hintDepth ||
      (data.depth !== hintDepth && data.proven !== true && !graphProof)))
    throw Error('Incomplete hint search');
  const [fx,fy,tx,ty] = Array.from(data.move as string, Number);
  if (data.teacherHint!==undefined && (!input.tablebase || hintDepth!==undefined || input.endgameHint!==undefined ||
      data.graph || data.book || data.tablebase || typeof data.teacherHint!=='string' || !/^[0-8]\d[0-8]\d$/.test(data.teacherHint)))
    throw Error('C++ 返回的教师排序信息无效');
  if (data.tablebase !== undefined) {
    const hit=data.tablebase;
    const verified=hit?.proofNodes!==undefined;
    if (!input.tablebase || hintDepth!==undefined || !hit || ![-1,0,1].includes(hit.outcome) ||
        (hit.distance!==null && (!hit.outcome || !Number.isInteger(hit.distance) || hit.distance<1 ||
          hit.distance+(input.reversible?.moves.length??0)>60)) ||
        (verified && (hit.distance!==null || !Number.isInteger(hit.proofNodes) || hit.proofNodes<1 || hit.proofNodes>2048)) ||
        data.graph || data.book || data.score!==null || data.depth!==0 || data.nodes!==(hit.proofNodes??0) || data.threads!==Number(verified))
      throw Error('C++ 返回的精确残局表结果无效');
    return {best:{fx,fy,tx,ty},timing:{path:'cpp',budget,tablebase:hit,searchMs:data.elapsedMs,nodes:data.nodes}};
  }
  if (data.book !== undefined) {
    const accepted = cloudBook !== undefined && data.book === 'chessdb-' + cloudBook;
    if (!accepted || data.score !== null || data.depth !== 0 || data.nodes !== 0 || data.threads !== 0)
      throw Error('C++ 返回的云库着法无效');
    return {best:{fx,fy,tx,ty}, timing:{path:'cpp',budget,book:data.book}};
  }
  if (!Number.isFinite(data.score) || !Number.isInteger(data.depth)) throw Error('C++ 未返回有效评分');
  return {best:{fx,fy,tx,ty,score:data.score,depth:data.depth}, timing:{path:'cpp',budget,
    workers:data.threads, graph:data.graph, searchMs:data.elapsedMs,
    ...(data.teacherHint!==undefined ? {teacherHint:data.teacherHint} : {}),
    ...(data.endgameHint !== undefined && data.endgameHint === input.endgameHint ? {endgameHint:data.endgameHint} : {}),
    nodes:Number.isSafeInteger(data.nodes) && data.nodes >= 0 ? data.nodes : undefined,
    ...(hintDepth === undefined ? {} : {proven:data.proven === true || !!data.graph})}};
}

