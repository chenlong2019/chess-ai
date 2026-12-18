import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prerenderHome } from './prerender-home.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);

export async function buildWeb(destination = 'web-build/site') {
  const out = resolve(root, destination);
  if (!out.startsWith(join(root,'web-build') + sep)) throw Error('Expected a directory under web-build');
  const result = spawnSync(process.execPath, [require.resolve('expo/bin/cli'),
    'export', '--platform', 'web', '--output-dir', out, '--max-workers', '3'], {
    cwd:root, windowsHide:true, stdio:'inherit',
    env:{ ...process.env, CI:'1', EXPO_PUBLIC_CHESS_CPP_URL:'/chess-cpp',
      EXPO_PUBLIC_PIKAFISH_URL:'/pikafish', EXPO_PUBLIC_CHESS_RECORDS_URL:'/records-service' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('Web export failed');
  // Old deployments can still serve their original wasm for cached clients.
  await rm(join(out,'canvaskit.wasm'), {force:true});
  const entry = join(out,'index.html');
  const html = await prerenderHome(out, await readFile(entry,'utf8'));
  await writeFile(entry, html);
  console.log(`Pre-rendered home page (${Buffer.byteLength(html)} bytes)`);
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await buildWeb(process.argv[2]);
