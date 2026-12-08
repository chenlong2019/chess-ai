import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { listBatches, readCompletedRecord } from './selfplay-library.mjs';

const root = resolve(process.env.CHESS_SELFPLAY_ROOT ?? (process.platform === 'win32' ? 'D:/复盘' : 'play/learning'));
const host = process.env.CHESS_CPP_HOST ?? '0.0.0.0';
const port = Number(process.env.CHESS_SELFPLAY_PORT ?? 8788);

createServer(async (req, res) => {
  function reply(status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }
  try {
    const origin = req.headers.origin;
    if (origin) {
      const page = new URL(origin);
      if (!['http:', 'https:'].includes(page.protocol) || page.hostname !== new URL('http://' + req.headers.host).hostname) {
        return reply(403, { error: '请通过相同主机名访问页面和棋谱服务' });
      }
      res.setHeader('Access-Control-Allow-Origin', page.origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method !== 'GET') return reply(405, { error: '请使用 GET 读取棋谱' });
    if (req.url === '/api/selfplay') return reply(200, await listBatches(root));
    const route = /^\/api\/selfplay\/([^/]+)\/(pair-\d+-red-[ab])$/.exec(req.url);
    if (route) {
      const record = await readCompletedRecord(root, decodeURIComponent(route[1]), route[2]);
      if (record) return reply(200, record);
    }
    return reply(404, { error: '未找到已完成的棋谱' });
  } catch (error) {
    console.error('读取自对弈棋谱失败', error.message);
    reply(500, { error: '读取自对弈棋谱失败' });
  }
}).listen(port, host, () => console.log(`自对弈棋谱 http://${host}:${port}  ${root}`));
