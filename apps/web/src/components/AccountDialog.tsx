import { useState } from 'react';
import { KeyRound, LoaderCircle, LogOut } from 'lucide-react';
import { Dialog } from './Dialog';
import { PasswordStrength } from './PasswordStrength';
import { api, errorMessage, type AuthUser } from '../lib/api';

interface Props { user: AuthUser; onClose: () => void; onLogout: () => Promise<void>; }

export function AccountDialog({ user, onClose, onLogout }: Props) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const change = async () => {
    setError(null); setNotice(null);
    if (newPassword !== confirmPassword) { setError('两次输入的新密码不一致。'); return; }
    setBusy(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setNotice('密码已更新，其他设备上的旧登录已失效。');
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  };

  return <Dialog title="我的账号" subtitle="查看当前登录账号，修改密码或退出登录。" onClose={onClose} busy={busy}>
    <div className="model-form">
      <div className="model-connection-card"><KeyRound size={22} /><div><strong>{user.username}</strong><p>已登录 · 修改密码后其他设备需要重新登录</p></div></div>
      {error && <p className="notice error" role="alert">{error}</p>}
      {notice && <p className="notice success" role="status">{notice}</p>}
      <label>当前密码<input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} disabled={busy} /></label>
      <label>新密码<input type="password" autoComplete="new-password" placeholder="至少 8 个字符，建议混合字母、数字与符号" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} disabled={busy} /></label>
      <PasswordStrength password={newPassword} hint />
      <label>确认新密码<input type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} disabled={busy} /></label>
      <div className="dialog-footer">
        <button type="button" className="button quiet" disabled={busy} onClick={() => { void onLogout(); }}><LogOut size={15} />退出登录</button>
        <button type="button" className="button primary" disabled={busy || !currentPassword || newPassword.length < 8 || !confirmPassword} onClick={() => { void change(); }}>{busy && <LoaderCircle className="spin" size={16} />}更新密码</button>
      </div>
    </div>
  </Dialog>;
}
