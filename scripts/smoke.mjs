import { spawn } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';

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
delete env.NOVEL_PUBLIC_ACCESS;
delete env.NOVEL_ALLOWED_HOSTS;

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
let cookie = '';
async function json(path, init = {}) {
  const headers = { ...(init.headers ?? {}) };
  if (cookie && init.withCookie !== false) headers.cookie = cookie;
  const response = await fetch(`${base}${path}`, { ...init, headers });
  const setCookie = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie');
  if (setCookie && init.keepCookie !== false) cookie = setCookie.split(';')[0];
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}
const postJson = (path, value, init = {}) => json(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value), ...init });
function accountCli(args) {
  return new Promise((resolveCli) => {
    const cli = spawn(`pnpm account ${args}`, { cwd: root, env, shell: process.platform === 'win32', windowsHide: true });
    let output = '';
    cli.stdout.on('data', (chunk) => { output += chunk.toString(); });
    cli.stderr.on('data', (chunk) => { output += chunk.toString(); });
    cli.on('error', (error) => resolveCli({ code: -1, output: `${output}${error.message}` }));
    cli.on('close', (code) => resolveCli({ code, output }));
  });
}
function rawGet(path, headers) {
  return new Promise((resolveResult, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => { let body = null; try { body = JSON.parse(text); } catch { /* Non-JSON response. */ } resolveResult({ status: response.statusCode, body }); });
    });
    request.on('error', reject);
    request.end();
  });
}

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
  const guarded = await json('/api/books', { withCookie: false });
  check('未登录拒绝访问作品接口', guarded.status === 401 && guarded.body?.error?.code === 'AUTH_REQUIRED');
  const status = await json('/api/auth/status', { withCookie: false });
  check('首次启动需要创建账号', status.status === 200 && status.body?.setupRequired === true && status.body?.authenticated === false);
  const registered = await postJson('/api/auth/register', { username: 'smoke_user', password: 'smoke-pass-123' }, { withCookie: false });
  check('创建首个账号并登录', registered.status === 201 && registered.body?.user?.username === 'smoke_user' && cookie.startsWith('shujian_session='));
  const closed = await postJson('/api/auth/register', { username: 'second_user', password: 'smoke-pass-456' }, { withCookie: false, keepCookie: false });
  check('存在账号后无邀请码不能注册', closed.status === 403 && closed.body?.error?.code === 'INVITE_REQUIRED');
  const inviteCreated = await accountCli('invite smoke --uses 2 --days 1');
  const inviteCode = /邀请码：([A-Z0-9-]+)/.exec(inviteCreated.output)?.[1] ?? '';
  check('生成邀请码', inviteCreated.code === 0 && /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(inviteCode), inviteCode);
  const badInvite = await postJson('/api/auth/register', { username: 'smoke_guest0', password: 'guest-pass-123', inviteCode: 'AAAA-BBBB-CCCC' }, { withCookie: false, keepCookie: false });
  check('拒绝无效邀请码', badInvite.status === 403 && badInvite.body?.error?.code === 'INVITE_INVALID');
  const takenInvite = await postJson('/api/auth/register', { username: 'smoke_user', password: 'guest-pass-123', inviteCode }, { withCookie: false, keepCookie: false });
  check('重复账号不消耗邀请码', takenInvite.status === 409 && takenInvite.body?.error?.code === 'USERNAME_TAKEN');
  const guest1 = await postJson('/api/auth/register', { username: 'smoke_guest1', password: 'guest-pass-123', inviteCode }, { withCookie: false, keepCookie: false });
  check('使用邀请码注册账号', guest1.status === 201 && guest1.body?.user?.username === 'smoke_guest1');
  const guest2 = await postJson('/api/auth/register', { username: 'smoke_guest2', password: 'guest-pass-123', inviteCode }, { withCookie: false, keepCookie: false });
  check('邀请码可多次使用到上限', guest2.status === 201 && guest2.body?.user?.username === 'smoke_guest2');
  const guest3 = await postJson('/api/auth/register', { username: 'smoke_guest3', password: 'guest-pass-123', inviteCode }, { withCookie: false, keepCookie: false });
  check('邀请码用完即失效', guest3.status === 403 && guest3.body?.error?.code === 'INVITE_INVALID');
  const badLogin = await postJson('/api/auth/login', { username: 'smoke_user', password: 'wrong-password' }, { withCookie: false, keepCookie: false });
  check('错误密码被拒绝', badLogin.status === 401 && badLogin.body?.error?.code === 'INVALID_CREDENTIALS');
  const storage = await json('/api/storage');
  check('隔离 SQLite 存储', storage.status === 200 && storage.body?.storage?.driver === 'sqlite');
  const models = await json('/api/models');
  check('模型连接接口', models.status === 200 && Array.isArray(models.body?.connections));
  const version = await json('/api/app/version?platform=android&versionCode=1', { withCookie: false });
  check('App 更新接口', version.status === 200 && version.body?.platform === 'android' && typeof version.body?.updateAvailable === 'boolean');
  const created = await postJson('/api/books', { title: '冒烟测试作品' });
  check('创建临时作品', created.status === 201 && created.body?.book?.title === '冒烟测试作品');
  const books = await json('/api/books');
  check('作品列表', books.status === 200 && books.body?.books?.length === 1);
  const chapterCreated = await postJson(`/api/books/${created.body?.book?.id}/chapters`, { title: '第一章 雨夜' });
  check('创建临时章节', chapterCreated.status === 201 && chapterCreated.body?.chapter?.title === '第一章 雨夜');
  const chapterId = chapterCreated.body?.chapter?.id;
  const draftDocument = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '雨夜来客' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '青石巷的雨下了一整夜，沈青提着灯笼走进旧书铺，寻找那封失踪多年的信。' }] },
    { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: '“故事从雨夜开始。”' }] }] },
  ] };
  const saved = await json(`/api/chapters/${chapterId}/draft`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: chapterCreated.body?.chapter?.version, title: '第一章 雨夜', outline: '沈青在旧书铺发现线索', document: draftDocument }) });
  check('保存章节草稿', saved.status === 200 && saved.body?.chapter?.wordCount > 0);
  const wordCount = saved.body?.chapter?.wordCount ?? 0;
  const stats = await json('/api/stats/writing');
  check('写作统计', stats.status === 200 && stats.body?.todayWords === wordCount && stats.body?.streakDays >= 1 && stats.body?.days?.length === 14 && stats.body?.totalWords === wordCount, `今日 ${stats.body?.todayWords} 字，连续 ${stats.body?.streakDays} 天`);
  const searched = await json(`/api/search?q=${encodeURIComponent('旧书铺')}`);
  check('全库搜索章节正文', searched.status === 200 && searched.body?.chapters?.some((hit) => hit.id === chapterId && hit.snippet.includes('旧书铺')) && searched.body?.total >= 1);
  const searchedTitle = await json(`/api/search?q=${encodeURIComponent('冒烟测试')}`);
  check('全库搜索作品', searchedTitle.status === 200 && searchedTitle.body?.books?.some((hit) => hit.id === created.body?.book?.id));
  const docxResponse = await fetch(`${base}/api/books/${created.body?.book?.id}/export?format=docx`, { headers: { cookie } });
  const docxBuffer = Buffer.from(await docxResponse.arrayBuffer());
  const docxText = docxBuffer.toString('latin1');
  let docxOk = false;
  try {
    const files = unzipSync(new Uint8Array(docxBuffer));
    const documentXml = strFromU8(files['word/document.xml'] ?? new Uint8Array());
    docxOk = Boolean(files['word/styles.xml'] && files['[Content_Types].xml'] && documentXml.includes('雨夜来客') && documentXml.includes('沈青') && documentXml.includes('故事从雨夜开始'));
  } catch { docxOk = false; }
  check('导出 Word 文档', docxResponse.status === 200 && (docxResponse.headers.get('content-type') ?? '').includes('wordprocessingml') && docxBuffer[0] === 0x50 && docxBuffer[1] === 0x4b && docxText.includes('word/document.xml') && (docxResponse.headers.get('content-disposition') ?? '').includes('.docx') && docxOk);
  const epubResponse = await fetch(`${base}/api/books/${created.body?.book?.id}/export?format=epub`, { headers: { cookie } });
  const epubBuffer = Buffer.from(await epubResponse.arrayBuffer());
  const epubText = epubBuffer.toString('latin1');
  let epubOk = false;
  try {
    const files = unzipSync(new Uint8Array(epubBuffer));
    const mimetype = strFromU8(files['mimetype'] ?? new Uint8Array());
    const chapterXhtml = Object.keys(files)
      .filter((name) => /^OEBPS\/chapter-\d+\.xhtml$/.test(name))
      .map((name) => strFromU8(files[name]))
      .join('');
    epubOk = mimetype === 'application/epub+zip' && Boolean(files['OEBPS/content.opf'] && files['OEBPS/nav.xhtml'])
      && chapterXhtml.includes('雨夜来客') && chapterXhtml.includes('沈青') && chapterXhtml.includes('故事从雨夜开始');
  } catch { epubOk = false; }
  check('导出 EPUB 电子书', epubResponse.status === 200 && (epubResponse.headers.get('content-type') ?? '').includes('epub+zip') && epubBuffer[0] === 0x50 && epubBuffer[1] === 0x4b && epubText.includes('epub+zip') && epubText.includes('OEBPS/content.opf') && (epubResponse.headers.get('content-disposition') ?? '').includes('.epub') && epubOk, epubOk ? '' : 'EPUB 内容校验未通过');
  const backup = await postJson('/api/backups', {});
  check('创建隔离备份', backup.status === 201 && typeof backup.body?.backup?.id === 'string');
  const catalog = await json('/api/backups');
  check('备份列表', catalog.status === 200 && catalog.body?.backups?.some((item) => item.id === backup.body?.backup?.id));
  const rejected = await json('/api/backups', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  check('拒绝非 JSON 写请求', rejected.status === 403);
  const foreignHost = await rawGet('/api/storage', { host: 'example.com' });
  check('默认仅接受本机 Host', foreignHost.status === 403);
  const deleted = await json(`/api/books/${created.body?.book?.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: '冒烟测试作品' }) });
  check('删除临时作品', deleted.status === 200 && deleted.body?.deleted === true);
  const afterDelete = await json('/api/backups');
  check('删除前自动备份', afterDelete.status === 200 && afterDelete.body?.backups?.some((item) => item.id.startsWith('before-delete/')));
  const cleanup = await json('/api/backups/cleanup');
  check('备份清理预览', cleanup.status === 200 && typeof cleanup.body?.fingerprint === 'string');
  const booksAfter = await json('/api/books');
  check('删除后作品列表为空', booksAfter.status === 200 && booksAfter.body?.books?.length === 0);
  const logout = await postJson('/api/auth/logout', {});
  const afterLogout = await json('/api/books');
  check('退出登录后会话失效', logout.status === 200 && afterLogout.status === 401);
  const relogin = await postJson('/api/auth/login', { username: 'smoke_user', password: 'smoke-pass-123' }, { withCookie: false });
  check('重新登录', relogin.status === 200 && relogin.body?.user?.username === 'smoke_user');
  const accountCliList = await accountCli('list');
  check('服务运行时账号命令可用', accountCliList.code === 0 && accountCliList.output.includes('smoke_user'), accountCliList.code === 0 ? '' : accountCliList.output.trim().slice(-200));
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
