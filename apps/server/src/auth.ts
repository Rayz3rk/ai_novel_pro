import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from './errors.js';
import type { Database } from './database.js';
import type { Store } from './store.js';

declare module 'fastify' {
  interface FastifyRequest { shujianUser?: AccountUser; }
}

export interface AccountUser { id: string; username: string; createdAt: string; updatedAt: string; }
export interface AuthStatusBody { authenticated: boolean; user: AccountUser | null; setupRequired: boolean; remoteAccess: boolean; }
export interface AuthHooks { accounts: AccountService; sessions: SessionService; invites: InviteService; publicAccess: boolean; }

interface UserRow { id: string; username: string; password_hash: string; created_at: string; updated_at: string; }
interface SessionRow { token_hash: string; user_id: string; username: string; expires_at: string; last_seen_at: string; created_at: string; updated_at: string; }

export const SESSION_COOKIE = 'shujian_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LAST_SEEN_UPDATE_MS = 60 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const INVITE_LENGTH = 12;

const nowIso = (): string => new Date().toISOString();

export function normalizeUsername(value: unknown): string {
  if (typeof value !== 'string') throw new AppError(400, 'VALIDATION_ERROR', '账号应为 3–32 位字母、数字或 _ . - @。');
  const username = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.@-]{2,31}$/.test(username)) throw new AppError(400, 'VALIDATION_ERROR', '账号应为 3–32 位字母、数字或 _ . - @。');
  return username;
}

export function validatePassword(value: unknown): string {
  if (typeof value !== 'string') throw new AppError(400, 'VALIDATION_ERROR', '密码应为 8–128 个字符。');
  const password = value.normalize('NFKC');
  if (password.length < 8 || password.length > 128) throw new AppError(400, 'VALIDATION_ERROR', '密码应为 8–128 个字符。');
  if (password.trim().length !== password.length) throw new AppError(400, 'VALIDATION_ERROR', '密码首尾不能是空格。');
  return password;
}

export function generatePassword(length = 20): string {
  const bytes = randomBytes(length);
  let output = '';
  for (let index = 0; index < length; index++) output += PASSWORD_ALPHABET[bytes[index]! % PASSWORD_ALPHABET.length];
  return output;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password.normalize('NFKC'), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]); const r = Number(parts[2]); const p = Number(parts[3]);
  if (![N, r, p].every(Number.isSafeInteger) || N < SCRYPT.N || N > 1 << 20 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  let expected: Buffer;
  try { expected = Buffer.from(parts[5]!, 'base64url'); } catch { return false; }
  if (expected.length < 16 || expected.length > 128) return false;
  let actual: Buffer;
  try {
    actual = scryptSync(password.normalize('NFKC'), Buffer.from(parts[4]!, 'base64url'), expected.length, { N, r, p, maxmem: 256 * 1024 * 1024 });
  } catch { return false; }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

let dummyHash: string | undefined;
function compareDummy(password: string): void {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  verifyPassword(password, dummyHash);
}

function mapUser(row: Pick<UserRow, 'id' | 'username' | 'created_at' | 'updated_at'>): AccountUser {
  return { id: row.id, username: row.username, createdAt: row.created_at, updatedAt: row.updated_at };
}

export class AccountService {
  constructor(private readonly db: Database) {}

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM users').get() as { total: number | string } | undefined;
    return Number(row?.total ?? 0);
  }

  list(): AccountUser[] {
    return (this.db.prepare('SELECT id,username,created_at,updated_at FROM users ORDER BY created_at').all() as unknown as UserRow[]).map(mapUser);
  }

  find(username: unknown): AccountUser | null {
    const normalized = typeof username === 'string' ? username.trim().toLowerCase() : '';
    if (!normalized) return null;
    const row = this.db.prepare('SELECT id,username,created_at,updated_at FROM users WHERE username=?').get(normalized) as UserRow | undefined;
    return row ? mapUser(row) : null;
  }

  create(username: unknown, password: unknown): AccountUser {
    const name = normalizeUsername(username);
    const secret = validatePassword(password);
    if (this.find(name)) throw new AppError(409, 'USERNAME_TAKEN', '这个账号已经存在。');
    const timestamp = nowIso();
    const user: AccountUser = { id: randomUUID(), username: name, createdAt: timestamp, updatedAt: timestamp };
    this.db.prepare('INSERT INTO users(id,username,password_hash,created_at,updated_at) VALUES(?,?,?,?,?)').run(
      user.id, user.username, hashPassword(secret), timestamp, timestamp,
    );
    return user;
  }

  verify(username: unknown, password: unknown): AccountUser | null {
    const name = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const secret = typeof password === 'string' && password.length <= 256 ? password : '';
    const row = name ? this.db.prepare('SELECT * FROM users WHERE username=?').get(name) as UserRow | undefined : undefined;
    if (!row) { compareDummy(secret); return null; }
    if (!verifyPassword(secret, row.password_hash)) return null;
    return mapUser(row);
  }

  setPassword(userId: string, password: unknown): void {
    const secret = validatePassword(password);
    const result = this.db.prepare('UPDATE users SET password_hash=?, updated_at=? WHERE id=?').run(hashPassword(secret), nowIso(), userId);
    if (result.changes !== 1) throw new AppError(404, 'NOT_FOUND', '账号不存在。');
  }
}

