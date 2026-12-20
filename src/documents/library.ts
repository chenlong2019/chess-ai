import content from './generated/library.json';

export type Block =
  | { type: 'text' | 'heading' | 'quote'; text: string }
  | { type: 'code'; text: string; lang: string }
  | { type: 'image'; name: 'room-entry.png' | 'lan-rooms.png'; text: string }
  | { type: 'table'; rows: string[][] };
export type Section = { title: string; blocks: Block[]; operation?: string };
export type Article = {
  id: string;
  title: string;
  category: string;
  summary: string;
  intro: Block[];
  sections: Section[];
  related: string[];
};

export const library = content as Article[];
export const categories = [...new Set(library.map(doc => doc.category))];
export const byId = new Map(library.map(doc => [doc.id, doc]));
export const isDraft = (doc: Article) => doc.category === '产品设计' || doc.category === '系统架构'
  || ['optimization', 'instrumentation', 'root-verification'].includes(doc.id);

export function blockText(block: Block) {
  return block.type === 'table' ? block.rows.map(row => row.join(' ')).join(' ') : block.text;
}

export function sectionNumber(value: string | undefined, total: number) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= total ? n - 1 : 0;
}

type Match = { doc: Article; index: number; snippet: string; rank: number };
const normalize = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
const cache = new Map<string, string[]>();

// Build the full-text index on the first search, not at app startup.
export function search(docs: Article[], query: string): Match[] {
  const term = normalize(query);
  const results: Match[] = [];
  for (const doc of docs) {
    const meta = [doc.title, doc.summary, doc.category].map(normalize);
    const rank = meta.findIndex(value => value.includes(term));
    if (rank !== -1) {
      results.push({ doc, index: 0, snippet: doc.summary, rank });
      continue;
    }
    if (!cache.has(doc.id)) {
      cache.set(doc.id, doc.sections.map(({ blocks }, i) => (i ? blocks : [...doc.intro, ...blocks])
        .map(blockText).join(' ').replace(/\s+/g, ' ').trim()));
    }
    const bodies = cache.get(doc.id)!;
    const heading = doc.sections.findIndex(s => normalize(s.title).includes(term));
    const index = heading >= 0 ? heading : bodies.findIndex(text => text.toLowerCase().includes(term));
    if (index < 0) continue;
    const text = bodies[index];
    const start = Math.max(0, text.toLowerCase().indexOf(term) - 18);
    const snippet = heading >= 0 ? doc.sections[index].title
      : `${start ? '…' : ''}${text.slice(start, start + 92)}${text.length > start + 92 ? '…' : ''}`;
    results.push({ doc, index, snippet, rank: heading >= 0 ? 3 : 4 });
  }
  return results.sort((a, b) => a.rank - b.rank);
}
