import { useCallback, useEffect, useRef, useState } from 'react';
import { CloudOff, LoaderCircle, RefreshCw, Wifi } from 'lucide-react';

/** Visible connectivity strip for weak or dropped networks; drafts remain in the editor's local recovery copy. */
export function ConnectionBanner() {
  const [offline, setOffline] = useState(false);
  const [checking, setChecking] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const offlineRef = useRef(false);
  const recoverTimer = useRef<number | null>(null);

  const markRecovered = useCallback(() => {
    if (recoverTimer.current !== null) window.clearTimeout(recoverTimer.current);
    setRecovered(true);
    recoverTimer.current = window.setTimeout(() => setRecovered(false), 2800);
  }, []);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('offline');
      const response = await fetch('/api/health', { cache: 'no-store' });
      if (!response.ok) throw new Error('unhealthy');
      if (offlineRef.current) markRecovered();
      offlineRef.current = false;
      setOffline(false);
    } catch {
      offlineRef.current = true;
      setOffline(true);
      setRecovered(false);
    } finally {
      setChecking(false);
    }
  }, [markRecovered]);

  useEffect(() => {
    void check();
    const handleOnline = () => { void check(); };
    const handleOffline = () => { offlineRef.current = true; setOffline(true); setRecovered(false); };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (recoverTimer.current !== null) window.clearTimeout(recoverTimer.current);
    };
  }, [check]);

  useEffect(() => {
    if (!offline) return;
    const timer = window.setInterval(() => { void check(); }, 10000);
    return () => window.clearInterval(timer);
  }, [offline, check]);

  if (!offline && !recovered) return null;
  return <div className={`connection-banner ${offline ? 'is-offline' : 'is-recovered'}`} role={offline ? 'alert' : 'status'}>
    {offline ? <>
      <CloudOff size={16} />
      <span>网络已断开或书间服务不可达，编辑内容会先保存在本机；恢复连接后请重试保存。</span>
      <button type="button" className="text-button" onClick={() => { void check(); }} disabled={checking}>{checking ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}检查连接</button>
    </> : <>
      <Wifi size={16} />
      <span>已重新连接到书间。</span>
    </>}
  </div>;
}
