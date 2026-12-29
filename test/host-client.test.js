import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  admissionFacts,
  apply,
  evaluateHostAdmission,
  handleCheckupRequest,
  isAuthorizedRequest,
  name,
  ROUTE_PREFIX,
} from '../src/host/index.js';
import { collectRuntimeProbe } from '../src/host/probe.js';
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
  assert.equal(isAuthorizedRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { origin: 'dsh-app://app' } }).ok, true);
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
      if (deps.includes('webServer')) {
        cb({
          effect(fn) { fn(); },
          webServer: {
            register(spec) { registered = spec; },
          },
        });
      }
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

test('Host 应接入 DSH 官方 connection.admit / requestRejection 路由准入，且 package.json 兼容 DSH 0.4+', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.engines?.dsh, '>=0.2.3', '顶层 engines.dsh 不应锁死 <0.4.0-0 上限');
  assert.equal(pkg.dsh?.engines?.dsh, '>=0.2.3', 'dsh.engines.dsh 不应锁死 <0.4.0-0 上限');

  // 1. 验证 admissionFacts 正确拼装请求 URL 与字段
  const facts = admissionFacts({
    method: 'POST',
    url: `${ROUTE_PREFIX}/fix`,
    headers: { host: '127.0.0.1:4123' },
    socket: { remoteAddress: '127.0.0.1', encrypted: false },
  });
  assert.equal(facts.method, 'POST');
  assert.equal(facts.url, `http://127.0.0.1:4123${ROUTE_PREFIX}/fix`);

  // 2. 验证 apply() 声明注入 ['connection', 'connection.authentication'] 并把路由请求先过 connection.admit
  const injectedDeps = [];
  let registered = null;
  let admitResult = { rejection: 401 };
  let admitCalledWith = null;

  const connService = {
    admit(f) {
      admitCalledWith = f;
      return admitResult;
    },
  };

  const fullCtx = {
    get(key) {
      return key === 'connection' ? connService : undefined;
    },
    inject(deps, cb) {
      injectedDeps.push(deps);
      if (deps.includes('webServer')) {
        cb({
          effect(fn) { fn(); },
          webServer: { register(spec) { registered = spec; } },
        });
      } else if (deps.includes('connection')) {
        cb({
          get(key) {
            return key === 'connection' ? connService : undefined;
          },
        });
      }
    },
  };

  apply(fullCtx);
  assert.ok(
    injectedDeps.some((d) => d.includes('connection') && d.includes('connection.authentication')),
    'apply() 应通过 ctx.inject(["connection", "connection.authentication"]) 接入官方路由准入'
  );
  assert.ok(registered?.handler);

  // connection.admit 返回 { rejection: 401 } -> 应直接返回 401
  const res401 = createMockRes();
  await registered.handler(
    { method: 'GET', url: `${ROUTE_PREFIX}/profiles`, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:3000' } },
    res401
  );
  assert.equal(res401.statusCode, 401);
  assert.ok(admitCalledWith && admitCalledWith.url.includes('/api/dsh-checkup/profiles'));

  // connection.admit 返回 undefined 或抛错 -> 必须 fail-closed 返回 403
  assert.equal(
    evaluateHostAdmission({ get: () => ({ admit: () => undefined }) }, { method: 'GET', url: '/', headers: {}, socket: {} }).status,
    403
  );
  assert.equal(
    evaluateHostAdmission({ get: () => ({ admit: () => { throw new Error('boom'); } }) }, { method: 'GET', url: '/', headers: {}, socket: {} }).status,
    403
  );

  // connection.admit 返回 { peer } -> 准入通过
  assert.equal(
    evaluateHostAdmission({ get: () => ({ admit: () => ({ peer: { id: 'local' } }) }) }, { method: 'GET', url: '/', headers: {}, socket: {} }).ok,
    true
  );

  // 兼容旧版 connection.requestRejection(req) 返回 403
  assert.equal(
    evaluateHostAdmission({ get: () => ({ requestRejection: () => 403 }) }, { method: 'GET', url: '/', headers: {}, socket: {} }).status,
    403
  );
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
  assert.ok(Array.isArray(exported.inject) && exported.inject.includes('slots'), 'Client 插件必须声明 inject: ["slots"]');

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

  // 验证 Client 源码包含 Core-First 升级关键元素与剪贴板降级回退
  assert.ok(clientCode.includes('/markdown'), 'Client 应调用 /api/dsh-checkup/markdown 接口');
  assert.ok(clientCode.includes('复制脱敏报告'), 'Client 应提供一键复制脱敏报告按钮');
  assert.ok(clientCode.includes('execCommand'), 'Client 应包含剪贴板 API 不可用时的 execCommand 降级回退');
  assert.ok(clientCode.includes('bisect start'), 'Client 应露出离线 CLI bisect 急救引导');
  assert.ok(clientCode.includes('topDiskPlugins'), 'Client 应渲染折叠式体积与 Token Top 榜');
  assert.equal(
    clientCode.includes('第三方插件: ${report.stats.thirdPartyPlugins}（启用 ${report.stats.enabledBundles}）'),
    false,
    '不应把包含官方包的 enabledBundles 嵌套写成第三方插件启用数'
  );
  assert.ok(clientCode.includes('已启用 Bundles:'), '应独立展示已启用 Bundles 总数');
  assert.ok(clientCode.includes('复制晒分摘要'), 'Client 应提供一键复制晒分摘要按钮');
  assert.ok(clientCode.includes('反馈误报 / 提建议'), 'Client 底部栏应提供反馈入口');
  assert.ok(clientCode.includes('GitHub ★'), 'Client 底部栏应提供 GitHub 仓库入口');
  assert.ok(clientCode.includes('addedIssueIds'), 'Client 应对新增问题打上新增标签');
});

