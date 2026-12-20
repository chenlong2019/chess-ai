import { marked } from 'marked';
import { posix } from 'node:path';
import { illustrations } from './catalog.mjs';

// A changed boundary must stop the build, never silently publish the rest of the file.
export function excerpt(source, { from, until, omit = [] } = {}) {
  const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  function boundary(title) {
    const matches = lines.flatMap((line, i) => /^#{2,3} /.test(line) && line.replace(/^#+ /, '').trim() === title ? [i] : []);
    if (matches.length !== 1) throw Error(`章节边界缺失或重名：${title}`);
    return matches[0];
  }
  const start = from ? boundary(from) : 0;
  const end = until ? boundary(until) : lines.length;
  if (start >= end) throw Error('文档节选范围无效');
  for (const [left, right] of omit) {
    const a = boundary(left), b = boundary(right);
    if (a < start || a >= b || b > end) throw Error(`排除范围无效：${left}`);
    lines.fill('', a, b);
  }
  return lines.slice(start, end).join('\n').trim();
}

// Pandoc simple tables use display columns, not JS string offsets. CJK occupies two columns.
function fixedCells(line, columns) {
  const cells = columns.map(() => '');
  let index = 0, x = 0;
  for (const char of line) {
    if (x >= columns[index + 1]) index++;
    cells[index] += char;
    x += /[\u2e80-\u9fff\uff01-\uff60]/u.test(char) ? 2 : 1;
  }
  return cells.map(cell => cell.trim());
}

function pipeTable(rows) {
  const result = rows.map(row => '| ' + row.map(cell => cell.replaceAll('|', '\\|')).join(' | ') + ' |');
  result.splice(1, 0, '|' + '---|'.repeat(rows[0].length));
  return '\n' + result.join('\n') + '\n';
}

function normalizeTables(source, tabs) {
  const lines = source.split('\n');
  const output = [];
  for (let i = 0; i < lines.length; i++) {
    if (tabs && lines[i].includes('\t')) {
      const rows = [lines[i].split('\t')];
      while (lines[i + 1]?.includes('\t')) rows.push(lines[++i].split('\t'));
      output.push(pipeTable(rows));
    } else if (!tabs && /^  -{3,}(?: +-+)+\s*$/.test(lines[i + 1])) {
      const columns = Array.from(lines[i + 1].matchAll(/-+/g), m => m.index);
      const rows = [fixedCells(lines[i++], columns)];
      const border = output.at(-1);
      if (/^  -{16,}$/.test(border)) {
        output.pop();
        const end = lines.indexOf(border, i + 1);
        if (end === -1) throw Error('缺少表格结束边界');
        while (++i < end) if (lines[i].trim()) rows.push(fixedCells(lines[i], columns));
      } else while (lines[i + 1]?.trim()) rows.push(fixedCells(lines[++i], columns));
      output.push(pipeTable(rows));
    } else output.push(lines[i]);
  }
  return output.join('\n');
}

function normalizeReport(source) {
  let number = 1;
  const report = source.split('\n').slice(1).map(line => {
    if (line.startsWith('#chatgpt-mermaid-')) return '> 流程摘要：完成当前深度搜索后，检查上一轮结果与最佳着法变化。满足条件时分别验证旧首选、新首选；验证未完成则保留上一轮结果，通过验证后再接受新首选。';
    if (/^\d+\.\d+ /.test(line)) return `\n### ${line}\n`;
    if (line.startsWith(`${number}. `) && !line.endsWith('。')) {
      number++;
      return `\n## ${line}\n`;
    }
    return line;
  }).join('\n').replace(/\\\[\n([\s\S]*?)\n\\\]/g, (_, expression) => `\n\`\`\`text\n${expression.replaceAll('\\times', ' ×').replaceAll('\\min', 'min')}\n\`\`\`\n`);
  return normalizeTables(report, true);
}

export function markdown(source, id, file, targets) {
  if (id === 'scheduler' || id === 'controls') source = normalizeTables(source, false);
  if (id === 'root-verification') source = normalizeReport(source);
  if (id === 'scheduler-start') source = source.replace(/授权用受保护的管理连接运行[^\n]*?对应撤销命令为 `revoke-domain`。/, '')
    .replace('启动、授权、备份和回滚见 [README](../README.md)。', '');
  if (id === 'scheduler-tests') source = source.replace('、`deploy/chess-admin@worker.service.d/`', '');
  source = source.replaceAll('D:\\复盘\\', './batches/').replaceAll('D:\\baseline\\engine\\', './baseline/')
    .replace('Windows 默认从 `D:\\复盘` 读取批次，其他系统默认使用', '示例批次目录为')
    .replace('127.0.0.1:8787', 'localhost:8787').replace(/^从局域网手机浏览器测试时，.*$/m, '手机测试时，网页和对局服务应使用相同的局域网主机与配套端口。');
  const tokens = marked.lexer(source);
  if (tokens[0]?.type === 'heading' && tokens[0].depth === 1) tokens.shift();
  const depth = tokens.some(token => token.type === 'heading' && token.depth === 1) ? 1 : 2;
  const links = new Set();
  function inline(parts) {
    return parts.map(part => {
      if (part.type === 'br' || (part.type === 'html' && /^<br\s*\/?>$/i.test(part.raw))) return '\n';
      if (part.type === 'html') return '';
      if (part.type === 'link') {
        const path = posix.join(posix.dirname(file), part.href.split('#')[0]);
        const target = targets.get(path);
        if (target && target !== id) links.add(target);
      }
      if (part.tokens) return inline(part.tokens);
      return part.text ?? '';
    }).join('').trim();
  }
  const sections = [];
  const intro = [];
  let blocks = intro;
  function render(items, marker = '') {
    for (const token of items) {
      if (token.type === 'heading') {
        const text = inline(token.tokens);
        if (token.depth === depth) {
          blocks = [];
          sections.push({ title: text, blocks });
        } else blocks.push({ type: 'heading', text });
      } else if (token.type === 'table') {
        blocks.push({ type: 'table', rows: [token.header, ...token.rows].map(row => row.map(cell => inline(cell.tokens))) });
      } else if (token.type === 'code') {
        blocks.push({ type: 'code', lang: token.lang || 'text', text: token.text });
      } else if (token.type === 'list') {
        token.items.forEach((item, i) => render(item.tokens, item.task ? item.checked ? '☑ ' : '☐ ' : token.ordered ? `${token.start + i}. ` : '• '));
      } else if (token.type === 'blockquote') {
        blocks.push({ type: 'quote', text: inline(token.tokens) });
      } else if (token.type === 'paragraph' || token.type === 'text') {
        const image = token.tokens?.length === 1 && token.tokens[0];
        if (id === 'multiplayer' && image?.type === 'image' && Object.hasOwn(illustrations, image.href)) {
          blocks.push({ type: 'image', name: image.href, text: image.text });
          continue;
        }
        const text = token.tokens ? inline(token.tokens) : token.text;
        if (text) blocks.push({ type: 'text', text: marker + text });
        marker = '';
      } else if (!['space', 'hr', 'def', 'html', 'checkbox'].includes(token.type)) throw Error(`未处理的文档内容：${token.type}`);
    }
  }
  render(tokens);
  // Two design documents use headings of equal depth for a group and its first child.
  for (let i = sections.length - 2; i >= 0; i--) {
    if (!sections[i].blocks.length) {
      sections[i + 1].title = `${sections[i].title} · ${sections[i + 1].title}`;
      sections.splice(i, 1);
    }
  }
  if (!sections.length) sections.push({ title: '正文', blocks: intro.splice(0) });
  return { intro, sections, related: [...links] };
}