export interface InviteRecord {
  id: string; label: string; createdAt: string; expiresAt: string | null;
  maxUses: number; usedCount: number; disabledAt: string | null; lastUsedAt: string | null;
}
export type InviteStatus = 'active' | 'used' | 'expired' | 'disabled';
export interface InviteSummary extends InviteRecord { status: InviteStatus; }
interface InviteRow {
  id: string; code_hash: string; label: string; max_uses: number | string; used_count: number | string;
  created_at: string; expires_at: string | null; disabled_at: string | null; last_used_at: string | null;
}

export function normalizeInviteCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFKC').toUpperCase().replace(/[\s-]+/g, '');
  return /^[A-Z0-9]{12}$/.test(normalized) ? normalized : null;
}

export function formatInviteCode(code: string): string {
  return code.match(/.{1,4}/g)?.join('-') ?? code;
}

function inviteKey(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

function mapInvite(row: InviteRow): InviteRecord {
  return {
    id: row.id, label: row.label, createdAt: row.created_at, expiresAt: row.expires_at,
    maxUses: Number(row.max_uses), usedCount: Number(row.used_count),
    disabledAt: row.disabled_at, lastUsedAt: row.last_used_at,
  };
}

function inviteStatus(invite: InviteRecord, now = Date.now()): InviteStatus {
  if (invite.disabledAt) return 'disabled';
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= now) return 'expired';
  if (invite.usedCount >= invite.maxUses) return 'used';
  return 'active';
}

export class InviteService {
  constructor(private readonly db: Database) {}

  create(options: { label?: unknown; maxUses?: unknown; days?: unknown } = {}): { invite: InviteSummary; code: string } {
    const label = (options.label === undefined || options.label === null ? '' : String(options.label)).trim().slice(0, 60) || '邀请码';
    const maxUses = options.maxUses === undefined ? 1 : Number(options.maxUses);
    if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 1000) throw new AppError(400, 'VALIDATION_ERROR', '邀请码可用次数应为 1–1000。');
    const days = options.days === undefined ? 7 : Number(options.days);
    if (!Number.isFinite(days) || days < 0 || days > 3650) throw new AppError(400, 'VALIDATION_ERROR', '邀请码有效天数应为 0–3650（0 表示永不过期）。');
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = days === 0 ? null : new Date(now + Math.round(days * 24 * 60 * 60 * 1000)).toISOString();
    const bytes = randomBytes(INVITE_LENGTH);
    let code = '';
    for (let index = 0; index < INVITE_LENGTH; index++) code += INVITE_ALPHABET[bytes[index]! % INVITE_ALPHABET.length];
    const id = randomUUID();
    this.db.prepare('INSERT INTO invite_codes(id,code_hash,label,max_uses,used_count,created_at,expires_at) VALUES(?,?,?,?,?,?,?)').run(
      id, inviteKey(code), label, maxUses, 0, createdAt, expiresAt,
    );
    const invite: InviteSummary = {
      id, label, createdAt, expiresAt, maxUses, usedCount: 0, disabledAt: null, lastUsedAt: null, status: 'active',
    };
    return { invite, code: formatInviteCode(code) };
  }

  list(): InviteSummary[] {
    const now = Date.now();
    return (this.db.prepare('SELECT * FROM invite_codes ORDER BY created_at DESC').all() as unknown as InviteRow[])
      .map((row) => { const invite = mapInvite(row); return { ...invite, status: inviteStatus(invite, now) }; });
  }

  revoke(id: string): InviteSummary {
    const row = this.db.prepare('SELECT * FROM invite_codes WHERE id=?').get(id) as InviteRow | undefined;
    if (!row) throw new AppError(404, 'NOT_FOUND', '邀请码不存在。');
    if (!row.disabled_at) this.db.prepare('UPDATE invite_codes SET disabled_at=? WHERE id=?').run(new Date().toISOString(), id);
    const updated = this.db.prepare('SELECT * FROM invite_codes WHERE id=?').get(id) as InviteRow;
    const invite = mapInvite(updated);
    return { ...invite, status: inviteStatus(invite) };
  }

  requireUsable(rawCode: unknown): InviteRecord {
    const code = normalizeInviteCode(rawCode);
    const row = code ? this.db.prepare('SELECT * FROM invite_codes WHERE code_hash=?').get(inviteKey(code)) as InviteRow | undefined : undefined;
    if (!row) throw new AppError(403, 'INVITE_INVALID', '邀请码无效、已过期或已用完。');
    const invite = mapInvite(row);
    if (inviteStatus(invite) !== 'active') throw new AppError(403, 'INVITE_INVALID', '邀请码无效、已过期或已用完。');
    return invite;
  }

  consume(id: string): void {
    const result = this.db.prepare(
      'UPDATE invite_codes SET used_count=used_count+1,last_used_at=? WHERE id=? AND used_count<max_uses AND disabled_at IS NULL',
    ).run(new Date().toISOString(), id);
    if (result.changes !== 1) throw new AppError(403, 'INVITE_INVALID', '邀请码无效、已过期或已用完。');
  }
}