test('Client 复制脱敏报告在 Clipboard API 受限时应降级为 textarea + execCommand 无报错完成', async () => {
  const clientCode = fs.readFileSync(path.join(ROOT_DIR, 'src/client/index.js'), 'utf8');
  let loadedModule = null;
  let execCopyCalledWith = null;
  const fakeTextarea = {
    value: '',
    style: {},
    setAttribute() {},
    select() {},
  };

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) { loadedModule = def; },
      },
      navigator: {
        clipboard: {
          writeText: async () => { throw new Error('Clipboard blocked'); },
        },
      },
    },
    fetch: async () => ({
      ok: true,
      json: async () => ({ ok: true, markdown: '## Redacted Report\n' }),
    }),
    Blob: class {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
    document: {
      createElement: () => fakeTextarea,
      body: {
        appendChild() {},
        removeChild() {},
      },
      execCommand: (cmd) => {
        if (cmd === 'copy') execCopyCalledWith = fakeTextarea.value;
        return true;
      },
    },
  };

  vm.runInNewContext(clientCode, sandbox);

  let noticeText = '';
  const stateValues = [
    ['desktop'], // profiles
    'desktop', // selectedProfile
    {
      profile: 'desktop',
      durationMs: 12,
      stats: { thirdPartyPlugins: 1, enabledBundles: 1 },
      scores: {
        overall: 95,
        grade: 'A',
        counts: { critical: 0, warning: 0, info: 0 },
        categoryScores: { security: 100, conflict: 100, budget: 90, hygiene: 90 },
      },
      summaries: { budget: { totalDiskBytes: 2048, totalEstimatedTokens: 220, topDiskPlugins: [] } },
      issues: [],
    }, // report
    [], // snapshots
    false, // showSnapshots
    false, // showTopBudget
    false, // loading
    '', // busyAction
    '', // error
    '', // notice
    'all', // catFilter
    'all', // sevFilter
    0, // scanStage
  ];
  let hookIdx = 0;

  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    Fragment: Symbol('Fragment'),
    useState: () => {
      const idx = hookIdx++;
      return [
        stateValues[idx],
        (val) => {
          if (idx === 9) noticeText = val;
        },
      ];
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  };

  const exported = loadedModule.factory(() => fakeReact);
  let Component = null;
  exported.apply({
    slots: {
      inject(_name, fn) { fn(); },
      register(_meta, comp) { Component = comp; },
    },
  });

  const tree = Component();
  const findButton = (node, label) => {
    if (!node || typeof node !== 'object') return null;
    if (node.type === 'button' && node.children.includes(label)) return node;
    for (const child of node.children || []) {
      const flat = Array.isArray(child) ? child : [child];
      for (const c of flat) {
        const hit = findButton(c, label);
        if (hit) return hit;
      }
    }
    return null;
  };

  const copyBtn = findButton(tree, '复制脱敏报告');
  assert.ok(copyBtn && typeof copyBtn.props.onClick === 'function', '应渲染可点击的「复制脱敏报告」按钮');
  await copyBtn.props.onClick();

  assert.equal(execCopyCalledWith, '## Redacted Report\n', 'Clipboard API 失败时应降级为 execCommand 复制');
  assert.ok(noticeText.includes('已复制脱敏 Markdown'), `应显示成功提示，实际: ${noticeText}`);
});

