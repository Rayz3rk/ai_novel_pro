import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const androidDir = join(root, 'apps', 'android');
const versionFile = join(androidDir, 'version.properties');
const privateDir = resolve(root, process.env.NOVEL_PRIVATE_DIR ?? '../novel-private');
const keyDir = join(privateDir, 'android');
const keyFile = join(keyDir, 'shujian-release.jks');
const keyPropsFile = join(keyDir, 'keystore.properties');
const outputDir = resolve(process.env.NOVEL_APP_DIR ?? join(root, 'artifacts', 'app'));

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--') continue;
    if (arg === '--version-name') result.versionName = argv[++index];
    else if (arg === '--version-code') result.versionCode = Number(argv[++index]);
    else if (arg === '--notes') result.notes = argv[++index];
    else if (arg === '--help' || arg === '-h') result.help = true;
    else throw new Error(`未知参数：${arg}`);
  }
  return result;
}

function readVersion() {
  const values = {};
  for (const line of readFileSync(versionFile, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) values[match[1]] = match[2].trim();
  }
  return { code: Number(values.VERSION_CODE ?? '1'), name: values.VERSION_NAME ?? '1.0.0' };
}

function ensureKeystore() {
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  if (existsSync(keyFile) && existsSync(keyPropsFile)) {
    const props = readFileSync(keyPropsFile, 'utf8');
    if (props.includes('storePassword=')) return;
  }
  const keytool = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool')
    : 'keytool';
  const password = randomBytes(18).toString('base64url');
  const alias = 'shujian';
  const result = spawnSync(keytool, [
    '-genkeypair', '-keystore', keyFile, '-alias', alias, '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-storepass', password, '-keypass', password,
    '-dname', 'CN=Shujian, OU=Personal, O=Shujian, L=Local, ST=Local, C=CN', '-noprompt',
  ], { stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) throw new Error('生成签名密钥失败。请确认已安装 JDK 并设置 JAVA_HOME。');
  writeFileSync(keyPropsFile, [
    `storeFile=${keyFile.replace(/\\/g, '/')}`,
    `storePassword=${password}`,
    `keyAlias=${alias}`,
    `keyPassword=${password}`,
    '',
  ].join('\n'), { encoding: 'utf8', mode: 0o600 });
  console.log(`已生成发布签名密钥：${keyFile}`);
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log([
    '用法：pnpm app:build [-- --version-name 1.0.1] [-- --version-code 2] [-- --notes "更新说明"]',
    '说明：只给 --version-name 时会自动把 versionCode 加 1；安装包输出到 artifacts/app，并更新 android.json。',
  ].join('\n'));
  process.exit(0);
}

try {
  if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT) throw new Error('未找到 ANDROID_HOME，请先安装 Android SDK 并设置环境变量。');
  const current = readVersion();
  let nextName = args.versionName ?? current.name;
  let nextCode = args.versionCode ?? (args.versionName && args.versionName !== current.name ? current.code + 1 : current.code);
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(nextName)) throw new Error('版本名格式应类似 1.0.0 或 1.0.1。');
  if (!Number.isSafeInteger(nextCode) || nextCode < 1) throw new Error('versionCode 必须是正整数。');
  if (nextCode < current.code) throw new Error(`versionCode 不能小于当前值 ${current.code}。`);
  writeFileSync(versionFile, `VERSION_CODE=${nextCode}\nVERSION_NAME=${nextName}\n`, 'utf8');

  ensureKeystore();

  const gradleArgs = ['assembleRelease', '--console=plain'];
  const gradleEnv = { ...process.env, SHUJIAN_KEYSTORE_PROPERTIES: keyPropsFile };
  const build = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', join(androidDir, 'gradlew.bat'), ...gradleArgs], { cwd: androidDir, env: gradleEnv, stdio: 'inherit', windowsHide: true })
    : spawnSync(join(androidDir, 'gradlew'), gradleArgs, { cwd: androidDir, env: gradleEnv, stdio: 'inherit' });
  if (build.status !== 0) throw new Error('Gradle 构建失败。');

  const apkSource = join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  if (!existsSync(apkSource)) throw new Error(`未找到构建产物：${apkSource}`);
  mkdirSync(outputDir, { recursive: true });
  const fileName = `shujian-android-${nextName}.apk`;
  const target = join(outputDir, fileName);
  copyFileSync(apkSource, target);
  for (const entry of readdirSync(outputDir)) {
    if (entry.endsWith('.apk') && entry !== fileName) unlinkSync(join(outputDir, entry));
  }
  const data = readFileSync(target);
  const sha256 = createHash('sha256').update(data).digest('hex');
  const manifestFile = join(outputDir, 'android.json');
  let previousNotes = '';
  if (existsSync(manifestFile)) {
    try {
      const previous = JSON.parse(readFileSync(manifestFile, 'utf8'));
      if (previous.versionName === nextName && typeof previous.notes === 'string') previousNotes = previous.notes;
    } catch { /* Ignore a broken previous manifest. */ }
  }
  const manifest = {
    platform: 'android',
    versionCode: nextCode,
    versionName: nextName,
    file: fileName,
    sha256,
    size: data.length,
    notes: args.notes ?? previousNotes ?? '应用内更新：稳定性与体验改进。',
    publishedAt: new Date().toISOString(),
  };
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log('');
  console.log(`构建完成：${target}（${(statSync(target).size / 1048576).toFixed(2)} MB）`);
  console.log(`SHA-256：${sha256}`);
  console.log(`更新清单：${manifestFile}`);
  console.log(`下载地址：/api/app/download/${encodeURIComponent(fileName)}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