function tokenKey(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class SessionService {
  constructor(private readonly db: Database) {}

  create(userId: string): { token: string; maxAgeSeconds: number } {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
    this.db.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(createdAt);
    this.db.prepare('INSERT INTO user_sessions(token_hash,user_id,created_at,expires_at,last_seen_at) VALUES(?,?,?,?,?)').run(
      tokenKey(token), userId, createdAt, expiresAt, createdAt,
    );
    return { token, maxAgeSeconds: Math.floor(SESSION_TTL_MS / 1000) };
  }

  find(token: string | null | undefined): AccountUser | null {
    if (!token || token.length < 20 || token.length > 200) return null;
    const key = tokenKey(token);
    const row = this.db.prepare(
      'SELECT s.token_hash,s.user_id,u.username,u.created_at,u.updated_at,s.expires_at,s.last_seen_at FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?',
    ).get(key) as SessionRow | undefined;
    if (!row) return null;
    const now = Date.now();
    if (Date.parse(row.expires_at) <= now) {
      this.db.prepare('DELETE FROM user_sessions WHERE token_hash=?').run(key);
      return null;
    }
    if (now - Date.parse(row.last_seen_at) > LAST_SEEN_UPDATE_MS) {
      this.db.prepare('UPDATE user_sessions SET last_seen_at=? WHERE token_hash=?').run(new Date(now).toISOString(), key);
    }
    return { id: row.user_id, username: row.username, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  destroy(token: string | null | undefined): void {
    if (!token || token.length < 20 || token.length > 200) return;
    this.db.prepare('DELETE FROM user_sessions WHERE token_hash=?').run(tokenKey(token));
  }

  destroyOthers(userId: string, keepToken: string | null | undefined): void {
    if (keepToken) this.db.prepare('DELETE FROM user_sessions WHERE user_id=? AND token_hash<>?').run(userId, tokenKey(keepToken));
    else this.db.prepare('DELETE FROM user_sessions WHERE user_id=?').run(userId);
  }
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    try { return decodeURIComponent(value); } catch { return null; }
  }
  return null;
}

function sessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

class LoginLimiter {
  private readonly attempts = new Map<string, { failures: number; windowStart: number; blockedUntil: number }>();
  private readonly maxFailures = 8;
  private readonly windowMs = 10 * 60 * 1000;
  private readonly lockMs = 10 * 60 * 1000;

  check(key: string): void {
    const entry = this.attempts.get(key);
    if (!entry) return;
    const now = Date.now();
    if (entry.blockedUntil > now) {
      const minutes = Math.max(1, Math.ceil((entry.blockedUntil - now) / 60000));
      throw new AppError(429, 'TOO_MANY_ATTEMPTS', `尝试次数过多，请 ${minutes} 分钟后再试。`);
    }
    if (now - entry.windowStart > this.windowMs) this.attempts.delete(key);
  }

  fail(key: string): void {
    const now = Date.now();
    if (this.attempts.size > 2000) {
      for (const [entryKey, entry] of this.attempts) if (entry.blockedUntil <= now && now - entry.windowStart > this.windowMs) this.attempts.delete(entryKey);
      if (this.attempts.size > 2000) this.attempts.clear();
    }
    const entry = this.attempts.get(key);
    if (!entry || now - entry.windowStart > this.windowMs) { this.attempts.set(key, { failures: 1, windowStart: now, blockedUntil: 0 }); return; }
    entry.failures++;
    if (entry.failures >= this.maxFailures) entry.blockedUntil = now + this.lockMs;
  }

  success(key: string): void { this.attempts.delete(key); }
}

function isPublicApi(path: string, method: string): boolean {
  if (method === 'GET' || method === 'HEAD') {
    if (path === '/api/health' || path === '/api/auth/status' || path === '/api/app/version' || path.startsWith('/api/app/download/')) return true;
  }
  return method === 'POST' && (path === '/api/auth/login' || path === '/api/auth/register' || path === '/api/auth/logout');
}

function bodyObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new AppError(400, 'VALIDATION_ERROR', '请求格式不正确。');
  return value as Record<string, unknown>;
}

export function registerAuthRoutes(app: FastifyInstance, store: Store, options: { publicAccess?: boolean } = {}): AuthHooks {
  const publicAccess = options.publicAccess === true;
  const accounts = new AccountService(store.db);
  const sessions = new SessionService(store.db);
  const invites = new InviteService(store.db);
  const limiter = new LoginLimiter();

  const requireUser = (request: FastifyRequest): AccountUser => {
    if (!request.shujianUser) throw new AppError(401, 'AUTH_REQUIRED', '登录状态已失效，请重新登录。');
    return request.shujianUser;
  };

  app.addHook('preHandler', async (request, reply) => {
    const path = request.url.split('?')[0] ?? '/';
    if (!path.startsWith('/api/')) return;
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    const user = sessions.find(token);
    if (user) request.shujianUser = user;
    if (isPublicApi(path, request.method)) return;
    if (!user) return reply.code(401).header('cache-control', 'no-store').send({ error: { code: 'AUTH_REQUIRED', message: '请先登录后再继续。' } });
  });

  const startSession = (request: FastifyRequest, reply: FastifyReply, user: AccountUser): void => {
    const session = sessions.create(user.id);
    reply.header('set-cookie', sessionCookie(session.token, session.maxAgeSeconds, request.protocol === 'https'));
  };

  const setupOpen = (): boolean => !publicAccess && accounts.count() === 0;

  app.get('/api/auth/status', async (request, reply) => {
    const user = request.shujianUser ?? null;
    const body: AuthStatusBody = { authenticated: Boolean(user), user, setupRequired: setupOpen(), remoteAccess: publicAccess };
    return reply.header('cache-control', 'no-store').send(body);
  });

  app.post('/api/auth/register', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const body = bodyObject(request.body);
    try {
      if (setupOpen()) {
        const user = accounts.create(body.username, body.password);
        startSession(request, reply, user);
        return reply.code(201).send({ user });
      }
      if (typeof body.inviteCode !== 'string' || !body.inviteCode.trim()) {
        throw new AppError(403, 'INVITE_REQUIRED', '注册需要邀请码，请向管理员获取。');
      }
      const key = `register|${request.ip}`;
      limiter.check(key);
      try {
        const user = store.db.transaction(() => {
          const invite = invites.requireUsable(body.inviteCode);
          const name = normalizeUsername(body.username);
          const secret = validatePassword(body.password);
          if (accounts.find(name)) throw new AppError(409, 'USERNAME_TAKEN', '这个账号已经存在，请直接登录。');
          invites.consume(invite.id);
          return accounts.create(name, secret);
        })();
        limiter.success(key);
        startSession(request, reply, user);
        return reply.code(201).send({ user });
      } catch (error) {
        if (error instanceof AppError && (error.code === 'INVITE_INVALID' || error.code === 'INVITE_REQUIRED')) limiter.fail(key);
        throw error;
      }
    } catch (error) {
      if (error instanceof AppError && error.code === 'USERNAME_TAKEN') throw new AppError(409, 'USERNAME_TAKEN', '这个账号已经存在，请直接登录。');
      throw error;
    }
  });

  app.post('/api/auth/login', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const body = bodyObject(request.body);
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (!username || typeof body.password !== 'string' || !body.password) throw new AppError(400, 'VALIDATION_ERROR', '请输入账号和密码。');
    const key = `${request.ip}|${username}`;
    limiter.check(key);
    const user = accounts.verify(username, body.password);
    if (!user) {
      limiter.fail(key);
      throw new AppError(401, 'INVALID_CREDENTIALS', '账号或密码不正确。');
    }
    limiter.success(key);
    startSession(request, reply, user);
    return { user };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    sessions.destroy(token);
    return reply.header('set-cookie', sessionCookie('', 0, request.protocol === 'https')).header('cache-control', 'no-store').send({ ok: true });
  });

  app.post('/api/auth/password', async (request, reply) => {
    const user = requireUser(request);
    const body = bodyObject(request.body);
    const current = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const existing = accounts.verify(user.username, current);
    if (!existing) throw new AppError(400, 'INVALID_PASSWORD', '当前密码不正确。');
    accounts.setPassword(user.id, body.newPassword);
    sessions.destroyOthers(user.id, readCookie(request.headers.cookie, SESSION_COOKIE));
    return reply.header('cache-control', 'no-store').send({ ok: true });
  });

  return { accounts, sessions, invites, publicAccess };
}
