import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { catalog, illustrations } from './catalog.mjs';
import { contract, example } from './contracts.mjs';
import { excerpt, markdown } from './markdown.mjs';
import { openapi, sources } from './openapi.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = join(root, 'src/documents/generated/library.json');
const apiOutput = join(dirname(output), 'openapi.json');
const entries = catalog.flatMap(([category, list]) => list.map(([id, title, summary, file, options]) =>
  ({ category, id, title, summary, file, options })));
const targets = new Map(entries.map(({ file, id }) => [file, id]));
const byName = new Map(entries.filter(e => e.file.startsWith('admin/contracts/')).map(e => [e.file.split('/').at(-1), e.id]));
for (const [name, id] of byName) targets.set(`docs/改进文档/服务端架构/${name}`, id);

async function readIllustrations() {
  const folder = dirname(entries.find(e => e.id === 'multiplayer').file);
  return Promise.all(Object.entries(illustrations).map(async ([name, digest]) => {
    if (!/^[a-z-]+\.png$/.test(name)) throw Error('插图文件名无效');
    const bytes = await readFile(join(root, folder, name));
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error(`请先审核替换后的插图：${name}`);
    return { path: join(dirname(output), name), bytes };
  }));
}

export async function readSource(file) {
  if (!sources.has(file) && !entries.some(entry => entry.file === file)) throw Error('文件不在公开清单内');
  const admin = file.startsWith('admin/');
  const repo = admin ? join(root, '../chess-admin') : root;
  const local = file.replace(/^admin\//, '');
  if (!/^(docs|contracts)\/.+\.(md|yaml|json)$/.test(local) || /(^|\/)\.\.?\/|\\/.test(local)) throw Error('非法文档路径');
  const folder = await realpath(join(repo, local.split('/')[0]));
  const path = await realpath(join(repo, local));
  if (!path.startsWith(folder + sep)) throw Error('文档路径越界');
  return readFile(path, 'utf8');
}

export function checkPublic(value, parent = '') {
  const forbidden = /(?:\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[A-Z]:[\\/]|\/(?:var\/lib|home|etc|root)\/|\/git\/|ssh-(?:rsa|ed25519)|-----BEGIN [\w ]*PRIVATE KEY|postgres(?:ql)?:\/\/|\bBearer\s+[\w.-]{12,}|(?:password|token|secret|api[_-]?key)["']?\s*[:=]\s*["'][^"']{6,}["']|#chatgpt-mermaid|<\/?(?:script|iframe|style)\b)/i;
  if (typeof value === 'string') {
    if (forbidden.test(value) || /dist\/admin\.js|\/internal\/|deploy\/chess-admin|\b(?:grant|revoke)-domain\b/.test(value)) {
      throw Error('存在疑似非公开内容，请复核源文档');
    }
  } else if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) {
      if (parent !== 'x-errors' && typeof child === 'string' && /(?:password|token|ticket|secret|api[_-]?key|authorization|cookie|scope|invite)$/i.test(name)
        && !/^<[A-Za-z_]+>$/.test(child) && !(name === 'scope' && child === '0'.repeat(64))) {
        throw Error('存在疑似非公开的示例凭据，请使用占位符');
      }
      checkPublic(child, name);
    }
  }
}

export async function build() {
  const docs = [];
  for (const { id, title, category, summary, file, options } of entries) {
    try {
      if (!/^[a-z][a-z0-9-]*$/.test(id) || docs.some(d => d.id === id)) throw Error(`无效或重复的文档 ID：${id}`);
      const source = await readSource(file);
      const body = file.endsWith('.md') ? markdown(excerpt(source, options), id, file, targets)
        : file.endsWith('.yaml') ? contract(load(source))
        : file.endsWith('.openapi.json') ? contract(JSON.parse(source)) : example(JSON.parse(source));
      if (!body.sections.length || body.sections.some(s => !s.blocks.length || !s.title)) throw Error('文档或章节为空');
      const doc = { id, title, category, summary, ...body };
      checkPublic(doc);
      docs.push(doc);
    } catch (error) {
      throw Error(`${file}：${error.message}`);
    }
  }
  return docs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const docs = await build();
  const spec = await openapi(readSource);
  checkPublic(spec);
  const api = JSON.stringify(spec, null, 2) + '\n';
  const images = await readIllustrations();
  const content = JSON.stringify(docs, null, 2) + '\n';
  if (process.argv[2] === '--write') {
    await mkdir(dirname(output), { recursive: true });
    for (const { path, bytes } of images) await writeFile(path, bytes);
    await writeFile(output, content);
    await writeFile(apiOutput, api);
  } else if (process.argv[2] === '--check') {
    for (const { path, bytes } of images) if (!(await readFile(path)).equals(bytes)) throw Error('文档插图不同步');
    if ((await readFile(output, 'utf8')).replaceAll('\r\n', '\n') !== content) throw Error('文档已变更，请运行 npm run docs:sync 并审核差异');
    if ((await readFile(apiOutput, 'utf8')).replaceAll('\r\n', '\n') !== api) throw Error('接口已变更，请运行 npm run docs:sync 并审核差异');
  } else throw Error('请指定 --write 或 --check');
  console.log(`${catalog.length} 类 / ${docs.length} 篇 / ${docs.reduce((n, doc) => n + doc.sections.length, 0)} 章 / ${Math.ceil(Buffer.byteLength(content) / 1024)} KiB`);
  console.log(`OpenAPI ${spec.openapi} / ${Object.values(spec.paths).flatMap(Object.keys).length} 个操作 / ${Object.keys(spec.components.schemas).length} 个模型`);
}
