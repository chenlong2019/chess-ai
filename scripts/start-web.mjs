#!/usr/bin/env node
/**
 * 启动 Web 开发服务器，并显式开放到局域网。
 *
 * - `--host lan`：让 Metro / HMR / manifest 都使用局域网 IP，而不是 localhost
 * - 加大 Node 堆：这台机器内存紧张时 V8 扩 semi-space 会 OOM（exit 134）
 * - 单 worker：降低 dev 打包峰值内存
 *
 * 用法：
 *   npm run web:lan
 *   PORT=19000 npm run web:lan          # 换端口
 *   EXPO_HOST=localhost npm run web:lan # 只想本机访问
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = resolve(root, 'node_modules', 'expo', 'bin', 'cli');
const port = process.env.PORT ?? '8081';
const host = process.env.EXPO_HOST ?? 'lan';

const nodeOptions = [
  process.env.NODE_OPTIONS,
  '--max-old-space-size=8192',
  '--max-semi-space-size=64',
]
  .filter(Boolean)
  .join(' ');

console.log(`[web] host=${host} port=${port}`);
console.log(`[web] NODE_OPTIONS=${nodeOptions}`);

const child = spawn(
  process.execPath,
  [cli, 'start', '--web', '--host', host, '--port', port, '--max-workers', '1'],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: nodeOptions },
  },
);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
