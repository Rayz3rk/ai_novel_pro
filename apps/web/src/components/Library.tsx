import { deferred } from './Deferred';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type MouseEvent } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, ArrowUpRight, BookOpen, ChevronDown, ChevronRight, Database, Flame, LoaderCircle, MoreHorizontal, PenLine, Plus, Search, Settings2, Sparkle, Trash2, TrendingUp, UserRound } from 'lucide-react';
import type { Book, WorkspaceBackup } from '@shujian/contracts';
import { api, downloadUrl, errorMessage, type AuthUser, type SearchEntryHit, type SearchChapterHit, type WritingStats, type WorkspaceSearchResult } from '../lib/api';
import { AccountDialog } from './AccountDialog';
import { BookForm } from './BookForm';
import { Dialog } from './Dialog';

const BackupDesk = deferred(async () => (await import('./BackupDesk')).BackupDesk);
const ModelSettings = deferred(async () => (await import('./ModelSettings')).ModelSettings);

const StorageSettings = deferred(async () => (await import('./StorageSettings')).StorageSettings);

interface Props {
  books: Book[]; loading: boolean; error: string | null; onRefresh: () => Promise<void>;
  onOpen: (book: Book) => Promise<void>; onOpenChapter: (bookId: string, chapterId: string) => Promise<void>;
  user: AuthUser; remoteAccess: boolean; onLogout: () => Promise<void>;
}
const number = (value: number) => new Intl.NumberFormat('zh-CN').format(value);
const date = (value: string) => new Date(value).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });

