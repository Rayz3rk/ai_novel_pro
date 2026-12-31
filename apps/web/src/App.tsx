import { useCallback, useEffect, useRef, useState } from 'react';
import type { Book } from '@shujian/contracts';
import { ConnectionBanner } from './ConnectionBanner';
import { Library } from './components/Library';
import { LoginScreen } from './components/LoginScreen';
import type { NavigationGuard } from './components/Workbench';
import { deferred } from './components/Deferred';
import { api, errorMessage, type AuthUser } from './lib/api';
const Workbench = deferred(async () => (await import('./components/Workbench')).Workbench);

interface Route { bookId?: string; chapterId?: string }
function readRoute(): Route {
  const match = /^#\/books\/([^/]+)(?:\/chapters\/([^/]+))?$/.exec(window.location.hash);
  return match?.[1] ? { bookId: match[1], chapterId: match[2] } : {};
}
const routeUrl = (route: Route) => route.bookId ? `#/books/${route.bookId}${route.chapterId ? `/chapters/${route.chapterId}` : ''}` : '#';

type AuthState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'anonymous'; setupRequired: boolean }
  | { phase: 'ready'; user: AuthUser };

export default function App() {
  const [route, setRoute] = useState<Route>(readRoute);
  const routeRef = useRef(route);
  routeRef.current = route;
  const guard = useRef<NavigationGuard>(null);
  const [books, setBooks] = useState<Book[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const [auth, setAuth] = useState<AuthState>({ phase: 'loading' });
  const [remoteAccess, setRemoteAccess] = useState(false);
  const signedIn = auth.phase === 'ready';

  const checkAuth = useCallback(async () => {
    setAuth({ phase: 'loading' });
    try {
      const status = await api.authStatus();
      setRemoteAccess(status.remoteAccess);
      if (status.authenticated && status.user) setAuth({ phase: 'ready', user: status.user });
      else setAuth({ phase: 'anonymous', setupRequired: status.setupRequired });
    } catch (failure) {
      setAuth({ phase: 'error', message: errorMessage(failure) });
    }
  }, []);
  useEffect(() => { void checkAuth(); }, [checkAuth]);

  useEffect(() => {
    const unauthorized = () => {
      setAuth({ phase: 'anonymous', setupRequired: false });
      setBooks([]);
      setLoading(false);
    };
    window.addEventListener('shujian:unauthorized', unauthorized);
    return () => window.removeEventListener('shujian:unauthorized', unauthorized);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try { const result = await api.books(); setBooks(result.books); setError(null); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (signedIn && !route.bookId) void refresh(); }, [signedIn, route.bookId, refresh]);
  const registerGuard = useCallback((next: NavigationGuard) => { guard.current = next; }, []);
  const navigate = useCallback(async (next: Route) => {
    await guard.current?.();
    setNavigationError(null);
    window.history.pushState(null, '', routeUrl(next));
    setRoute(next);
  }, []);
  useEffect(() => {
    const back = () => {
      const next = readRoute();
      void (async () => {
        try { await guard.current?.(); setRoute(next); setNavigationError(null); }
        catch (failure) { window.history.pushState(null, '', routeUrl(routeRef.current)); setNavigationError(errorMessage(failure)); }
      })();
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);

  const openBook = useCallback(async (book: Book) => {
    const result = await api.chapters(book.id);
    const active = result.chapters.filter((chapter) => !chapter.archivedAt);
    const latest = [...active].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? result.chapters[0];
    await navigate({ bookId: book.id, chapterId: latest?.id });
  }, [navigate]);
  const openChapter = useCallback(async (bookId: string, chapterId: string) => {
    await navigate({ bookId, chapterId });
  }, [navigate]);

  const authenticated = useCallback((user: AuthUser) => { setAuth({ phase: 'ready', user }); setError(null); }, []);
  const logout = useCallback(async () => {
    try { await api.logout(); } catch { /* Session may already be gone; show the login screen either way. */ }
    setBooks([]);
    setError(null);
    window.history.replaceState(null, '', '#');
    setRoute({});
    setAuth({ phase: 'anonymous', setupRequired: false });
  }, []);

  if (auth.phase === 'loading') return <><ConnectionBanner /><div className="login-page"><div className="login-card login-status" role="status"><span className="brand-seal">间</span><p>正在打开书间……</p></div></div></>;
  if (auth.phase === 'error') return <><ConnectionBanner /><div className="login-page"><div className="login-card login-status" role="alert"><span className="brand-seal">间</span><h2>暂时无法连接书间服务</h2><p>{auth.message}</p><button className="button primary" onClick={() => { void checkAuth(); }}>重新连接</button></div></div></>;
  if (auth.phase === 'anonymous') return <><ConnectionBanner /><LoginScreen mode={auth.setupRequired ? 'setup' : 'login'} remoteAccess={remoteAccess} onAuthenticated={authenticated} /></>;

  return <><ConnectionBanner />{navigationError && <div className="navigation-notice notice error" role="alert">{navigationError}<button className="text-button" onClick={() => setNavigationError(null)}>知道了</button></div>}{route.bookId ? <Workbench bookId={route.bookId} chapterId={route.chapterId} onBack={() => navigate({})} onSelect={(bookId, chapterId) => navigate({ bookId, chapterId })} registerGuard={registerGuard} /> : <Library books={books} loading={loading} error={error} onRefresh={refresh} user={auth.user} remoteAccess={remoteAccess} onLogout={logout} onOpen={openBook} onOpenChapter={openChapter} />}</>;
}
