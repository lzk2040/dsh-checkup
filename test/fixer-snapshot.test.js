import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyFix, listSnapshots, rollbackSnapshot, runCheckup } from '../src/core/index.js';

function createFixableFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-checkup-fix-'));
  const profileDir = path.join(root, 'profiles', 'desktop');
  const nmDir = path.join(profileDir, 'node_modules');
  fs.mkdirSync(nmDir, { recursive: true });

  fs.writeFileSync(
    path.join(profileDir, 'package.json'),
    JSON.stringify(
      {
        name: 'dsh-profile-desktop',
        dependencies: {
          'dsh-active': '1.0.0',
          'dsh-idle-a': '1.0.0',
          'dsh-idle-b': '1.0.0',
        },
        dsh: {
          profile: {
            bundles: ['dsh-active'],
          },
        },
      },
      null,
      2
    )
  );

  fs.writeFileSync(
    path.join(profileDir, 'cordis.patch.yml'),
    '# 乱码注释吞掉换行?- id: fast-mode\n  config:\n    enabled: true\n',
    'utf8'
  );

  for (let i = 0; i < 12; i++) {
    fs.writeFileSync(path.join(profileDir, `package.json.bak-${i}`), '{}');
  }

  return { root, profileDir };
}

test('archive-backups 应支持预演、写前快照归档及完整一键回滚', () => {
  const { root, profileDir } = createFixableFixture();
  try {
    // 1. dryRun 不修改磁盘
    const dry = applyFix({ dshHome: root, profile: 'desktop', action: 'archive-backups', dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.affected.length, 12);
    assert.equal(listSnapshots(root, 'desktop').length, 0);

    // 2. 真实执行归档
    const applied = applyFix({ dshHome: root, profile: 'desktop', action: 'archive-backups' });
    assert.equal(applied.changed, true);
    assert.ok(applied.snapshotId);
    assert.equal(
      fs.readdirSync(profileDir).filter((f) => f.includes('.bak-')).length,
      0,
      '归档后原目录应不再有 .bak- 文件'
    );

    // 3. 一键回滚后 12 个文件全部原样还原
    const rolled = rollbackSnapshot({ dshHome: root, profileName: 'desktop', snapshotId: applied.snapshotId });
    assert.equal(rolled.restoredArchived.length, 12);
    assert.equal(fs.readdirSync(profileDir).filter((f) => f.includes('.bak-')).length, 12);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('remove-idle-deps、disable-plugin 与 fix-broken-patch-line 均应可逆回滚', () => {
  const { root, profileDir } = createFixableFixture();
  try {
    // 1. 移除吃灰依赖并回滚
    const r1 = applyFix({ dshHome: root, profile: 'desktop', action: 'remove-idle-deps' });
    assert.deepEqual(r1.affected, ['dsh-idle-a', 'dsh-idle-b']);
    let pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies['dsh-idle-a'], undefined);

    rollbackSnapshot({ dshHome: root, profileName: 'desktop', snapshotId: r1.snapshotId });
    pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies['dsh-idle-a'], '1.0.0');

    // 2. 安全禁用插件并回滚
    const r2 = applyFix({ dshHome: root, profile: 'desktop', action: 'disable-plugin', target: 'dsh-active' });
    assert.equal(r2.changed, true);
    pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
    assert.equal(pkg.dsh.profile.bundles.includes('dsh-active'), false);

    rollbackSnapshot({ dshHome: root, profileName: 'desktop', snapshotId: r2.snapshotId });
    pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
    assert.equal(pkg.dsh.profile.bundles.includes('dsh-active'), true);

    // 3. 修复 cordis.patch.yml 注释吞行并验证体检不再报错
    const r3 = applyFix({ dshHome: root, profile: 'desktop', action: 'fix-broken-patch-line' });
    assert.equal(r3.changed, true);
    const reportAfter = runCheckup({ dshHome: root, profile: 'desktop' });
    assert.equal(
      reportAfter.issues.some((i) => i.id.startsWith('HYG-PATCH-BROKEN-LINE-')),
      false,
      '修复后不应再检出注释吞行问题'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
