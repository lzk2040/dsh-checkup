import fs from 'node:fs';
import path from 'node:path';
import { loadProfileContext, resolveDshHome, selectDefaultProfile } from './dsh-env.js';
import { createSnapshot, updateSnapshotMeta } from './snapshot.js';

const RESIDUE_REGEX = /\.bak($|[-_.])|\.parked$|^_tmp_/i;

export const SUPPORTED_FIX_ACTIONS = new Set([
  'archive-backups',
  'remove-idle-deps',
  'disable-plugin',
  'fix-broken-patch-line',
]);

/**
 * 执行白名单可逆修复（支持 dryRun 预演；真实写入前强制生成可回滚快照）
 */
export function applyFix({ dshHome: customHome, profile, action, target, dryRun = false }) {
  if (!SUPPORTED_FIX_ACTIONS.has(action)) {
    throw new Error(`不支持的修复动作：${action}`);
  }

  const dshHome = resolveDshHome(customHome);
  const profileName = selectDefaultProfile(dshHome, profile);
  if (!profileName) {
    throw new Error(`未找到可用的 DSH profile`);
  }

  const ctx = loadProfileContext(dshHome, profileName);

  // 1. 归档清理 profile 目录下的 .bak* / .parked / _tmp_* 残骸（移动而非删除）
  if (action === 'archive-backups') {
    const entries = fs.existsSync(ctx.profileDir) ? fs.readdirSync(ctx.profileDir) : [];
    const residues = entries.filter((name) => RESIDUE_REGEX.test(name));

    if (residues.length === 0) {
      return {
        action,
        profile: profileName,
        dryRun,
        changed: false,
        summary: '未发现需要归档的备份残骸文件。',
        affected: [],
        snapshotId: null,
      };
    }

    if (dryRun) {
      return {
        action,
        profile: profileName,
        dryRun: true,
        changed: true,
        summary: `[预演] 将归档移动 ${residues.length} 个残骸文件到安全快照目录（可随时一键还原）。`,
        affected: residues,
        snapshotId: null,
      };
    }

    const snap = createSnapshot({
      dshHome,
      profileName,
      action,
      summary: `归档 ${residues.length} 个历史备份/临时残骸文件`,
    });

    const moved = [];
    for (const fileName of residues) {
      const src = path.join(ctx.profileDir, fileName);
      const dst = path.join(snap.archivedDir, fileName);
      try {
        fs.renameSync(src, dst);
        moved.push(fileName);
      } catch {
        // 忽略被占用无法移动的个别文件
      }
    }

    updateSnapshotMeta(snap.snapDir, { archivedFiles: moved });
    return {
      action,
      profile: profileName,
      dryRun: false,
      changed: moved.length > 0,
      summary: `已安全归档 ${moved.length} 个残骸文件至快照 ${snap.id}（随时可一键回滚）。`,
      affected: moved,
      snapshotId: snap.id,
    };
  }

  // 2. 清理 package.json 中已安装但未启用（不在 bundles）的“吃灰”依赖声明
  if (action === 'remove-idle-deps') {
    if (!ctx.pkg || !ctx.pkg.dependencies) {
      throw new Error('无法读取 profile package.json');
    }
    const idleNames = ctx.plugins.filter((p) => !p.official && !p.enabled).map((p) => p.name);
    if (idleNames.length === 0) {
      return {
        action,
        profile: profileName,
        dryRun,
        changed: false,
        summary: '当前没有未启用的吃灰依赖。',
        affected: [],
        snapshotId: null,
      };
    }

    if (dryRun) {
      return {
        action,
        profile: profileName,
        dryRun: true,
        changed: true,
        summary: `[预演] 将从 package.json dependencies 移除 ${idleNames.length} 个未启用依赖：${idleNames.join('、')}`,
        affected: idleNames,
        snapshotId: null,
      };
    }

    const snap = createSnapshot({
      dshHome,
      profileName,
      action,
      summary: `移除 ${idleNames.length} 个未启用依赖声明`,
    });

    const nextPkg = structuredClone(ctx.pkg);
    for (const dep of idleNames) {
      delete nextPkg.dependencies[dep];
    }
    fs.writeFileSync(ctx.pkgPath, JSON.stringify(nextPkg, null, 2) + '\n', 'utf8');

    return {
      action,
      profile: profileName,
      dryRun: false,
      changed: true,
      summary: `已从 package.json 移除 ${idleNames.length} 个吃灰依赖（快照 ${snap.id} 可回滚）。`,
      affected: idleNames,
      snapshotId: snap.id,
    };
  }

  // 3. 安全禁用指定插件（仅从 dsh.profile.bundles 移除，不删文件）
  if (action === 'disable-plugin') {
    if (!target || typeof target !== 'string') {
      throw new Error('disable-plugin 需要指定目标插件名 target');
    }
    if (!ctx.pkg || !Array.isArray(ctx.pkg?.dsh?.profile?.bundles)) {
      throw new Error('无法读取 dsh.profile.bundles');
    }
    const existsInBundles = ctx.pkg.dsh.profile.bundles.includes(target);
    if (!existsInBundles) {
      return {
        action,
        profile: profileName,
        dryRun,
        changed: false,
        summary: `插件 ${target} 当前未在 bundles 启用列表中。`,
        affected: [],
        snapshotId: null,
      };
    }

    if (dryRun) {
      return {
        action,
        profile: profileName,
        dryRun: true,
        changed: true,
        summary: `[预演] 将从 dsh.profile.bundles 安全禁用插件：${target}（不删除本地代码）。`,
        affected: [target],
        snapshotId: null,
      };
    }

    const snap = createSnapshot({
      dshHome,
      profileName,
      action,
      summary: `安全禁用插件 ${target}`,
    });

    const nextPkg = structuredClone(ctx.pkg);
    nextPkg.dsh.profile.bundles = nextPkg.dsh.profile.bundles.filter((b) => b !== target);
    fs.writeFileSync(ctx.pkgPath, JSON.stringify(nextPkg, null, 2) + '\n', 'utf8');

    return {
      action,
      profile: profileName,
      dryRun: false,
      changed: true,
      summary: `已从启用列表禁用 ${target}（重启 DSH 生效，快照 ${snap.id} 可随时回滚）。`,
      affected: [target],
      snapshotId: snap.id,
    };
  }

  // 4. 修复 cordis.patch.yml 注释末尾吞掉 "- id:" 换行符的问题
  if (action === 'fix-broken-patch-line') {
    if (!ctx.patch.exists || ctx.patch.brokenCommentLines.length === 0) {
      return {
        action,
        profile: profileName,
        dryRun,
        changed: false,
        summary: 'cordis.patch.yml 未发现注释吞行问题。',
        affected: [],
        snapshotId: null,
      };
    }

    const lineNos = ctx.patch.brokenCommentLines.map((x) => x.lineNo);
    if (dryRun) {
      return {
        action,
        profile: profileName,
        dryRun: true,
        changed: true,
        summary: `[预演] 将在 cordis.patch.yml 第 ${lineNos.join('、')} 行的 "- id:" 前补回换行符。`,
        affected: lineNos.map((n) => `cordis.patch.yml:${n}`),
        snapshotId: null,
      };
    }

    const snap = createSnapshot({
      dshHome,
      profileName,
      action,
      summary: `修复 cordis.patch.yml 第 ${lineNos.join(',')} 行注释吞行`,
    });

    const fixedLines = ctx.patch.lines.map((line) => {
      if (/^\s*#.*-\s+id\s*:/.test(line)) {
        return line.replace(/(-\s+id\s*:)/, '\n$1');
      }
      return line;
    });
    fs.writeFileSync(ctx.patchPath, fixedLines.join('\n'), 'utf8');

    return {
      action,
      profile: profileName,
      dryRun: false,
      changed: true,
      summary: `已修复 cordis.patch.yml 第 ${lineNos.join('、')} 行换行（快照 ${snap.id} 可回滚）。`,
      affected: lineNos.map((n) => `cordis.patch.yml:${n}`),
      snapshotId: snap.id,
    };
  }

  throw new Error(`未处理的修复动作：${action}`);
}
