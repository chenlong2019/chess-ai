// 开发用的本机服务。每次启动已经编译好的命令行引擎，重新编译后下一手即可使用新文件。
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jieqiExecutable } from './jieqi-executable.mjs';

const loopback = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/;
const childEnv = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};

// The original JQ2 build already supported these policies under individual CLI
// flags. Check its version once, without sending any user position or retrying a move.
const v100 = { basic: ['--basic'], static: ['--local-depth', '0', '--quiescence', '0'], tactical: [] };
function jq2Protocol(path) {
  if (!path) return null;
  try {
    const report = JSON.parse(execFileSync(path, ['--opening', '--analyze', '--ms', '0'], {
      windowsHide: true, encoding: 'utf8', timeout: 2000, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'],
    }));
    if (report.engine === 'jieqiv2' && report.profile === 'tactical') return 'named';
    if (report.engine === 'jieqiv2' && report.version === '1.0.0') return 'v100';
  } catch { /* Report the unavailable engine once, when starting the service. */ }
  console.warn(`JQ2 未能启动，请检查构建文件 ${path}`);
  return null;
}

export function createJieqiServer(exe = jieqiExecutable(), jq2 = jieqiExecutable(true)) {
  if (!exe && !jq2) throw Error('请先运行 npm run jieqi:build 或 npm run jieqiv2:build');
  for (const path of [exe, jq2]) if (path && !existsSync(path)) throw Error(`找不到揭棋引擎 ${path}`);
  const protocolV2 = jq2Protocol(jq2);
  if (!exe && !protocolV2) throw Error('没有可用的揭棋引擎');
  const profiles = [...(exe ? ['cpp'] : []), ...(protocolV2 ? Object.keys(v100) : [])];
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
    if (req.method === 'GET' && req.url === '/health') return res.end(JSON.stringify({ engine: 'jieqi-cpp', active, profiles }));
    const v2 = /^\/analyze\/jq2\/(basic|static|tactical)\/([1-9]\d{0,2}|1000)$/.exec(req.url);
    if (req.url !== '/analyze' && !v2) return fail(404, 'NOT_FOUND');
    if (req.method !== 'POST') return fail(405, 'POST_REQUIRED');
    const engine = v2 ? protocolV2 && jq2 : exe;
    if (!engine) return fail(503, 'ENGINE_UNAVAILABLE');
    const protocol = v2 ? 'JQ2' : 'JQ1';
    // JQ2 includes all public move events, including irreversible moves.
    const maxInput = v2 ? 96 * 1024 : 16384;
    if (req.headers['content-type']?.split(';')[0] !== 'text/plain') return fail(415, `EXPECTED_${protocol}`);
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
      // 只接受当前游戏的单行视角。档位和用时单独限制，不能传入任意 CLI 参数。
      const match = v2 ? /^JQ2 15 120 ([01]) \1 \d{1,3} 0 -1 [01] [\d -]+\n?$/.exec(body)
        : /^JQ1 (\d{1,4}) (?:[1-9]|1[0-6]) [\x20-\x7e]+\n?$/.exec(body);
      if (!match) return fail(400, `INVALID_${protocol}`);
      const timeMs = Number(v2 ? v2[2] : match[1]);
      if (timeMs > 1000) return fail(400, `INVALID_${protocol}`);
      if (active >= 2) return fail(429, 'BUSY');
      active++;
      const args = ['--analyze'];
      if (v2) args.push(...(protocolV2 === 'v100' ? v100[v2[1]] : ['--profile', v2[1]]), '--ms', v2[2]);
      const child = execFile(engine, args, {
        windowsHide: true, timeout: timeMs + 500, maxBuffer: 512 * 1024, env: childEnv,
      }, (error, stdout) => {
        active--;
        if (res.destroyed || res.writableEnded) return;
        if (error?.code === 1) return fail(400, `INVALID_${protocol}`);
        if (error) return fail(503, 'ENGINE_FAILED');
        if (v2 && protocolV2 === 'v100') {
          try {
            const report = JSON.parse(stdout);
            if (report.version === '1.0.0' && report.engine === 'jieqiv2' && !('profile' in report)) {
              return res.end(JSON.stringify({ ...report, profile: v2[1] }));
            }
          } catch { return fail(503, 'ENGINE_FAILED'); }
        }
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
  const exe = jieqiExecutable(), jq2 = jieqiExecutable(true);
  const port = Number(process.env.JIEQI_CPP_PORT ?? 8789);
  const server = createJieqiServer(exe, jq2);
  server.listen(port, '127.0.0.1', () => {
    console.log(`揭棋 C++ 服务 http://127.0.0.1:${server.address().port}/health\n经典 ${exe ?? '未构建'}\nJQ2 ${jq2 ?? '未构建'}`);
  });
}
