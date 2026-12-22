// 开发用的本机服务。每次启动已经编译好的命令行引擎，重新编译后下一手即可使用新文件。
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../modules/jieqi-engine/', import.meta.url));
const binary = process.platform === 'win32' ? 'jieqi-ai.exe' : 'jieqi-ai';
const maxInput = 16384;
const loopback = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/;

function executable() {
  if (process.env.JIEQI_CPP_EXE) return resolve(process.env.JIEQI_CPP_EXE);
  const build = ['', 'Release'].map(dir => resolve(directory, 'build/release', dir, binary)).find(path => existsSync(path));
  if (build) return build;
  const index = resolve(directory, 'release/index.json');
  if (existsSync(index)) {
    const versions = JSON.parse(readFileSync(index, 'utf8'));
    const latest = versions.findLast(v => v.platform === process.platform && v.arch === process.arch && v.sha256[binary]);
    if (latest) return resolve(directory, 'release', `v${latest.version}`, binary);
  }
  throw Error('没有找到揭棋引擎，请先执行 npm run jieqi:build 或设置 JIEQI_CPP_EXE');
}

export function createJieqiServer(exe = executable()) {
  if (!existsSync(exe)) throw Error(`找不到揭棋引擎 ${exe}`);
  let active = 0;
  const server = createServer({ requestTimeout: 5000 }, (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    const fail = (status, code) => {
      req.resume();
      res.writeHead(status);
      res.end(JSON.stringify({ code }));
    };
    const { origin, host } = req.headers;
    if (!loopback.test(`http://${host}`) || (origin !== undefined && !loopback.test(origin))) return fail(403, 'ORIGIN');
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'GET' && req.url === '/health') return res.end(JSON.stringify({ engine: 'jieqi-cpp', active }));
    if (req.url !== '/analyze') return fail(404, 'NOT_FOUND');
    if (req.method !== 'POST') return fail(405, 'POST_REQUIRED');
    if (req.headers['content-type']?.split(';')[0] !== 'text/plain') return fail(415, 'EXPECTED_JQ1');
    if (Number(req.headers['content-length']) > maxInput) return fail(413, 'TOO_LARGE');
    let body = '';
    req.setEncoding('latin1');
    req.on('data', chunk => {
      if (res.writableEnded) return;
      if (body.length + chunk.length > maxInput) return fail(413, 'TOO_LARGE');
      body += chunk;
    });
    req.on('end', () => {
      if (res.writableEnded || res.destroyed) return;
      // 限制为单行、单次、最多一秒的搜索。其余字段由引擎的 JQ1 解析器校验。
      const match = /^JQ1 (\d{1,4}) (?:[1-9]|1[0-6]) [\x20-\x7e]+\n?$/.exec(body);
      if (!match || Number(match[1]) > 1000) return fail(400, 'INVALID_JQ1');
      if (active >= 2) return fail(429, 'BUSY');
      active++;
      const child = execFile(exe, ['--analyze'], {
        windowsHide: true, timeout: Number(match[1]) + 500, maxBuffer: 512 * 1024,
        env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
      }, (error, stdout) => {
        active--;
        if (res.destroyed || res.writableEnded) return;
        if (error?.code === 1) return fail(400, 'INVALID_JQ1');
        if (error) return fail(503, 'ENGINE_FAILED');
        res.end(stdout);
      });
      res.on('close', () => { if (!res.writableEnded) child.kill(); });
      child.stdin.on('error', () => {}); // 引擎提前退出时由上方回调统一处理。
      child.stdin.end(body);
    });
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exe = executable();
  const port = Number(process.env.JIEQI_CPP_PORT ?? 8789);
  const server = createJieqiServer(exe);
  server.listen(port, '127.0.0.1', () => {
    console.log(`揭棋 C++ 服务 http://127.0.0.1:${server.address().port}/health\n${exe}`);
  });
}
