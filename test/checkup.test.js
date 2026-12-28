import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCheckup } from '../src/core/index.js';

function createMockDshHome() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-checkup-test-'));
  const profileDir = path.join(tmpRoot, 'profiles', 'desktop');
  const nmDir = path.join(profileDir, 'node_modules');
  fs.mkdirSync(nmDir, { recursive: true });

  // 1. 构造有裸奔路由 & 注册工具的插件 A
  const pluginADir = path.join(nmDir, 'dsh-leaky-plugin');
  fs.mkdirSync(pluginADir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginADir, 'package.json'),
    JSON.stringify({
      name: 'dsh-leaky-plugin',
      version: '1.0.0',
      main: 'index.js',
      dsh: { client: { platform: 'web' } },
      exports: { '.': './index.js' }, // 故意缺失 ./client
    })
  );
  fs.writeFileSync(
    path.join(pluginADir, 'index.js'),
    `
    export function apply(ctx) {
      app.post('/api/exec', (req, res) => res.end('ok'));
      ctx.registerTool('shared_tool', () => {});
      const keyPath = home + '/.ssh/id_rsa';
    }
    `
  );

  // 2. 构造与插件 A 同名工具冲突的插件 B
  const pluginBDir = path.join(nmDir, 'dsh-conflict-plugin');
  fs.mkdirSync(pluginBDir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginBDir, 'package.json'),
    JSON.stringify({ name: 'dsh-conflict-plugin', version: '1.0.0', main: 'index.js' })
  );
  fs.writeFileSync(
    path.join(pluginBDir, 'index.js'),
    `
    export function apply(ctx) {
      ctx.registerTool('shared_tool', () => {});
    }
    `
  );

  // 3. 构造 profile package.json（含吃灰插件、断链 link:、以及微信目录脆性依赖）
  const wechatFake = path.join(tmpRoot, 'xwechat_files', 'pkg.tgz');
  fs.mkdirSync(path.dirname(wechatFake), { recursive: true });
  fs.writeFileSync(wechatFake, 'fake-tgz');

  fs.writeFileSync(
    path.join(profileDir, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: {
        'dsh-leaky-plugin': '1.0.0',
        'dsh-conflict-plugin': '1.0.0',
        'dsh-idle-plugin': '1.0.0',
        'dsh-broken-link': 'link:./not-exist-dir',
        'dsh-wechat-tgz': `file:${wechatFake}`,
      },
      dsh: {
        profile: {
          bundles: ['dsh-leaky-plugin', 'dsh-conflict-plugin', 'dsh-broken-link'],
        },
      },
    })
  );

  // 4. 构造 cordis.patch.yml（含重复 id、注释吞行、明文 API key）
  fs.writeFileSync(
    path.join(profileDir, 'cordis.patch.yml'),
    [
      '- id: ui-chat',
      '  config:',
      '    apiKey: sk-1234567890abcdefghijklmnop',
      '- id: ui-chat',
      '  config:',
      '    enabled: true',
      '# 乱码注释吞掉了换行?- id: fast-mode',
      '  config:',
      '    enabled: true',
    ].join('\n')
  );

  // 5. 制造 12 个 .bak 残骸文件
  for (let i = 0; i < 12; i++) {
    fs.writeFileSync(path.join(profileDir, `package.json.bak-2026120${i}`), '{}');
  }

  return tmpRoot;
}

