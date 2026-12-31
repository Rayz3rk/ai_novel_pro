import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../apps/server/src/store.js';
import { loadStorageConfig, storageInfo } from '../apps/server/src/storage-config.js';
import { AccountService, generatePassword, validatePassword } from '../apps/server/src/auth.js';
import { AppError } from '../apps/server/src/errors.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2).filter((argument) => argument !== '--');
const [command, username, password] = args;

function usage(): void {
  console.log([
    '用法：',
    '  pnpm account list',
    '  pnpm account create <账号> [密码]      创建新账号；不填密码时自动生成',
    '  pnpm account password <账号> [密码]    重设密码并让该账号的旧登录失效',
  ].join('\n'));
}

if (command === 'help' || command === '--help' || command === '-h') {
  usage();
  process.exit(0);
}

let store: Store | undefined;
try {
  const dataDir = process.env.NOVEL_DATA_DIR ?? resolve(projectRoot, 'data');
  const { config, configFile } = process.env.NOVEL_DATA_DIR && !process.env.NOVEL_DATABASE_FILE && !process.env.NOVEL_DATABASE_URL
    ? { config: { driver: 'sqlite' as const, filename: join(dataDir, 'workspace.sqlite') }, configFile: undefined }
    : loadStorageConfig(projectRoot, dataDir);
  store = new Store(dataDir, config, { workspaceLock: false });
  const accounts = new AccountService(store.db);
  const info = storageInfo(config, configFile);
  if (command === 'list') {
    const users = accounts.list();
    console.log(`存储：${info.driver === 'postgresql' ? `PostgreSQL (${info.host}:${info.port}/${info.database})` : 'SQLite'}`);
    if (users.length === 0) console.log('还没有账号。');
    for (const user of users) console.log(`${user.username}\t创建于 ${user.createdAt}`);
  } else if (command === 'create' || command === 'password') {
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