test('Client 体检加载态在首次无报告时应渲染四维流水线骨架屏，复检时保留旧报告并显示流光提示条', () => {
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

  const renderWithStates = (stateValues) => {
    let hookIdx = 0;
    const fakeReact = {
      createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
      Fragment: Symbol('Fragment'),
      useState: () => [stateValues[hookIdx++], () => {}],
      useEffect: () => {},
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
    };
    const exported = loadedModule.factory(() => fakeReact);
    let Component = null;
    exported.apply({
      slots: {
        inject(_name, fn) { fn(); },
        register(_meta, comp) { Component = comp; },
      },
    });
    return Component();
  };

  const collectText = (node, out = []) => {
    if (typeof node === 'string' || typeof node === 'number') {
      out.push(String(node));
    } else if (Array.isArray(node)) {
      for (const c of node) collectText(c, out);
    } else if (node && typeof node === 'object') {
      collectText(node.children, out);
    }
    return out;
  };

  const hasDataState = (node, expected) => {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some((c) => hasDataState(c, expected));
    if (node.props?.['data-checkup-state'] === expected) return true;
    return hasDataState(node.children, expected);
  };

  // 1. 首次加载态：loading=true, report=null -> 应展示四维流水线骨架屏而非空白
  const initialTree = renderWithStates([
    ['desktop'], 'desktop', null, [], false, false, true, '', '', '', 'all', 'all', 1,
  ]);
  const initialText = collectText(initialTree).join(' ');
  assert.equal(hasDataState(initialTree, 'initial-loading'), true, '首次加载应渲染 initial-loading 骨架屏容器');
  assert.ok(initialText.includes('四维只读体检'), '应展示四维体检进度说明');
  assert.ok(initialText.includes('冲突与劫持'), '应展示当前扫描步骤与四维骨架卡片');

  // 2. 复检态：loading=true, report!=null -> 应展示 rescanning 提示条且保留旧报告不闪白
  const rescanTree = renderWithStates([
    ['desktop'],
    'desktop',
    {
      version: '0.4.2',
      profile: 'desktop',
      durationMs: 25,
      stats: { thirdPartyPlugins: 3, enabledBundles: 4 },
      scores: {
        overall: 88,
        grade: 'B',
        counts: { critical: 0, warning: 1, info: 0 },
        categoryScores: { security: 90, conflict: 100, budget: 80, hygiene: 85 },
      },
      summaries: { budget: { totalDiskBytes: 10240, totalEstimatedTokens: 440, topDiskPlugins: [] } },
      issues: [],
    },
    [],
    false,
    false,
    true,
    '',
    '',
    '',
    'all',
    'all',
    2,
  ]);
  const rescanText = collectText(rescanTree).join(' ');
  assert.equal(hasDataState(rescanTree, 'rescanning'), true, '已有报告复检时应渲染 rescanning 提示条');
  assert.equal(hasDataState(rescanTree, 'initial-loading'), false, '复检时不应销毁旧报告退回首次骨架屏');
  assert.ok(rescanText.includes('正在复检 Profile "desktop"'), '应显示复检中提示');
  assert.ok(rescanText.includes('88'), '复检期间应保留原有评分展示');
});

test('collectRuntimeProbe 应只读计算运行时工具预估常驻 Token，且 /api/dsh-checkup/markdown 应返回脱敏报告', async () => {
  const probe = collectRuntimeProbe({
    tools: {
      list: () => [{ name: 'tool_a' }, { name: 'tool_b' }],
    },
  });
  assert.equal(probe.registeredToolsCount, 2);
  assert.equal(probe.estimatedRuntimeToolTokens, 440);

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-checkup-host-md-'));
  const prevHome = process.env.DSH_HOME;
  try {
    const profileDir = path.join(tmpHome, 'profiles', 'desktop');
    fs.mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true });
    fs.writeFileSync(
      path.join(profileDir, 'package.json'),
      JSON.stringify({
        name: 'dsh-profile-desktop',
        dependencies: {},
        dsh: { profile: { bundles: [] } },
      })
    );

    process.env.DSH_HOME = tmpHome;

    // 跨站访问 /markdown 应被 403 拦截
    const res403 = createMockRes();
    await handleCheckupRequest(
      {},
      {
        method: 'GET',
        url: `${ROUTE_PREFIX}/markdown?profile=desktop`,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { origin: 'https://evil.test' },
      },
      res403
    );
    assert.equal(res403.statusCode, 403);

    // 本机回环请求 /markdown 应返回 200 与脱敏 Markdown
    const res200 = createMockRes();
    await handleCheckupRequest(
      { tools: { list: () => [{ name: 't1' }] } },
      {
        method: 'GET',
        url: `${ROUTE_PREFIX}/markdown?profile=desktop`,
        socket: { remoteAddress: '127.0.0.1' },
        headers: {},
      },
      res200
    );
    assert.equal(res200.statusCode, 200);
    const payload = res200.json();
    assert.equal(payload.ok, true);
    assert.ok(payload.markdown.includes('## 🩺 DSH Checkup Report (`desktop`)'));
    assert.ok(payload.markdown.includes('Runtime Tools `1`'));
    assert.equal(payload.markdown.includes(tmpHome), false, 'Host /markdown 不应泄露本机绝对路径');

    // 本机回环请求 /share 应返回 200 与 4 行脱敏短摘要
    const resShare = createMockRes();
    await handleCheckupRequest(
      {},
      {
        method: 'GET',
        url: `${ROUTE_PREFIX}/share?profile=desktop`,
        socket: { remoteAddress: '127.0.0.1' },
        headers: {},
      },
      resShare
    );
    assert.equal(resShare.statusCode, 200);
    const sharePayload = resShare.json();
    assert.equal(sharePayload.ok, true);
    assert.ok(sharePayload.summary.includes('🩺 DSH 插件体检（desktop）'));
    assert.ok(sharePayload.summary.includes('https://github.com/lzk2040/dsh-checkup'));
    assert.equal(sharePayload.summary.includes(tmpHome), false, 'Host /share 不应泄露本机路径');
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('自我体检（Dogfooding）：@qingfeng155/dsh-checkup 自身必须 0 安全警告、0 清单异常', () => {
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
