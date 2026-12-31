import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { AppError } from './errors.js';

export interface AppReleaseManifest {
  platform: 'android';
  versionCode: number;
  versionName: string;
  file: string;
  sha256: string;
  size: number;
  notes: string;
  publishedAt: string;
}

function manifestPath(directory: string): string { return resolve(directory, 'android.json'); }

export function readReleaseManifest(directory: string): AppReleaseManifest | null {
  const file = manifestPath(directory);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const versionCode = Number(raw.versionCode);
    if (!Number.isSafeInteger(versionCode) || versionCode < 1) return null;
    if (typeof raw.versionName !== 'string' || !raw.versionName.trim() || raw.versionName.length > 40) return null;
    if (typeof raw.file !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.apk$/.test(raw.file)) return null;
    if (typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(raw.sha256)) return null;
    const directoryPath = resolve(directory);
    const apk = resolve(directoryPath, raw.file);
    if (!apk.startsWith(directoryPath + sep) || !existsSync(apk)) return null;
    const stat = statSync(apk);
    if (!stat.isFile() || stat.size <= 0) return null;
    return {
      platform: 'android',
      versionCode,
      versionName: raw.versionName.trim(),
      file: raw.file,
      sha256: raw.sha256.toLowerCase(),
      size: stat.size,
      notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 2000) : '',
      publishedAt: typeof raw.publishedAt === 'string' && !Number.isNaN(Date.parse(raw.publishedAt)) ? raw.publishedAt : stat.mtime.toISOString(),
    };
  } catch { return null; }
}

export function registerAppReleaseRoutes(app: FastifyInstance, options: { directory: string }): void {
  app.get('/api/app/version', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const query = (request.query ?? {}) as Record<string, unknown>;
    const platform = typeof query.platform === 'string' ? query.platform : 'android';
    const current = Number(query.versionCode);
    const currentVersionCode = Number.isSafeInteger(current) && current > 0 ? current : null;
    const latest = platform === 'android' ? readReleaseManifest(options.directory) : null;
    return {
      platform,
      currentVersionCode,
      updateAvailable: Boolean(latest && (currentVersionCode === null || latest.versionCode > currentVersionCode)),
      latest: latest ? {
        versionCode: latest.versionCode, versionName: latest.versionName, size: latest.size, sha256: latest.sha256,
        notes: latest.notes, publishedAt: latest.publishedAt, url: `/api/app/download/${encodeURIComponent(latest.file)}`,
      } : null,
    };
  });

  app.get('/api/app/download/:file', async (request, reply) => {
    const requested = (request.params as { file?: string }).file ?? '';
    const latest = readReleaseManifest(options.directory);
    if (!latest || latest.file !== requested) throw new AppError(404, 'NOT_FOUND', '安装包不存在或尚未发布。');
    const apk = resolve(options.directory, latest.file);
    return reply
      .header('content-type', 'application/vnd.android.package-archive')
      .header('content-length', String(latest.size))
      .header('content-disposition', `attachment; filename="${latest.file}"`)
      .header('cache-control', 'no-store')
      .send(createReadStream(apk));
  });
}