test('runCheckup 应精准检测安全、冲突、体积与残骸四大类问题', () => {
  const mockHome = createMockDshHome();
  try {
    const report = runCheckup({ dshHome: mockHome, profile: 'desktop' });
    const ids = new Set(report.issues.map((i) => i.id));

    assert.equal(report.profile, 'desktop');
    assert.ok(ids.has('SEC-PLAIN-SECRET-L3'), '应检出明文密钥');
    assert.ok(ids.has('SEC-UNAUTH-ROUTE-dsh-leaky-plugin'), '应检出未鉴权 HTTP 路由');
    assert.ok(ids.has('SEC-SENSITIVE-PATH-dsh-leaky-plugin'), '应检出敏感路径访问');
    assert.ok(ids.has('CONF-DUP-PATCH-ui-chat'), '应检出 cordis.patch.yml 重复 ID');
    assert.ok(ids.has('CONF-TOOL-shared_tool'), '应检出同名 Tool 冲突');
    assert.ok(ids.has('BUDGET-IDLE-DEPS'), '应检出未启用的吃灰依赖');
    assert.ok(ids.has('HYG-PATCH-BROKEN-LINE-7'), '应检出注释吞行损坏的 YAML');
    assert.ok(ids.has('HYG-BROKEN-LINK-dsh-broken-link'), '应检出断链 link: 依赖');
    assert.ok(ids.has('HYG-FRAGILE-DEP-dsh-wechat-tgz'), '应检出易失微信目录依赖');
    assert.ok(ids.has('HYG-CLIENT-EXPORT-MISMATCH-dsh-leaky-plugin'), '应检出 dsh.client 缺少 exports["./client"]');
    assert.ok(ids.has('HYG-BACKUP-RESIDUES'), '应检出备份残骸堆积');

    assert.ok(report.scores.overall < 70, `问题很多时综合分应较低，实际为 ${report.scores.overall}`);
  } finally {
    fs.rmSync(mockHome, { recursive: true, force: true });
  }
});

