import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../apps/server/src/store.js';
import { loadStorageConfig, storageInfo } from '../apps/server/src/storage-config.js';
import { AccountService, InviteService, generatePassword, validatePassword, type InviteSummary } from '../apps/server/src/auth.js';
import { AppError } from '../apps/server/src/errors.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2).filter((argument) => argument !== '--');
const [command, ...rest] = args;

function usage(): void {
  console.log([
    '用法：',
    '  pnpm account list',
    '  pnpm account create <账号> [密码]                创建新账号；不填密码时自动生成',
    '  pnpm account password <账号> [密码]              重设密码并让该账号的旧登录失效',
    '  pnpm account invite [备注] [--uses N] [--days N] 生成邀请码；默认 1 次、7 天有效，--days 0 表示永不过期',
    '  pnpm account invites                             查看邀请码使用情况',
    '  pnpm account revoke <邀请码 ID>                  吊销邀请码（已注册账号不受影响）',
  ].join('\n'));
}

function parseInviteOptions(tokens: string[]): { label: string; maxUses?: number; days?: number } {
  let label = '';
  let maxUses: number | undefined;
  let days: number | undefined;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token === '--uses' || token === '--days') {
      const value = tokens[++index];
      if (value === undefined) throw new AppError(400, 'USAGE', `${token} 需要填写数字。`);
      if (token === '--uses') maxUses = Number(value);
      else days = Number(value);
    } else if (token.startsWith('--uses=')) maxUses = Number(token.slice(7));
    else if (token.startsWith('--days=')) days = Number(token.slice(7));
    else if (token === '--label') label = tokens[++index] ?? '';
    else if (token.startsWith('--')) throw new AppError(400, 'USAGE', `未知参数：${token}`);
    else label = label ? `${label} ${token}` : token;
  }
  return { label, maxUses, days };
}

function inviteStatusLabel(invite: InviteSummary): string {
  if (invite.status === 'active') return '可用';
  if (invite.status === 'used') return '已用完';
  if (invite.status === 'expired') return '已过期';
  return '已吊销';
}

function expiresLabel(value: string | null): string {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '永久有效';
}

let store: Store | undefined;
try {
  const dataDir = process.env.NOVEL_DATA_DIR ?? resolve(projectRoot, 'data');
  const { config, configFile } = process.env.NOVEL_DATA_DIR && !process.env.NOVEL_DATABASE_FILE && !process.env.NOVEL_DATABASE_URL
    ? { config: { driver: 'sqlite' as const, filename: join(dataDir, 'workspace.sqlite') }, configFile: undefined }
    : loadStorageConfig(projectRoot, dataDir);
  store = new Store(dataDir, config, { workspaceLock: false });
  const accounts = new AccountService(store.db);
  const invites = new InviteService(store.db);
  const info = storageInfo(config, configFile);
  if (command === 'list') {
    const users = accounts.list();
    console.log(`存储：${info.driver === 'postgresql' ? `PostgreSQL (${info.host}:${info.port}/${info.database})` : 'SQLite'}`);
    if (users.length === 0) console.log('还没有账号。');
    for (const user of users) console.log(`${user.username}\t创建于 ${user.createdAt}`);
  } else if (command === 'create' || command === 'password') {
    const [username, password] = rest;
    if (!username) { usage(); throw new AppError(400, 'USAGE', '请提供账号名。'); }
    const secret = password ?? generatePassword(20);
    validatePassword(secret);
    let created;
    if (command === 'create') {
      created = accounts.create(username, secret);
    } else {
      const existing = accounts.find(username);
      if (!existing) throw new AppError(404, 'NOT_FOUND', `账号 ${username} 不存在。`);
      accounts.setPassword(existing.id, secret);
      store.db.prepare('DELETE FROM user_sessions WHERE user_id=?').run(existing.id);
      created = existing;
    }
    console.log(`账号：${created.username}`);
    if (password === undefined) console.log(`密码：${secret}`);
    console.log(command === 'create' ? '账号已创建。' : '密码已更新，原有登录会话已全部失效。');
  } else if (command === 'invite') {
    const options = parseInviteOptions(rest);
    const { invite, code } = invites.create(options);
    console.log(`邀请码：${code}`);
    console.log(`编号：${invite.id}`);
    console.log(`备注：${invite.label}`);
    console.log(`可用次数：${invite.maxUses} 次 · 有效期：${expiresLabel(invite.expiresAt)}`);
    console.log('对方在登录页点击「有邀请码？注册账号」即可注册。邀请码只保存哈希，请现在复制并发给对方。');
  } else if (command === 'invites') {
    const list = invites.list();
    console.log(`存储：${info.driver === 'postgresql' ? `PostgreSQL (${info.host}:${info.port}/${info.database})` : 'SQLite'}`);
    if (list.length === 0) console.log('还没有邀请码。可以用 pnpm account invite 生成。');
    for (const invite of list) {
      console.log(`${invite.id}\t${invite.label}\t${invite.usedCount}/${invite.maxUses}\t${expiresLabel(invite.expiresAt)}\t${inviteStatusLabel(invite)}`);
    }
  } else if (command === 'revoke') {
    const id = rest[0];
    if (!id) { usage(); throw new AppError(400, 'USAGE', '请提供邀请码编号。'); }
    const invite = invites.revoke(id);
    console.log(`已吊销邀请码：${invite.id}（${invite.label}）`);
  } else {
    usage();
    process.exitCode = 1;
  }
} catch (error) {
  if (error instanceof AppError) console.error(error.message);
  else console.error('账号操作未完成：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  store?.close();
}
