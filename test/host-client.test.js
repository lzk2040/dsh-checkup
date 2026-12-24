import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { apply, handleCheckupRequest, isAuthorizedRequest, name, ROUTE_PREFIX } from '../src/host/index.js';
import { runSecurityAudit } from '../src/core/rules/security.js';
import { runHygieneAudit } from '../src/core/rules/hygiene.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function createMockRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 200,
    headers,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    end(chunk) {
      body = String(chunk || '');
    },
    json() {
      return JSON.parse(body);
    },
  };
}

test('Host 安全准入校验应拦截跨站、非回环与非法 Origin 请求', () => {
  assert.equal(isAuthorizedRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { origin: 'http://localhost:3000' } }).ok, true);
  assert.equal(isAuthorizedRequest({ socket: { remoteAddress: '::1' }, headers: {} }).ok, true);
  assert.equal(isAuthorizedRequest({ socket: { remoteAddress: '192.168.1.99' }, headers: {} }).ok, false);
  assert.equal(isAuthorizedRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'sec-fetch-site': 'cross-site' } }).ok, false);
  assert.equal(isAuthorizedRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { origin: 'https://evil.example.com' } }).ok, false);
});

test('Host apply() 应注册 /api/dsh-checkup 路由并拦截无写意图头的 POST 与跨站请求', async () => {
  assert.equal(name, 'dsh-checkup');
  let registered = null;
  let toolRegistered = false;

  const mockCtx = {
    tools: { register: () => { toolRegistered = true; } },
    inject(deps, cb) {
      assert.deepEqual(deps, ['webServer']);
      cb({
        effect(fn) { fn(); },
        webServer: {
          register(spec) { registered = spec; },
        },
      });
    },
  };

  apply(mockCtx);
  assert.equal(toolRegistered, false, 'dsh-checkup 不应向模型注册任何 Agent 工具');
  assert.ok(registered, '应通过 webServer.register 注册路由');
  assert.equal(registered.kind, 'prefix');
  assert.equal(registered.path, ROUTE_PREFIX);

  // DELETE 应返回 405
  const res405 = createMockRes();
  await handleCheckupRequest(mockCtx, { method: 'DELETE', url: `${ROUTE_PREFIX}/report`, socket: { remoteAddress: '127.0.0.1' }, headers: {} }, res405);
  assert.equal(res405.statusCode, 405);

  // 缺少 X-DSH-Checkup-Intent 的 POST 应返回 403（防 CSRF）
  const resNoIntent = createMockRes();
  await handleCheckupRequest(mockCtx, { method: 'POST', url: `${ROUTE_PREFIX}/fix`, socket: { remoteAddress: '127.0.0.1' }, headers: {} }, resNoIntent);
  assert.equal(resNoIntent.statusCode, 403);

  // 跨站 GET 应返回 403
  const res403 = createMockRes();
  await handleCheckupRequest(mockCtx, { method: 'GET', url: `${ROUTE_PREFIX}/report`, socket: { remoteAddress: '127.0.0.1' }, headers: { origin: 'https://attacker.test' } }, res403);
  assert.equal(res403.statusCode, 403);
});

test('Client 模块应符合 window.__ModuleLoader__.load 契约并注入 settings.section', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const clientCode = fs.readFileSync(path.join(ROOT_DIR, 'src/client/index.js'), 'utf8');

  let loadedModule = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) { loadedModule = def; },
      },
    },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }),
    Blob: class {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
    document: { createElement: () => ({ click() {} }) },
  };

  vm.runInNewContext(clientCode, sandbox);
  assert.ok(loadedModule, '应调用 window.__ModuleLoader__.load');
  assert.equal(loadedModule.id, pkg.name, 'Client 模块 id 必须与 package.json name 一致');

  const fakeReact = {
    createElement: () => null,
    Fragment: Symbol('Fragment'),
    useState: (v) => [v, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  };
  const exported = loadedModule.factory((id) => {
    if (id === 'react') return fakeReact;
    throw new Error(`unexpected require: ${id}`);
  });

  assert.equal(typeof exported.apply, 'function');

  let injectedSlot = null;
  let registeredMeta = null;
  exported.apply({
    slots: {
      inject(slotName, fn) {
        injectedSlot = slotName;
        fn();
      },
      register(meta, component) {
        registeredMeta = { meta, component };
      },
    },
  });

  assert.equal(injectedSlot, 'settings.section');
  assert.equal(registeredMeta.meta.id, 'dsh-checkup');
  assert.equal(typeof registeredMeta.component, 'function');
});

test('自我体检（Dogfooding）：@lzk2040/dsh-checkup 自身必须 0 安全警告、0 清单异常', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const selfCtx = {
    profileName: 'self',
    profileDir: ROOT_DIR,
    pkgPath: path.join(ROOT_DIR, 'package.json'),
    pkg,
    pkgError: null,
    bundles: [pkg.name],
    bundleSet: new Set([pkg.name]),
    patchPath: path.join(ROOT_DIR, 'cordis.patch.yml'),
    patch: { exists: false, raw: '', lines: [], entries: [], brokenCommentLines: [] },
    plugins: [
      {
        name: pkg.name,
        bareName: 'dsh-checkup',
        versionSpec: '0.2.0',
        installedVersion: pkg.version,
        official: false,
        enabled: true,
        dir: ROOT_DIR,
        exists: true,
        pkg,
      },
    ],
  };

  const sec = runSecurityAudit(selfCtx);
  const hyg = runHygieneAudit(selfCtx);

  assert.deepEqual(sec.issues, [], `自身安全体检应为 0 问题，实际: ${JSON.stringify(sec.issues)}`);
  assert.deepEqual(hyg.issues, [], `自身清单体检应为 0 问题，实际: ${JSON.stringify(hyg.issues)}`);
});
