export function passwordScore(password: string): { score: 0 | 1 | 2 | 3; label: string } {
  if (password.length < 8) return { score: 0, label: '太短' };
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((pattern) => pattern.test(password)).length;
  let points = 1;
  if (password.length >= 12) points++;
  if (classes >= 2) points++;
  if (classes >= 3) points++;
  if (classes === 1) points = Math.min(points, 1);
  if (points <= 1) return { score: 0, label: '弱' };
  if (points === 2) return { score: 1, label: '一般' };
  if (points === 3) return { score: 2, label: '良好' };
  return { score: 3, label: '强' };
}

export function PasswordStrength({ password, hint = false }: { password: string; hint?: boolean }) {
  if (!password) return null;
  const { score, label } = passwordScore(password);
  return <div className={`password-strength strength-${score}`} aria-live="polite">
    <div className="strength-bars" aria-hidden="true"><span /><span /><span /></div>
    <small>密码强度：{label}{hint && score === 0 ? ' · 建议 12 位以上并混合大小写、数字或符号' : ''}</small>
  </div>;
}