export function Library({ books, loading, error, onRefresh, onOpen, onOpenChapter, user, remoteAccess, onLogout }: Props) {
  const [backupsOpen, setBackupsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [modelSettings, setModelSettings] = useState(false);
  const [storageSettings, setStorageSettings] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Book | null>(null);
  const [deleteTitle, setDeleteTitle] = useState('');
  const [editing, setEditing] = useState<Book | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState<WorkspaceBackup | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stats, setStats] = useState<WritingStats | null>(null);
  const [searchResults, setSearchResults] = useState<WorkspaceSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);
  const trimmedQuery = query.trim();
  const filtered = books.filter((book) => [book.title, book.genre, book.premise].join(' ').toLocaleLowerCase().includes(trimmedQuery.toLocaleLowerCase()));
  const totalWords = books.reduce((sum, book) => sum + book.wordCount, 0);
  const totalChapters = books.reduce((sum, book) => sum + book.chapterCount, 0);
  const continueBook = books[0] ?? null;

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setActionError(null); setNotice(null);
    try { await action(); } catch (failure) { setActionError(errorMessage(failure)); } finally { setBusy(false); }
  };
  const closeHeaderMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.closest('details')?.removeAttribute('open');
  };

  useEffect(() => {
    let alive = true;
    api.writingStats().then((result) => { if (alive) setStats(result); }).catch(() => undefined);
    return () => { alive = false; };
  }, [books.length]);

  useEffect(() => {
    if (!trimmedQuery) { setSearchResults(null); setSearchError(null); setSearching(false); return; }
    let alive = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      api.search(trimmedQuery)
        .then((result) => { if (!alive) return; setSearchResults(result); setSearchError(null); })
        .catch((failure) => { if (!alive) return; setSearchResults(null); setSearchError(errorMessage(failure)); })
        .finally(() => { if (alive) setSearching(false); });
    }, 280);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [trimmedQuery]);

  const importFile = (event: ChangeEvent<HTMLInputElement>, backup: boolean) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void run(async () => {
      const maximumMb = backup ? 64 : 20;
      if (file.size > maximumMb * 1024 * 1024) throw new Error(`文件过大。请选择 ${maximumMb} MB 以内的${backup ? '备份' : '手稿'}文件。`);
      const text = await file.text();
      if (backup) {
        const parsed: unknown = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || !('format' in parsed) || parsed.format !== 'shujian-backup' || !('books' in parsed) || !Array.isArray(parsed.books)) throw new Error('这不是有效的书间备份文件。');
        setRestoring(parsed as WorkspaceBackup);
      } else {
        const result = await api.importText(file.name, text);
        await onRefresh(); await onOpen(result.book);
      }
    });
  };

  const openSearchEntry = async (hit: SearchEntryHit) => {
    const target = books.find((book) => book.id === hit.bookId);
    if (!target) throw new Error('这部作品不存在或已被删除。');
    await onOpen(target);
  };
  const openSearchChapter = async (hit: SearchChapterHit) => {
    await onOpenChapter(hit.bookId, hit.id);
  };
  const maxDayWords = stats ? Math.max(...stats.days.map((day) => day.words), 1) : 1;
  const todayLabel = stats?.today.slice(5).replace('-', '/') ?? '';

  return <div className="library-page">
    <header className="library-header">
      <a className="wordmark" href="#" onClick={(event) => { event.preventDefault(); setQuery(''); }} aria-label="书间书架"><span className="brand-seal">间</span><span>书间</span><span className="brand-en">SHUJIAN</span></a>
      <div className="library-header-right">
        <button className="text-button desktop-action" onClick={() => setBackupsOpen(true)}><ArrowDownToLine size={16} />备份管理</button>
        <button className="text-button desktop-action" onClick={() => setStorageSettings(true)}><Database size={16} />数据库</button>
        <button className="text-button desktop-action" aria-label="模型连接设置" onClick={() => setModelSettings(true)}><Settings2 size={16} />模型连接</button>
        <span className="local-badge desktop-action"><span />{remoteAccess ? '登录保护 · 公网访问' : '本地创作空间'}</span>
        <span className="header-divider desktop-action" />
        <button className="text-button desktop-action" onClick={() => { void run(() => downloadUrl('/api/backup', `书间备份-${new Date().toISOString().slice(0, 10)}.json`)); }} disabled={busy}><ArrowDownToLine size={16} />备份作品</button>
        <button className="text-button desktop-action" onClick={() => backupRef.current?.click()} disabled={busy}><ArrowUpFromLine size={16} />恢复备份</button>
        <span className="header-divider desktop-action" />
        <details className="mobile-header-menu">
          <summary className="text-button" aria-label="更多操作"><MoreHorizontal size={18} /><span>更多</span></summary>
          <div className="mobile-header-panel">
            <button type="button" className="text-button" onClick={(event) => { closeHeaderMenu(event); setBackupsOpen(true); }}><ArrowDownToLine size={16} />备份管理</button>
            <button type="button" className="text-button" onClick={(event) => { closeHeaderMenu(event); setStorageSettings(true); }}><Database size={16} />数据库</button>
            <button type="button" className="text-button" onClick={(event) => { closeHeaderMenu(event); setModelSettings(true); }}><Settings2 size={16} />模型连接</button>
            <button type="button" className="text-button" disabled={busy} onClick={(event) => { closeHeaderMenu(event); void run(() => downloadUrl('/api/backup', `书间备份-${new Date().toISOString().slice(0, 10)}.json`)); }}><ArrowDownToLine size={16} />备份作品</button>
            <button type="button" className="text-button" disabled={busy} onClick={(event) => { closeHeaderMenu(event); backupRef.current?.click(); }}><ArrowUpFromLine size={16} />恢复备份</button>
          </div>
        </details>
        <button className="text-button account-trigger" aria-label={`我的账号：${user.username}`} onClick={() => setAccountOpen(true)}><UserRound size={16} /><span className="account-name">{user.username}</span><span className="account-short">账号</span></button>
      </div>
    </header>
    <main className="library-main">
      <section className="library-intro">
        <div><span className="eyebrow"><span className="little-line" /> YOUR WRITING ROOM</span><h1>让故事，<br /><em>慢慢成形。</em></h1><p>留一处安静的地方，给那些还没讲完的故事。</p></div>
        <div className="intro-aside"><span className="intro-ornament">叙</span><p>每一页，<br />都算新的开始。</p><span>ONE PAGE AT A TIME</span></div>
      </section>
      {books.length > 0 && !loading && continueBook && <section className="continue-strip" aria-label="继续写作">
        <div className="continue-copy">
          <span className="eyebrow"><span className="little-line" /> PICK UP THE THREAD</span>
          <h3>最近在写《{continueBook.title}》</h3>
          <p>{continueBook.chapterCount} 章 · {number(continueBook.wordCount)} 字，从最近修改的章节接着写下去。</p>
        </div>
        <button className="button primary continue-button" disabled={busy} onClick={() => { void run(() => onOpen(continueBook)); }}><PenLine size={16} />继续写作<ArrowRight size={16} /></button>
      </section>}
      {stats && (books.length > 0 || stats.totalWords > 0) && <section className="writing-stats" aria-label="写作统计">
        <div className="stats-head">
          <span className="eyebrow"><span className="little-line" /> WRITING RHYTHM</span>
          <span className="stats-range">近 14 天 · 截至 {todayLabel}</span>
        </div>
        <div className="stats-layout">
          <div className="stats-grid">
            <div className="stat-card"><span className="stat-label"><PenLine size={14} />今日码字</span><strong>{number(stats.todayWords)}</strong><small>字</small></div>
            <div className="stat-card"><span className="stat-label"><Flame size={14} />连续创作</span><strong>{stats.streakDays}</strong><small>天</small></div>
            <div className="stat-card"><span className="stat-label"><TrendingUp size={14} />近 7 天</span><strong>{number(stats.weekWords)}</strong><small>字</small></div>
            <div className="stat-card"><span className="stat-label"><BookOpen size={14} />全书总字数</span><strong>{number(stats.totalWords)}</strong><small>字</small></div>
          </div>
          <div className="stats-chart" role="img" aria-label={`近 14 天每日码字趋势，今日 ${stats.todayWords} 字`}>
            {stats.days.map((day, index) => <div className={`stats-bar ${day.words > 0 ? 'has-words' : ''}`} key={day.day} title={`${day.day}：${number(day.words)} 字`}>
              <span className="stats-bar-track"><i style={{ height: `${day.words > 0 ? Math.max(8, Math.round(day.words / maxDayWords * 100)) : 3}%` }} /></span>
              <small>{index % 2 === 0 || index === stats.days.length - 1 ? day.day.slice(5).replace('-', '/') : ''}</small>
            </div>)}
          </div>
        </div>
      </section>}
      <section className="shelf-section" aria-labelledby="shelf-title">
        <div className="shelf-heading"><div><h2 id="shelf-title">我的作品<span>{books.length.toString().padStart(2, '0')}</span></h2><p>{books.length ? `${number(totalChapters)} 章故事，${number(totalWords)} 字积累` : '故事还未落笔，世界已经在等你。'}</p></div><div className="shelf-actions"><button className="button secondary" onClick={() => importRef.current?.click()} disabled={busy}><ArrowUpFromLine size={16} />导入旧稿</button><button className="button primary" onClick={() => setCreating(true)} disabled={busy}><Plus size={18} />新建作品</button></div></div>
        <div className="shelf-filter"><label className="search-field"><Search size={17} /><input aria-label="搜索作品、章节与资料" placeholder="搜索作品、章节正文与资料……" value={query} onChange={(event) => setQuery(event.target.value)} /><span>{books.length} 本</span></label><span className="sort-label">按最近修改排列</span></div>
        {(actionError || error) && <div className="notice error" role="alert">{actionError ?? error}<button type="button" className="text-button" onClick={() => { void onRefresh(); }}>重新连接</button></div>}
        {notice && <div className="notice success" role="status">{notice}</div>}
        {busy && <div className="busy-line" role="status"><LoaderCircle size={16} className="spin" />正在整理你的作品，请稍候……</div>}
        {trimmedQuery && !loading && <section className="search-results" aria-label="搜索结果" aria-live="polite">
          <div className="search-results-head">
            <div><span className="eyebrow">SEARCHING THE SHELF</span><h3>搜索「{trimmedQuery}」</h3></div>
            <span className="search-count">{searching ? <><LoaderCircle size={13} className="spin" />搜索中……</> : searchResults ? `找到 ${searchResults.total} 处相关内容` : ''}</span>
          </div>
          {searchError && <p className="notice error" role="alert">搜索暂时不可用：{searchError}</p>}
          {!searching && searchResults && <>
            {searchResults.chapters.length > 0 && <div className="search-group">
              <h4>章节正文<span>{searchResults.chapters.length}</span></h4>
              <div className="search-list">{searchResults.chapters.map((hit) => <button type="button" className="search-hit" key={hit.id} disabled={busy} onClick={() => { void run(() => openSearchChapter(hit)); }}>
                <div className="search-hit-top"><span className="search-badge">第 {hit.position} 章{hit.archived ? ' · 已归档' : ''}</span><strong>{hit.title}</strong><small>{hit.bookTitle}</small></div>
                <p>{hit.snippet || '（无正文摘要）'}</p>
              </button>)}</div>
            </div>}
            {searchResults.entries.length > 0 && <div className="search-group">
              <h4>故事资料与设定<span>{searchResults.entries.length}</span></h4>
              <div className="search-list">{searchResults.entries.map((hit) => <button type="button" className="search-hit" key={hit.id} disabled={busy} onClick={() => { void run(() => openSearchEntry(hit)); }}>
                <div className="search-hit-top"><span className="search-badge">{hit.kindLabel}</span><strong>{hit.title}</strong><small>{hit.bookTitle}</small></div>
                <p>{hit.snippet}</p>
              </button>)}</div>
            </div>}
            {searchResults.chapters.length === 0 && searchResults.entries.length === 0 && filtered.length === 0 && <p className="search-empty">没有在作品、章节正文和故事资料中找到相关内容。</p>}
          </>}
        </section>}
        {loading ? <div className="library-loading" role="status"><LoaderCircle className="spin" size={24} /><p>正在打开书架……</p></div> : books.length === 0 && !error ? <div className="empty-shelf">
          <div className="empty-book" aria-hidden="true"><div className="empty-book-lines" /><BookOpen size={38} strokeWidth={1} /><span>你的第一部作品</span></div><div className="empty-copy"><span className="eyebrow">一切故事，都始于落笔</span><h3>这里，等着你的第一本书。</h3><p>给它一个名字。关于人物、远方和结局，<br />我们留到写作中慢慢寻找。</p><button className="button primary" onClick={() => setCreating(true)}>写下第一个故事<ArrowUpRight size={17} /></button><button className="text-button empty-import" onClick={() => importRef.current?.click()}>已经有了手稿？从这里导入<ChevronRight size={15} /></button></div>
        </div> : filtered.length === 0 && !error ? (trimmedQuery ? null : <div className="no-results"><Search size={27} strokeWidth={1} /><h3>没有找到这本故事</h3><p>换个名字或题材试试。</p><button className="text-button" onClick={() => setQuery('')}>查看全部作品</button></div>) : <div className="books-grid">{filtered.map((book, index) => <article className="book-card" key={book.id}>
          <button className="book-cover" style={{ '--cover': book.accent } as React.CSSProperties} onClick={() => { void run(() => onOpen(book)); }} aria-label={`继续写作：${book.title}`} disabled={busy}><div className="cover-spine" /><div className="cover-inner"><span className="cover-series">书间文库 · {String(index + 1).padStart(2, '0')}</span><h3>{book.title}</h3><span className="cover-rule" /><span className="cover-genre">{book.genre || '未分类故事'}</span><span className="cover-stamp">叙事有间</span></div><span className="cover-open">继续写作<ArrowUpRight size={16} /></span></button>
          <div className="book-card-title"><h3><button onClick={() => { void run(() => onOpen(book)); }} disabled={busy}>{book.title}</button></h3><button type="button" className="icon-button" onClick={() => setEditing(book)} aria-label={`编辑作品设定：${book.title}`}><Settings2 size={16} /></button></div><button type="button" className="text-button danger-text" disabled={busy} aria-label={`删除作品：${book.title}`} onClick={() => { setDeleting(book); setDeleteTitle(''); setActionError(null); }}><Trash2 size={14} />删除作品</button><p className="book-meta">{book.chapterCount} 章<span>·</span>{number(book.wordCount)} 字</p><div className="book-progress" role="meter" aria-label={`${book.title}写作进度`} aria-valuemin={0} aria-valuemax={book.targetWords} aria-valuenow={Math.min(book.wordCount, book.targetWords)}><span style={{ width: `${Math.min(100, book.wordCount / Math.max(book.targetWords, 1) * 100)}%`, background: book.accent }} /></div><div className="book-card-foot"><span>{date(book.updatedAt)}修改</span><span>目标 {number(book.targetWords)} 字</span></div>
        </article>)}<button className="new-book-card" onClick={() => setCreating(true)}><span className="new-book-plus"><Plus size={27} strokeWidth={1} /></span><span>下一个故事</span><small>让新的世界发生</small></button></div>}
      </section>
      <footer className="library-footer"><span><Sparkle size={13} strokeWidth={1.3} />故事由你决定，每一稿都值得留下。</span><span>书间 · 作者掌舵，AI 协作</span></footer>
    </main>
    <input ref={importRef} className="sr-only" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" onChange={(event) => importFile(event, false)} aria-label="选择导入手稿" />
    <input ref={backupRef} className="sr-only" type="file" accept=".json,application/json" onChange={(event) => importFile(event, true)} aria-label="选择备份文件" />
    {backupsOpen && <BackupDesk onClose={() => setBackupsOpen(false)} onRestored={onRefresh} />}
    {accountOpen && <AccountDialog user={user} onClose={() => setAccountOpen(false)} onLogout={onLogout} />}
    {modelSettings && <ModelSettings onClose={() => setModelSettings(false)} />}
    {storageSettings && <StorageSettings onClose={() => setStorageSettings(false)} />}
    {creating && <BookForm onClose={() => setCreating(false)} onSubmit={async (input) => { const { book } = await api.createBook(input); setCreating(false); await onRefresh(); await onOpen(book); }} />}
    {editing && <BookForm book={editing} onClose={() => setEditing(null)} onSubmit={async (input) => { await api.updateBook(editing.id, input); setEditing(null); await onRefresh(); }} />}
    {deleting && <Dialog title="删除作品" subtitle={`将删除《${deleting.title}》的全部章节、版本及关联资料。删除前会自动保存一份可恢复备份。`} busy={busy} onClose={() => setDeleting(null)}>
      <div className="book-form"><label>输入作品名称以确认<input aria-label="确认删除的作品名称" value={deleteTitle} onChange={event => setDeleteTitle(event.target.value)} autoComplete="off" /></label>
      {actionError && <p className="notice error" role="alert">{actionError}</p>}
      <div className="dialog-footer"><button className="button quiet" disabled={busy} onClick={() => setDeleting(null)}>取消</button><button className="button danger" disabled={busy || deleteTitle !== deleting.title} onClick={() => { void run(async () => { await api.deleteBook(deleting.id, deleteTitle); setDeleting(null); await onRefresh(); setNotice('作品已删除。需要恢复时，可打开备份管理。'); }); }}><Trash2 size={16} />确认删除作品</button></div>
    </div></Dialog>}
    {restoring && <Dialog title="恢复作品备份" subtitle="备份中的作品将作为新作品加入书架，现有作品不会被覆盖。" onClose={() => setRestoring(null)} busy={busy}><div className="restore-summary"><BookOpen size={27} strokeWidth={1.4} /><p>备份包含 <strong>{restoring.books.length}</strong> 部作品</p><small>备份时间：{new Date(restoring.exportedAt).toLocaleString('zh-CN')}</small></div><div className="dialog-footer"><button className="button quiet" disabled={busy} onClick={() => setRestoring(null)}>取消</button><button className="button primary" disabled={busy} onClick={() => { void run(async () => { const result = await api.restoreBackup(restoring); setRestoring(null); await onRefresh(); setNotice(`已恢复 ${result.books.length} 部作品，原作品保持不变。`); }); }}>{busy && <LoaderCircle className="spin" size={16} />}确认恢复</button></div></Dialog>}
  </div>;
}
