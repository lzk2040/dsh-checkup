import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bisectMark,
  bisectReset,
  bisectStart,
  bisectStatus,
  getBisectHistoryPath,
  getBisectStatePath,
  listSnapshots,
  readBisectHistory,
  runCheckup,
} from '../src/core/index.js';

function createBisectFixture(bundles) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-checkup-bisect-'));
  const profileDir = path.join(root, 'profiles', 'desktop');
  fs.mkdirSync(profileDir, { recursive: true });

  const dependencies = {};
  for (const name of bundles) dependencies[name] = '1.0.0';

  fs.writeFileSync(
    path.join(profileDir, 'package.json'),
    JSON.stringify(
      {
        name: 'dsh-profile-desktop',
        dependencies,
        dsh: {
          profile: {
            bundles,
          },
        },
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  return { root, profileDir };
}

function readBundles(profileDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
  return pkg.dsh.profile.bundles;
}

function driveBisectToEnd(root, isBrokenFn) {
  let state = bisectStart({ dshHome: root, profile: 'desktop' });
  let guard = 0;
  while (state.status === 'in_progress' && guard < 20) {
    guard++;
    const active = readBundles(path.join(root, 'profiles', 'desktop'));
    // 官方包与 dsh-checkup 本身必须在每一步都保持启用
    assert.ok(active.includes('@deepseek-ai/dsh-core'), '官方核心包应始终保持启用');
    assert.ok(active.includes('@qingfeng155/dsh-checkup'), 'dsh-checkup 自身应始终保持启用');
    const verdict = isBrokenFn(active) ? 'bad' : 'good';
    state = bisectMark({ dshHome: root, profile: 'desktop', verdict });
  }
  return state;
}

test('bisect 应在 4 步内精准定位 8 个第三方插件中的任意单个元凶，并支持 reset --disable-culprit', () => {
  const baseBundles = [
    '@deepseek-ai/dsh-core',
    '@qingfeng155/dsh-checkup',
    'dsh-p1',
    'dsh-p2',
    'dsh-p3',
    'dsh-p4',
    'dsh-p5',
    'dsh-p6',
    'dsh-p7',
    'dsh-p8',
  ];

  for (const targetCulprit of ['dsh-p1', 'dsh-p3', 'dsh-p8']) {
    const { root, profileDir } = createBisectFixture(baseBundles);
    try {
      const endState = driveBisectToEnd(root, (active) => active.includes(targetCulprit));
      assert.equal(endState.status, 'found', `应定位到 ${targetCulprit}`);
      assert.equal(endState.culprit, targetCulprit);
      assert.ok(endState.step <= 4, `8 个插件应在 4 步内收敛，实际 ${endState.step} 步`);

      // 验证 status 可读
      const statusSnap = bisectStatus({ dshHome: root, profile: 'desktop' });
      assert.equal(statusSnap.active, true);
      assert.equal(statusSnap.state.culprit, targetCulprit);

      // reset --disable-culprit 应恢复其余全部插件并仅禁用元凶
      const resetRes = bisectReset({ dshHome: root, profile: 'desktop', disableCulprit: true });
      assert.equal(resetRes.disabledCulprit, targetCulprit);
      assert.equal(fs.existsSync(getBisectStatePath(root, 'desktop')), false, 'reset 后应清理状态文件');

      const finalBundles = readBundles(profileDir);
      assert.equal(finalBundles.includes(targetCulprit), false, '元凶插件应保持禁用');
      assert.deepEqual(
        finalBundles,
        baseBundles.filter((b) => b !== targetCulprit),
        '其余插件应按原始顺序完整恢复'
      );
      assert.ok(listSnapshots(root, 'desktop').length >= 2, '应保留基线快照与禁用元凶快照');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('bisect 应正确定位双插件交互冲突（保留 cleared 启用）并识别核心故障为 inconclusive', () => {
  const baseBundles = [
    '@deepseek-ai/dsh-core',
    '@qingfeng155/dsh-checkup',
    'dsh-p1',
    'dsh-p2',
    'dsh-p3',
    'dsh-p4',
    'dsh-p5',
    'dsh-p6',
  ];

  // 1. 双插件冲突：只有 dsh-p2 与 dsh-p6 同时启用时才报错
  const pairFixture = createBisectFixture(baseBundles);
  try {
    const endPair = driveBisectToEnd(
      pairFixture.root,
      (active) => active.includes('dsh-p2') && active.includes('dsh-p6')
    );
    assert.equal(endPair.status, 'found');
    assert.ok(
      endPair.culprit === 'dsh-p2' || endPair.culprit === 'dsh-p6',
      `应定位到冲突双方之一，实际为 ${endPair.culprit}`
    );
  } finally {
    fs.rmSync(pairFixture.root, { recursive: true, force: true });
  }

  // 2. 核心故障：即便禁用全部候选第三方插件仍然报错
  const coreFixture = createBisectFixture(baseBundles);
  try {
    const endCore = driveBisectToEnd(coreFixture.root, () => true);
    assert.equal(endCore.status, 'inconclusive');
    assert.equal(endCore.culprit, null);

    bisectReset({ dshHome: coreFixture.root, profile: 'desktop' });
    assert.deepEqual(readBundles(coreFixture.profileDir), baseBundles);
  } finally {
    fs.rmSync(coreFixture.root, { recursive: true, force: true });
  }
});

test('bisect 应妥善处理 0/1 个候选插件、重复项、--exclude 与防误覆盖守卫', () => {
  // 0 候选插件应抛出清晰错误
  const zeroFixture = createBisectFixture(['@deepseek-ai/dsh-core', '@qingfeng155/dsh-checkup']);
  try {
    assert.throws(
      () => bisectStart({ dshHome: zeroFixture.root, profile: 'desktop' }),
      /没有可二分排查的第三方/
    );
  } finally {
    fs.rmSync(zeroFixture.root, { recursive: true, force: true });
  }

  // 1 个候选插件 + 重复声明 + --exclude 排除
  const oneFixture = createBisectFixture([
    '@deepseek-ai/dsh-core',
    'dsh-keep',
    'dsh-only',
    'dsh-only',
  ]);
  try {
    const started = bisectStart({
      dshHome: oneFixture.root,
      profile: 'desktop',
      exclude: ['dsh-keep', 'dsh-keep'],
    });
    assert.equal(started.status, 'in_progress');
    assert.deepEqual(started.disabledHalf, ['dsh-only']);
    assert.ok(readBundles(oneFixture.profileDir).includes('dsh-keep'), '--exclude 插件应始终保留');

    // in_progress 状态下禁止重复 start
    assert.throws(
      () => bisectStart({ dshHome: oneFixture.root, profile: 'desktop' }),
      /bisect reset/
    );

    // 标记 good -> found
    const found = bisectMark({ dshHome: oneFixture.root, profile: 'desktop', verdict: 'good' });
    assert.equal(found.status, 'found');
    assert.equal(found.culprit, 'dsh-only');

    // found 未 reset 状态下同样禁止再次 start（防污染基线快照）
    assert.throws(
      () => bisectStart({ dshHome: oneFixture.root, profile: 'desktop' }),
      /bisect reset/
    );

    // found 状态下禁止继续 good/bad
    assert.throws(
      () => bisectMark({ dshHome: oneFixture.root, profile: 'desktop', verdict: 'bad' }),
      /已结束|bisect reset/
    );

    // reset 后恢复原始 package.json
    bisectReset({ dshHome: oneFixture.root, profile: 'desktop' });
    assert.deepEqual(readBundles(oneFixture.profileDir), [
      '@deepseek-ai/dsh-core',
      'dsh-keep',
      'dsh-only',
      'dsh-only',
    ]);
  } finally {
    fs.rmSync(oneFixture.root, { recursive: true, force: true });
  }
});

test('bisectReset 应自动归档锁定出的元凶记录，且可在 bisectStatus 与 runCheckup 中随时回看', () => {
  const baseBundles = ['@deepseek-ai/dsh-core', '@qingfeng155/dsh-checkup', 'dsh-good', 'dsh-culprit'];
  const { root } = createBisectFixture(baseBundles);
  try {
    const endState = driveBisectToEnd(root, (active) => active.includes('dsh-culprit'));
    assert.equal(endState.status, 'found');
    assert.equal(endState.culprit, 'dsh-culprit');

    // 不带 --disable-culprit 执行 reset：状态文件应被清理，但历史归档中保留元凶包名
    const resetRes = bisectReset({ dshHome: root, profile: 'desktop', disableCulprit: false });
    assert.equal(resetRes.culprit, 'dsh-culprit');
    assert.equal(resetRes.disabledCulprit, null);
    assert.equal(fs.existsSync(getBisectStatePath(root, 'desktop')), false);
    assert.equal(fs.existsSync(getBisectHistoryPath(root, 'desktop')), true);

    const history = readBisectHistory(root, 'desktop');
    assert.equal(history.length, 1);
    assert.equal(history[0].culprit, 'dsh-culprit');
    assert.equal(history[0].status, 'found');

    const statusAfterReset = bisectStatus({ dshHome: root, profile: 'desktop' });
    assert.equal(statusAfterReset.active, false);
    assert.equal(statusAfterReset.history.length, 1);
    assert.equal(statusAfterReset.history[0].culprit, 'dsh-culprit');

    // runCheckup 报告也应只读附带最近锁定的元凶记录供设置页展示
    const report = runCheckup({ dshHome: root, profile: 'desktop' });
    assert.ok(report.lastBisect);
    assert.equal(report.lastBisect.culprit, 'dsh-culprit');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
