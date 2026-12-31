import type { FastifyRequest } from 'fastify';
import { AppError } from './errors.js';

export interface RequestBoundaryOptions {
  /** Accept public host names (for tunnel/reverse-proxy deployment) instead of loopback only. API routes still require login. */
  publicAccess: boolean;
  /** Optional host allowlist (hostname or host:port); loopback names remain allowed. */
  allowedHosts: string[];
}

export function boundaryOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): RequestBoundaryOptions {
  const flag = (env.NOVEL_PUBLIC_ACCESS ?? '').trim().toLowerCase();
  const publicAccess = flag === '1' || flag === 'true' || flag === 'yes';
  const allowedHosts = (env.NOVEL_ALLOWED_HOSTS ?? '').split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  return { publicAccess, allowedHosts };
}

function rejected(): never {
  throw new AppError(403, 'LOCAL_REQUEST_REQUIRED', '服务只接受来自书间页面的请求，请从书间的访问地址重新打开。');
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === 'localhost.' || hostname === '[::1]' || hostname === '::1' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

function authority(value: unknown, options: RequestBoundaryOptions): URL {
  if (typeof value !== 'string' || !value || /[\s\\/@?#]/.test(value)) return rejected();
  let parsed: URL;
  try { parsed = new URL(`http://${value}`); } catch { return rejected(); }
  const hostname = parsed.hostname.toLowerCase();
  if (options.publicAccess || options.allowedHosts.length > 0) {
    if (!isLoopbackHost(hostname) && options.allowedHosts.length > 0) {
      const host = parsed.host.toLowerCase();
      if (!options.allowedHosts.includes(hostname) && !options.allowedHosts.includes(host)) return rejected();
    }
    return parsed;
  }
  if (!isLoopbackHost(hostname)) return rejected();
  return parsed;
}

/** Stop rebinding/cross-site browser requests before they can read or mutate workspace state. */
export function assertLocalRequest(request: FastifyRequest, options: RequestBoundaryOptions = { publicAccess: false, allowedHosts: [] }): void {
  const host = authority(request.headers.host, options);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    // Cross-site "simple" requests can omit Origin and Fetch-Metadata; requiring a JSON media type forces a CORS preflight.
    const contentType = request.headers['content-type'];
    if (typeof contentType !== 'string' || !/^application\/json(?:\s*;|$)/i.test(contentType)) return rejected();
  }
  const path = request.url.split('?')[0] ?? '/';
  const publicNavigation = ['GET', 'HEAD'].includes(request.method) && path !== '/api' && !path.startsWith('/api/')
    && request.headers['sec-fetch-mode'] === 'navigate' && request.headers['sec-fetch-dest'] === 'document';
  if (request.headers['sec-fetch-site'] === 'cross-site' && !publicNavigation) return rejected();
  const rawOrigin = request.headers.origin;
  // Non-browser clients and normal same-origin GETs need not send Origin.
  if (rawOrigin === undefined) return;
  if (typeof rawOrigin !== 'string' || rawOrigin === 'null') return rejected();
  let origin: URL;
  try { origin = new URL(rawOrigin); } catch { return rejected(); }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) return rejected();
  const expected = `${request.protocol}://${host.host}`;
  if (origin.origin !== expected) return rejected();
}
