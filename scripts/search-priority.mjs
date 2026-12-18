import {createHash} from 'node:crypto';
import {createReadStream, statSync} from 'node:fs';

export async function engineFingerprint(files, options = []) {
  // Pin the files for this service lifetime. Reload the service when changing weights.
  const stamp = () => files.filter(Boolean).map(file => {
    const st = statSync(file, {bigint:true});
    return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
  }).join('|');
  const initial = stamp();
  const hash = createHash('sha256').update(JSON.stringify(options));
  for (const file of files.filter(Boolean)) {
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(file)) digest.update(chunk);
    hash.update(digest.digest());
  }
  const current = () => {
    try { return stamp() === initial; } catch { return false; }
  };
  if (!current()) throw Error('引擎文件在启动期间发生变化');
  return {engineBuild:hash.digest('hex'), current};
}

// One background reservation per engine. Reserve before awaiting pool startup.
// The foreground retains its original pool limits and cancellation policy.
export class SearchPriority {
  #background;
  #foreground = 0;
  async enter(req, controller) {
    const background = req.headers['x-xq-background'] === '1' && !req.headers.origin &&
      ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    if (background) {
      if (this.#foreground || this.#background) return null;
      const {promise,resolve}=Promise.withResolvers();
      this.#background={controller,promise};
      return {background, release:()=>{this.#background=undefined;resolve();}};
    }
    this.#foreground++;
    const previous=this.#background;
    if (previous) {
      previous.controller.abort('PREEMPTED');
      await previous.promise;
    }
    return {background, release:()=>{this.#foreground--;}};
  }
}
