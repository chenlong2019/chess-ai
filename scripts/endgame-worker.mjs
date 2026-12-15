import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// One request at a time per process. Reuse idle processes and their graphs.
const pool = [];
export function graphQuery(exe, line, ms, signal, args=[]) {
  // The graph and the paged tablebase have distinct protocols and caches.
  const key=JSON.stringify([exe,...args]);
  let slot = pool.find(s => s.key===key && !s.request);
  if (!slot) {
    const child = spawn(exe, args, {windowsHide:true,stdio:['pipe','pipe','inherit']});
    slot = {key,child,request:null};
    const owner = slot;
    pool.push(owner);
    const discard = () => {
      const i=pool.indexOf(owner);
      if (i>=0) pool.splice(i,1);
      owner.request?.(null);
    };
    child.once('error', discard);
    child.once('exit', discard);
    child.stdin.on('error', discard);
    createInterface({input:child.stdout}).on('line',msg=>owner.request?.(msg));
  }
  return new Promise(resolve => {
    const stop = () => {
      const i=pool.indexOf(slot);
      if (i>=0) pool.splice(i,1);
      slot.child.kill();
      slot.request?.(null);
    };
    const timer=setTimeout(stop,args.length ? ms : ms+500);
    slot.request = msg => {
      slot.request=null;
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      resolve(msg);
    };
    signal.addEventListener('abort',stop,{once:true});
    if (signal.aborted) stop();
    else slot.child.stdin.write(line+'\n');
  });
}
