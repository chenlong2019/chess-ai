import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { jieqiExecutable } from '../../../scripts/jieqi-executable.mjs';

export function executable(target = 'jieqiv2-ai') {
  if (target === 'jieqiv2-ai') {
    const path = jieqiExecutable(true);
    if (path) return path;
  }
  const bin = target + (process.platform === 'win32' ? '.exe' : '');
  for (const dir of ['build/release', 'build/release/Release']) {
    const file = fileURLToPath(new URL(`../${dir}/${bin}`, import.meta.url));
    if (existsSync(file)) return file;
  }
  throw Error(`找不到 ${bin}，请先运行 npm run jieqiv2:build`);
}

// Keep the C++ process warm. One request at a time, no game state on the command line.
export function batch(args, detailed = false, legacy = false, override) {
  const path = override ?? (legacy ? executable('jq2-reference') : executable());
  const processHandle = spawn(path, legacy ? [] : ['--batch', ...args, ...(detailed ? ['--analyze'] : [])], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: processHandle.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let failed;
  const done = once(processHandle, 'close').catch(error => { failed = error; return [-1]; });
  processHandle.stdin.on('error', () => {});
  return {
    async search(input) {
      if (failed) throw failed;
      assert.ok(!processHandle.stdin.destroyed, '引擎进程已退出');
      processHandle.stdin.write(input);
      const line = await lines.next();
      assert.equal(line.done, false, '引擎未返回对局报告');
      return JSON.parse(line.value);
    },
    async close() {
      processHandle.stdin.end();
      const [code] = await done;
      if (failed) throw failed;
      assert.equal(code, 0, '引擎进程异常退出');
    },
  };
}
