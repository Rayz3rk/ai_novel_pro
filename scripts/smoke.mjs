import { spawn } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = resolve(root, 'apps/server/dist/main.js');
try { await access(entry); }
catch { console.error('未找到构建产物，请先运行 pnpm build。'); process.exit(1); }

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}
const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

const temp = await mkdtemp(join(tmpdir(), 'shujian-smoke-'));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), NOVEL_DATA_DIR: join(temp, 'data'), NOVEL_CREDENTIAL_DIR: join(temp, 'credentials'), NOVEL_CONNECTIONS_FILE: join(temp, 'connections.json') };
delete env.NOVEL_DATABASE_URL;
delete env.NOVEL_DATABASE_FILE;
delete env.NOVEL_PRIVATE_DIR;

let logs = '';
const child = spawn(process.execPath, [entry], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const collect = (chunk) => { logs = (logs + chunk.toString()).slice(-8000); };
child.stdout.on('data', collect);
child.stderr.on('data', collect);
let exited = false;
const exitPromise = new Promise((resolveExit) => child.once('exit', () => { exited = true; resolveExit(); }));

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` · ${detail}` : ''}`);
}
async function json(path, init) {
  const response = await fetch(`${base}${path}`, init);
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}
const postJson = (path, value) => json(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

try {
  let ready = false;
  for (let attempt = 0; attempt < 60 && !exited; attempt++) {
    try {
      const health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (health.ok) { ready = true; break; }
    } catch { /* Server is still starting. */ }
    await delay(500);
  }
  if (!ready) throw new Error(exited ? `服务启动后退出。\n${logs}` : '服务在 30 秒内未就绪。');

  const health = await json('/api/health');
  check('健康检查', health.status === 200 && health.body?.ok === true);
  const storage = await json('/api/storage');
  check('隔离 SQLite 存储', storage.status === 200 && storage.body?.storage?.driver === 'sqlite');
  const models = await json('/api/models');
  check('模型连接接口', models.status === 200 && Array.isArray(models.body?.connections));
  const created = await postJson('/api/books', { title: '冒烟测试作品' });
  check('创建临时作品', created.status === 201 && created.body?.book?.title === '冒烟测试作品');
  const books = await json('/api/books');
  check('作品列表', books.status === 200 && books.body?.books?.length === 1);
  const backup = await postJson('/api/backups', {});
  check('创建隔离备份', backup.status === 201 && typeof backup.body?.backup?.id === 'string');
  const catalog = await json('/api/backups');
  check('备份列表', catalog.status === 200 && catalog.body?.backups?.some((item) => item.id === backup.body?.backup?.id));
  const rejected = await json('/api/backups', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  check('拒绝非 JSON 写请求', rejected.status === 403);
  const deleted = await json(`/api/books/${created.body?.book?.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '冒烟测试作品' }) });
  check('删除临时作品', deleted.status === 200 && deleted.body?.deleted === true);
  const afterDelete = await json('/api/backups');
  check('删除前自动备份', afterDelete.status === 200 && afterDelete.body?.backups?.some((item) => item.id.startsWith('before-delete/')));
  const cleanup = await json('/api/backups/cleanup');
  check('备份清理预览', cleanup.status === 200 && typeof cleanup.body?.fingerprint === 'string');
  const booksAfter = await json('/api/books');
  check('删除后作品列表为空', booksAfter.status === 200 && booksAfter.body?.books?.length === 0);
  try { await access(resolve(root, 'apps/web/dist/index.html')); }
  catch { check('前端页面', true, '未构建，跳过'); }
  if (checks.every((item) => item.name !== '前端页面')) {
    const page = await fetch(`${base}/`);
    const html = await page.text();
    check('前端页面', page.status === 200 && html.includes('<div id="root">'));
  }
  if (checks.some((item) => !item.ok)) throw new Error('冒烟检查存在失败项。');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  if (!exited) { child.kill(); await Promise.race([exitPromise, delay(5000)]); }
  if (!exited) { child.kill('SIGKILL'); await Promise.race([exitPromise, delay(2000)]); }
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
}
