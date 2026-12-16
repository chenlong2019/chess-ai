#!/usr/bin/env node
/**
 * 启动局域网房间服务（services/rooms）。
 *
 * 房间服务用到 Node 原生 TypeScript 剥离与 node:sqlite，必须 Node 24+；
 * 本机默认 node 是 22，因此这里自动挑一个 24.x 的 node 来跑。
 *
 * 用法：
 *   npm run rooms:serve
 *   ROOMS_PORT=8083 npm run rooms:serve
 *   ROOMS_DB=:memory: npm run rooms:serve   # 不落盘，纯调试
 *   ROOMS_NODE=/path/to/node npm run rooms:serve
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = resolve(root, 'services', 'rooms', 'src', 'main.ts');
const port = process.env.ROOMS_PORT ?? '8083';

const major = Number(process.versions.node.split('.')[0]);

function fromNvm() {
  const homes = [process.env.NVM_HOME, 'D:/software/nvm', process.env.HOME && `${process.env.HOME}/.nvm/versions/node`]
    .filter(Boolean);
  const found = [];
  for (const home of homes) {
    if (!existsSync(home)) continue;
    for (const name of readdirSync(home)) {
      if (!/^v2[4-9]\./.test(name)) continue;
      for (const binary of ['node.exe', 'bin/node']) {
        const path = `${home}/${name}/${binary}`;
        if (existsSync(path)) found.push(path);
      }
    }
  }
  return found;
}

function versionOf(node) {
  const result = spawnSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}

const candidates = [process.env.ROOMS_NODE, ...(major >= 24 ? [process.execPath] : []), ...fromNvm()]
  .filter(Boolean);

let node = '';
for (const candidate of candidates) {
  const version = versionOf(candidate);
  if (version && Number(version.split('.')[0]) >= 24) { node = candidate; break; }
}

if (!node) {
  console.error('[rooms] 找不到 Node 24+。房间服务需要原生 TS 与 node:sqlite。');
  console.error('[rooms] 可用 ROOMS_NODE=/path/to/node24 指定，或先 nvm use 24。');
  process.exit(1);
}

const addresses = Object.values(networkInterfaces())
  .flat()
  .filter(item => item && item.family === 'IPv4' && !item.internal)
  .map(item => item.address);

console.log(`[rooms] node ${versionOf(node)} (${node})`);
console.log(`[rooms] 监听 0.0.0.0:${port}，数据库 ${process.env.ROOMS_DB ?? 'services/rooms/data/rooms.sqlite'}`);
for (const address of addresses) {
  console.log(`[rooms] 手机同 WiFi 可填服务地址 http://${address}:${port}`);
}
console.log('[rooms] 首次局域网访问若被拦截，请放行当前 node.exe 的入站 TCP 端口');

const child = spawn(node, [entry], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, ROOMS_PORT: port },
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', code => process.exit(code ?? 0));
