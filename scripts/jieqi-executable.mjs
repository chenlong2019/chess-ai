import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Only use binaries selected by the local environment, never by a request path.
export function jieqiExecutable(v2 = false) {
  const override = v2 ? process.env.JIEQIV2_CPP_EXE : process.env.JIEQI_CPP_EXE;
  if (override) return resolve(override);
  const name = v2 ? 'jieqiv2' : 'jieqi';
  const binary = `${name}-ai${process.platform === 'win32' ? '.exe' : ''}`;
  const build = fileURLToPath(new URL(`../modules/${name}-engine/build/release/`, import.meta.url));
  for (const dir of ['', 'Release']) {
    const file = resolve(build, dir, binary);
    if (existsSync(file)) return file;
  }
  const archive = fileURLToPath(new URL('../modules/jieqi-engine/release/', import.meta.url));
  const folder = v2 ? resolve(archive, 'jieqiv2') : archive;
  const index = resolve(folder, 'index.json');
  if (existsSync(index)) {
    const latest = JSON.parse(readFileSync(index, 'utf8')).findLast(v =>
      v.platform === process.platform && v.arch === process.arch && v.sha256[binary]);
    if (latest) return resolve(folder, `v${latest.version}`, binary);
  }
  return null;
}
