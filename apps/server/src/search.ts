import type { Store } from './store.js';

export interface SearchBookHit { id: string; title: string; genre: string; premise: string; updatedAt: string }
export interface SearchChapterHit { id: string; bookId: string; bookTitle: string; title: string; position: number; snippet: string; archived: boolean }
export interface SearchEntryHit { id: string; bookId: string; bookTitle: string; kind: string; kindLabel: string; title: string; snippet: string; status: string }
export interface WorkspaceSearchResult { query: string; books: SearchBookHit[]; chapters: SearchChapterHit[]; entries: SearchEntryHit[]; total: number }

const KIND_LABELS: Record<string, string> = {
  character: '人物', location: '地点', item: '道具', organization: '组织', scene: '场景',
  rule: '规则', event: '事件', foreshadow: '伏笔', plan: '规划', note: '便签',
  relation: '图谱关系', state: '状态变化',
};

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&').toLowerCase();
}

function snippet(text: string, query: string, radius = 34): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  const index = compact.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return compact.length > radius * 2 ? `${compact.slice(0, radius * 2)}…` : compact;
  const start = Math.max(0, index - radius);
  const end = Math.min(compact.length, index + query.length + radius);
  return `${start > 0 ? '…' : ''}${compact.slice(start, end)}${end < compact.length ? '…' : ''}`;
}

function parsePayload<T>(value: unknown): T | null {
  if (typeof value !== 'string') return null;
  try { return JSON.parse(value) as T; } catch { return null; }
}

interface BookRow { id: string; title: string; genre: string; premise: string; updated_at: string }
interface ChapterSearchRow { id: string; book_id: string; book_title: string; title: string; outline: string; plain_text: string; position: number; archived_at: string | null }
interface EntryRow { id: string; book_id: string; payload: string; status: string; book_title: string }
interface AtlasRow { id: string; book_id: string; payload: string; book_title: string }
interface StoryPayload { id?: string; title?: string; content?: string; aliases?: string[]; kind?: string; status?: string; attributes?: Record<string, string> }
interface RelationPayload { label?: string; description?: string }
interface StatePayload { nodeId?: string; summary?: string; changes?: Record<string, string> }

export function searchWorkspace(store: Store, rawQuery: string): WorkspaceSearchResult {
  const query = rawQuery.trim();
  const empty: WorkspaceSearchResult = { query, books: [], chapters: [], entries: [], total: 0 };
  if (!query) return empty;
  const needle = query.toLowerCase();
  const pattern = `%${escapeLike(query)}%`;

  const books = (store.db.prepare(
    "SELECT id,title,genre,premise,updated_at FROM books WHERE lower(title) LIKE ? ESCAPE '\\' OR lower(genre) LIKE ? ESCAPE '\\' OR lower(premise) LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT 12",
  ).all(pattern, pattern, pattern) as BookRow[]).map((row): SearchBookHit => ({
    id: row.id, title: row.title, genre: row.genre, premise: row.premise, updatedAt: row.updated_at,
  }));

  const chapterRows = store.db.prepare(
    "SELECT c.id,c.book_id,c.title,c.outline,c.plain_text,c.position,c.archived_at,b.title AS book_title FROM chapters c JOIN books b ON b.id=c.book_id WHERE (lower(c.title) LIKE ? ESCAPE '\\' OR lower(c.outline) LIKE ? ESCAPE '\\' OR lower(c.plain_text) LIKE ? ESCAPE '\\') ORDER BY c.updated_at DESC LIMIT 40",
  ).all(pattern, pattern, pattern) as ChapterSearchRow[];
  const chapters: SearchChapterHit[] = chapterRows.map((row) => {
    const source = row.plain_text.toLowerCase().includes(needle) ? row.plain_text
      : row.outline.toLowerCase().includes(needle) ? row.outline : row.title;
    return {
      id: row.id, bookId: row.book_id, bookTitle: row.book_title, title: row.title,
      position: row.position, snippet: snippet(source, query), archived: row.archived_at !== null,
    };
  }).sort((left, right) => Number(left.archived) - Number(right.archived));

  const entries: SearchEntryHit[] = [];
  const storyRows = store.db.prepare(
    "SELECT e.id,e.book_id,e.payload,e.status,b.title AS book_title FROM story_entries e JOIN books b ON b.id=e.book_id WHERE e.status <> 'withdrawn'",
  ).all() as EntryRow[];
  const nodeTitles = new Map<string, string>();
  for (const row of storyRows) {
    const payload = parsePayload<StoryPayload>(row.payload);
    if (!payload) continue;
    const title = payload.title ?? '';
    nodeTitles.set(row.id, title);
    const aliases = Array.isArray(payload.aliases) ? payload.aliases : [];
    const attributes = payload.attributes && typeof payload.attributes === 'object' ? Object.values(payload.attributes).join(' ') : '';
    const haystack = [title, ...aliases, payload.content ?? '', attributes].join('\n').toLowerCase();
    if (!haystack.includes(needle)) continue;
    const source = (payload.content ?? '').toLowerCase().includes(needle) ? (payload.content ?? '') : `${title}${aliases.length ? `（${aliases.join('、')}）` : ''}`;
    const kind = payload.kind ?? 'note';
    entries.push({
      id: row.id, bookId: row.book_id, bookTitle: row.book_title, kind, kindLabel: KIND_LABELS[kind] ?? '资料',
      title, snippet: snippet(source, query), status: row.status,
    });
  }

  try {
    const relationRows = store.db.prepare(
      'SELECT a.id,a.book_id,a.payload,b.title AS book_title FROM atlas_relations a JOIN books b ON b.id=a.book_id',
    ).all() as AtlasRow[];
    for (const row of relationRows) {
      const payload = parsePayload<RelationPayload>(row.payload);
      const label = payload?.label ?? '';
      const description = payload?.description ?? '';
      if (!`${label}\n${description}`.toLowerCase().includes(needle)) continue;
      entries.push({
        id: row.id, bookId: row.book_id, bookTitle: row.book_title, kind: 'relation', kindLabel: KIND_LABELS.relation!,
        title: label || '未命名关系', snippet: snippet(description || label, query), status: 'confirmed',
      });
    }
    const stateRows = store.db.prepare(
      'SELECT a.id,a.book_id,a.payload,b.title AS book_title FROM atlas_states a JOIN books b ON b.id=a.book_id',
    ).all() as AtlasRow[];
    for (const row of stateRows) {
      const payload = parsePayload<StatePayload>(row.payload);
      const summary = payload?.summary ?? '';
      const changes = payload?.changes && typeof payload.changes === 'object' ? Object.values(payload.changes).join(' ') : '';
      if (!`${summary}\n${changes}`.toLowerCase().includes(needle)) continue;
      const nodeTitle = nodeTitles.get(payload?.nodeId ?? '') ?? '状态';
      entries.push({
        id: row.id, bookId: row.book_id, bookTitle: row.book_title, kind: 'state', kindLabel: KIND_LABELS.state!,
        title: `状态 · ${nodeTitle}`, snippet: snippet(summary || changes, query), status: 'confirmed',
      });
    }
  } catch { /* Atlas tables are optional for older workspaces. */ }

  const limitedEntries = entries.slice(0, 20);
  return { query, books, chapters, entries: limitedEntries, total: books.length + chapters.length + limitedEntries.length };
}
