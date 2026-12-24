import { listProfiles, resolveDshHome, runCheckup, selectDefaultProfile } from '../core/index.js';
import { collectRuntimeProbe } from './probe.js';

export const name = 'dsh-checkup';
export const ROUTE_PREFIX = '/api/dsh-checkup';

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * 严格的同源与本机回环准入校验，防止浏览器中任意外部网页跨站调用本插件 API
 */
export function isAuthorizedRequest(req) {
  const remoteAddress = req?.socket?.remoteAddress || '';
  if (remoteAddress && !LOOPBACK_ADDRS.has(remoteAddress)) {
    return { ok: false, status: 403, reason: 'Forbidden: non-loopback client' };
  }

  const secFetchSite = String(req?.headers?.['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    return { ok: false, status: 403, reason: 'Forbidden: cross-site request blocked' };
  }

  const origin = req?.headers?.origin;
  if (origin && origin !== 'null') {
    try {
      const parsed = new URL(origin);
      const isLocalOrigin =
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '[::1]';
      if (!isLocalOrigin) {
        return { ok: false, status: 403, reason: 'Forbidden: untrusted origin' };
      }
    } catch {
      return { ok: false, status: 403, reason: 'Forbidden: invalid origin header' };
    }
  }

  return { ok: true };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(body);
}

/**
 * 处理 /api/dsh-checkup/* 只读体检请求
 */
export function handleCheckupRequest(ctx, req, res) {
  const auth = isAuthorizedRequest(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.reason });
  }

  const method = String(req?.method || 'GET').toUpperCase();
  if (method !== 'GET') {
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed (read-only API)' });
  }

  let url;
  try {
    url = new URL(req.url || '/', 'http://127.0.0.1');
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Invalid request URL' });
  }

  const subPath = url.pathname.startsWith(ROUTE_PREFIX)
    ? url.pathname.slice(ROUTE_PREFIX.length) || '/'
    : url.pathname;

  try {
    const dshHome = resolveDshHome();

    if (subPath === '/profiles') {
      const profiles = listProfiles(dshHome);
      const defaultProfile = selectDefaultProfile(dshHome);
      return sendJson(res, 200, {
        ok: true,
        dshHome,
        profiles,
        defaultProfile,
      });
    }

    if (subPath === '/report' || subPath === '/') {
      const requestedProfile = url.searchParams.get('profile') || undefined;
      const report = runCheckup({ dshHome, profile: requestedProfile });
      report.runtime = collectRuntimeProbe(ctx);
      return sendJson(res, 200, { ok: true, report });
    }

    return sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${subPath}` });
  } catch (err) {
    return sendJson(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Cordis 插件主入口（零 Agent 工具注册，纯只读诊断服务）
 */
export function apply(ctx) {
  try {
    ctx.inject?.(['webServer'], (child) => {
      try {
        const registerRoute = () =>
          child.webServer.register({
            kind: 'prefix',
            path: ROUTE_PREFIX,
            handler: (req, res) => handleCheckupRequest(ctx, req, res),
          });

        if (typeof child.effect === 'function') {
          child.effect(registerRoute, 'dsh-checkup: http route');
        } else {
          registerRoute();
        }
      } catch (err) {
        ctx.logger?.warn?.(`dsh-checkup: route registration skipped: ${err?.message || err}`);
      }
    });
  } catch (err) {
    ctx.logger?.warn?.(`dsh-checkup: inject webServer failed: ${err?.message || err}`);
  }

  try {
    ctx.logger?.info?.('dsh-checkup: host plugin ready (read-only mode, 0 agent tools)');
  } catch {
    // 忽略日志异常
  }
}
