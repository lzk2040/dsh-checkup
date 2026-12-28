import {
  applyFix,
  formatMarkdownReport,
  formatShareSummary,
  listProfiles,
  listSnapshots,
  resolveDshHome,
  rollbackSnapshot,
  runCheckup,
  selectDefaultProfile,
} from '../core/index.js';
import { collectRuntimeProbe } from './probe.js';

export const name = 'dsh-checkup';
export const ROUTE_PREFIX = '/api/dsh-checkup';
export const WRITE_INTENT_HEADER = 'x-dsh-checkup-intent';
export const WRITE_INTENT_VALUE = 'write';

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const MAX_BODY_BYTES = 16 * 1024;

/**
 * 严格的同源与本机回环准入校验；写操作额外要求防 CSRF 自定义请求头
 */
export function isAuthorizedRequest(req, { requireWriteIntent = false } = {}) {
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
        parsed.protocol === 'dsh-app:' ||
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

  if (requireWriteIntent) {
    const intent = String(req?.headers?.[WRITE_INTENT_HEADER] || '').toLowerCase();
    if (intent !== WRITE_INTENT_VALUE) {
      return { ok: false, status: 403, reason: 'Forbidden: missing write intent header' };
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body && typeof req.body === 'object') {
      return resolve(req.body);
    }
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * 处理 /api/dsh-checkup/* 体检、快照与可逆修复请求
 */
export async function handleCheckupRequest(ctx, req, res) {
  const method = String(req?.method || 'GET').toUpperCase();
  const isWrite = method === 'POST';

  if (method !== 'GET' && method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }

  const auth = isAuthorizedRequest(req, { requireWriteIntent: isWrite });
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.reason });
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

    if (method === 'GET') {
      if (subPath === '/profiles') {
        const profiles = listProfiles(dshHome);
        const defaultProfile = selectDefaultProfile(dshHome);
        return sendJson(res, 200, { ok: true, dshHome, profiles, defaultProfile });
      }

      if (subPath === '/report' || subPath === '/') {
        const requestedProfile = url.searchParams.get('profile') || undefined;
        const report = runCheckup({ dshHome, profile: requestedProfile });
        report.runtime = collectRuntimeProbe(ctx);
        return sendJson(res, 200, { ok: true, report });
      }

      if (subPath === '/markdown') {
        const requestedProfile = url.searchParams.get('profile') || undefined;
        const category = url.searchParams.get('category') || undefined;
        const report = runCheckup({ dshHome, profile: requestedProfile, saveHistory: false });
        report.runtime = collectRuntimeProbe(ctx);
        const markdown = formatMarkdownReport(report, { redact: true, category });
        return sendJson(res, 200, { ok: true, markdown });
      }

      if (subPath === '/share') {
        const requestedProfile = url.searchParams.get('profile') || undefined;
        const report = runCheckup({ dshHome, profile: requestedProfile, saveHistory: false });
        report.runtime = collectRuntimeProbe(ctx);
        const summary = formatShareSummary(report, { redact: true });
        return sendJson(res, 200, { ok: true, summary });
      }

      if (subPath === '/snapshots') {
        const profileName = selectDefaultProfile(dshHome, url.searchParams.get('profile') || undefined);
        const snapshots = profileName ? listSnapshots(dshHome, profileName) : [];
        return sendJson(res, 200, { ok: true, profile: profileName, snapshots });
      }

      return sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${subPath}` });
    }

    // POST 写接口：/fix 与 /rollback
    const body = await readJsonBody(req);

    if (subPath === '/fix') {
      const result = applyFix({
        dshHome,
        profile: body.profile,
        action: body.action,
        target: body.target,
        dryRun: Boolean(body.dryRun),
      });
      return sendJson(res, 200, { ok: true, result });
    }

    if (subPath === '/rollback') {
      const profileName = selectDefaultProfile(dshHome, body.profile);
      const result = rollbackSnapshot({
        dshHome,
        profileName,
        snapshotId: body.snapshotId,
      });
      return sendJson(res, 200, { ok: true, result });
    }

    return sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${subPath}` });
  } catch (err) {
    return sendJson(res, 400, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Cordis 插件主入口（零 Agent 工具注册，纯诊断与可逆修复服务）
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
    ctx.logger?.info?.('dsh-checkup: host plugin ready (0 agent tools, snapshot rollback enabled)');
  } catch {
    // 忽略日志异常
  }
}
