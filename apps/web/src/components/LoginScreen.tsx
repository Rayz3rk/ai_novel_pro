import { useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, LoaderCircle, LockKeyhole, ShieldCheck, Ticket } from 'lucide-react';
import { api, errorMessage, type AuthUser } from '../lib/api';
import { PasswordStrength } from './PasswordStrength';

interface Props {
  mode: 'login' | 'setup';
  remoteAccess: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export function LoginScreen({ mode, remoteAccess, onAuthenticated }: Props) {
  const [panel, setPanel] = useState<'login' | 'register'>('login');
  const [inviteCode, setInviteCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setup = mode === 'setup';
  const registering = setup || panel === 'register';

  const switchPanel = (next: 'login' | 'register') => {
    setPanel(next);
    setError(null);
    setShowHelp(false);
    setInviteCode('');
    setUsername('');
    setPassword('');
    setConfirm('');
    setShowPassword(false);
    setShowConfirm(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (registering && password !== confirm) { setError('两次输入的密码不一致。'); return; }
    setBusy(true);
    try {
      const result = setup
        ? await api.register(username, password)
        : panel === 'register'
          ? await api.register(username, password, inviteCode)
          : await api.login(username, password);
      onAuthenticated(result.user);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };

  const eyebrow = setup ? 'FIRST PAGE' : panel === 'register' ? 'INVITATION ONLY' : 'WELCOME BACK';
  const heading = setup
    ? <>为书间，<br /><em>落一把锁。</em></>
    : panel === 'register'
      ? <>凭一封邀请，<br /><em>进入写作房间。</em></>
      : <>回到你的<br /><em>写作房间。</em></>;
  const description = setup
    ? '还没有账号。创建第一个属于你的账号，作品与设置只保存在这台服务上。'
    : panel === 'register'
      ? '输入管理员发给你的邀请码，创建自己的账号。注册后会自动登录。'
      : '输入账号与密码，继续那些还没讲完的故事。';

  return <div className="login-page">
    <div className="login-atmosphere" aria-hidden="true"><span className="login-orb orb-a" /><span className="login-orb orb-b" /><span className="login-grid" /></div>
    <main className="login-card">
      <header className="login-brand">
        <span className="brand-seal">间</span>
        <div className="login-brand-text">
          <span className="wordmark">书间<span className="brand-en">SHUJIAN</span></span>
          <span className="login-brand-sub">SHUJIAN · WRITING ROOM</span>
        </div>
      </header>
      <div className="login-heading">
        <span className="eyebrow"><span className="little-line" />{eyebrow}</span>
        <h1>{heading}</h1>
        <p>{description}</p>
      </div>
      <form className="login-form" onSubmit={submit} noValidate>
        {panel === 'register' && !setup && <div className="login-field">
          <label htmlFor="login-invite">邀请码</label>
          <input id="login-invite" name="inviteCode" className="login-invite-input" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="例如 ABCD-EFGH-JKLM" value={inviteCode} onChange={(event) => setInviteCode(event.target.value)} disabled={busy} autoFocus maxLength={24} />
          <small className="login-invite-hint">邀请码不区分大小写，可直接粘贴。</small>
        </div>}
        <label className="login-field"><span>账号</span><input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="例如 writer" value={username} onChange={(event) => setUsername(event.target.value)} disabled={busy} autoFocus={setup || panel === 'login'} maxLength={32} /></label>
        <div className="login-field">
          <label htmlFor="login-password">密码</label>
          <div className="login-password-wrap">
            <input id="login-password" name="password" type={showPassword ? 'text' : 'password'} autoComplete={registering ? 'new-password' : 'current-password'} placeholder={registering ? '至少 8 个字符' : '输入密码'} value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} maxLength={128} />
            <button type="button" className="password-toggle" aria-label={showPassword ? '隐藏密码' : '显示密码'} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)} tabIndex={-1}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>
          </div>
          {registering && <PasswordStrength password={password} hint />}
        </div>
        {registering && <div className="login-field">
          <label htmlFor="login-confirm">确认密码</label>
          <div className="login-password-wrap">
            <input id="login-confirm" name="confirm" type={showConfirm ? 'text' : 'password'} autoComplete="new-password" placeholder="再输入一次" value={confirm} onChange={(event) => setConfirm(event.target.value)} disabled={busy} maxLength={128} />
            <button type="button" className="password-toggle" aria-label={showConfirm ? '隐藏确认密码' : '显示确认密码'} aria-pressed={showConfirm} onClick={() => setShowConfirm((value) => !value)} tabIndex={-1}>{showConfirm ? <EyeOff size={17} /> : <Eye size={17} />}</button>
          </div>
        </div>}
        {error && <div className="notice error login-error" role="alert">{error}</div>}
        <button className="button primary login-submit" type="submit" disabled={busy || !username.trim() || !password || (registering && (!confirm || (panel === 'register' && !setup && !inviteCode.trim())))}>
          {busy ? <LoaderCircle className="spin" size={17} /> : panel === 'register' && !setup ? <Ticket size={16} /> : <LockKeyhole size={16} />}
          {setup ? '创建账号并进入' : panel === 'register' ? '使用邀请码注册' : '登录'}
          {!busy && <ArrowRight size={16} />}
        </button>
      </form>
      {!setup && (panel === 'login'
        ? <div className="login-help">
          <div className="login-help-links">
            <button type="button" className="login-forgot" aria-expanded={showHelp} onClick={() => setShowHelp((value) => !value)}>忘记密码？</button>
            <button type="button" className="login-invite-link" onClick={() => switchPanel('register')}>有邀请码？注册账号</button>
          </div>
          {showHelp && <p>在运行书间的电脑上执行 <code>pnpm account password 你的账号</code> 重设密码；现在服务运行时也可以直接执行，重设后旧登录会失效。</p>}
        </div>
        : <div className="login-help">
          <div className="login-help-links">
            <button type="button" className="login-forgot" onClick={() => switchPanel('login')}>已有账号？返回登录</button>
          </div>
        </div>)}
      <footer className="login-foot">
        <span><ShieldCheck size={14} />{remoteAccess ? '邀请制注册 · 公网访问入口' : '登录保护已开启 · 本地创作空间'}</span>
        <small>书间 · 作者掌舵，AI 协作</small>
      </footer>
    </main>
  </div>;
}