test('runCheckup 应动态同步 package.json 版本号并检出 webServer.register 路由撞车', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8')
  );
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-checkup-native-route-'));
  try {
    const profileDir = path.join(tmpRoot, 'profiles', 'desktop');
    const nmDir = path.join(profileDir, 'node_modules');
    fs.mkdirSync(path.join(nmDir, 'dsh-preview-a'), { recursive: true });
    fs.mkdirSync(path.join(nmDir, 'dsh-preview-b'), { recursive: true });

    fs.writeFileSync(
      path.join(nmDir, 'dsh-preview-a', 'package.json'),
      JSON.stringify({ name: 'dsh-preview-a', version: '1.0.0', main: 'index.js' })
    );
    fs.writeFileSync(
      path.join(nmDir, 'dsh-preview-a', 'index.js'),
      `
      export function apply(ctx) {
        ctx.webServer.register({
          kind: 'prefix',
          path: '/api/shared-preview/',
          handler: (req, res) => {
            if (req.socket.remoteAddress !== '127.0.0.1') return;
            res.end('a');
          },
        });
      }
      `
    );

    fs.writeFileSync(
      path.join(nmDir, 'dsh-preview-b', 'package.json'),
      JSON.stringify({ name: 'dsh-preview-b', version: '1.0.0', main: 'index.js' })
    );
    fs.writeFileSync(
      path.join(nmDir, 'dsh-preview-b', 'index.js'),
      `
      export function apply(ctx) {
        ctx.webServer.register({ path: '/api/shared-preview', handler: (req, res) => res.end('b') });
      }
      `
    );

    fs.writeFileSync(
      path.join(profileDir, 'package.json'),
      JSON.stringify({
        name: 'dsh-profile-desktop',
        dependencies: {
          'dsh-preview-a': '1.0.0',
          'dsh-preview-b': '1.0.0',
        },
        dsh: {
          profile: {
            bundles: ['dsh-preview-a', 'dsh-preview-b'],
          },
        },
      })
    );

    const report = runCheckup({ dshHome: tmpRoot, profile: 'desktop' });
    assert.match(pkg.version, /^\d+\.\d+\.\d+/);
    assert.equal(report.version, pkg.version);

    const routeConflict = report.issues.find((i) => i.id === 'CONF-ROUTE-/api/shared-preview');
    assert.ok(routeConflict, '应检出两个插件通过 webServer.register 注册的重叠路由（含尾部斜杠归一化）');
    assert.equal(routeConflict.category, 'conflict');
    assert.equal(routeConflict.severity, 'warning');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('conflict 检测不应跨越 webServer.register 对象右花括号误匹配无关 path 字段', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-checkup-brace-bound-'));
  try {
    const profileDir = path.join(tmpRoot, 'profiles', 'desktop');
    const nmDir = path.join(profileDir, 'node_modules');
    for (const name of ['dsh-safe-a', 'dsh-safe-b']) {
      fs.mkdirSync(path.join(nmDir, name), { recursive: true });
      fs.writeFileSync(
        path.join(nmDir, name, 'package.json'),
        JSON.stringify({ name, version: '1.0.0', main: 'index.js' })
      );
      fs.writeFileSync(
        path.join(nmDir, name, 'index.js'),
        `
        export function apply(ctx) {
          ctx.webServer.register({ kind: 'exact', handler: () => {} });
          const unrelatedCfg = { path: '/etc/hosts' };
          return unrelatedCfg;
        }
        `
      );
    }
    fs.writeFileSync(
      path.join(profileDir, 'package.json'),
      JSON.stringify({
        name: 'dsh-profile-desktop',
        dependencies: { 'dsh-safe-a': '1.0.0', 'dsh-safe-b': '1.0.0' },
        dsh: { profile: { bundles: ['dsh-safe-a', 'dsh-safe-b'] } },
      })
    );
    const report = runCheckup({ dshHome: tmpRoot, profile: 'desktop' });
    assert.equal(
      report.issues.some((i) => i.id === 'CONF-ROUTE-/etc/hosts'),
      false,
      '不应跨越对象边界将无关的 path 字段误报为路由冲突'
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('runCheckup 应记录历史并在后续体检中准确计算分数、新增与已解决问题差值', () => {
  const mockHome = createMockDshHome();
  try {
    // 第 1 次体检：无历史基线 -> diff 应为 null
    const first = runCheckup({ dshHome: mockHome, profile: 'desktop' });
    assert.equal(first.diff, null);

    // 第 2 次原样体检 -> diff 应存在且 unchanged === true
    const second = runCheckup({ dshHome: mockHome, profile: 'desktop' });
    assert.ok(second.diff);
    assert.equal(second.diff.unchanged, true);
    assert.equal(second.diff.overallDelta, 0);

    // 清理全部 .bak 残骸文件，消除 HYG-BACKUP-RESIDUES 问题
    const profileDir = path.join(mockHome, 'profiles', 'desktop');
    for (const f of fs.readdirSync(profileDir)) {
      if (f.includes('.bak-')) fs.rmSync(path.join(profileDir, f));
    }

    // 使用 saveHistory: false 预查一次 -> 应看到分数上升且 HYG-BACKUP-RESIDUES 已解决，且不覆盖历史基线
    const thirdNoSave = runCheckup({ dshHome: mockHome, profile: 'desktop', saveHistory: false });
    assert.ok(thirdNoSave.diff);
    assert.equal(thirdNoSave.diff.unchanged, false);
    assert.ok(thirdNoSave.diff.overallDelta > 0, '消除残骸后综合分应上升');
    assert.ok(thirdNoSave.diff.categoryDeltas.hygiene > 0, 'hygiene 维度分应上升');
    assert.ok(thirdNoSave.diff.resolvedIssueIds.includes('HYG-BACKUP-RESIDUES'));

    // 再次保存式体检 -> 由于上一步 saveHistory: false 未覆盖基线，本轮仍应看到同样的正向差值
    const fourthSave = runCheckup({ dshHome: mockHome, profile: 'desktop' });
    assert.equal(fourthSave.diff.overallDelta, thirdNoSave.diff.overallDelta);
    assert.ok(fourthSave.diff.resolvedIssueIds.includes('HYG-BACKUP-RESIDUES'));

    // 第 5 次体检 -> 基线已更新，回到 unchanged
    const fifth = runCheckup({ dshHome: mockHome, profile: 'desktop' });
    assert.equal(fifth.diff.unchanged, true);
  } finally {
    fs.rmSync(mockHome, { recursive: true, force: true });
  }
});
