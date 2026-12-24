import fs from 'node:fs';
import path from 'node:path';

const FRAGILE_PATH_PATTERNS = [
  { label: '微信附件缓存目录', regex: /xwechat_files|WeChat Files/i },
  { label: '系统临时目录 (Temp)', regex: /[\\/]Temp[\\/]/i },
  { label: '下载目录 (Downloads)', regex: /[\\/]Downloads[\\/]/i },
];

/**
 * 维度四：兼容性与环境残骸体检（权重 20%）
 */
export function runHygieneAudit(ctx) {
  const issues = [];
  const summary = {
    brokenLinks: 0,
    fragileDeps: 0,
    manifestErrors: 0,
    backupResidues: 0,
    brokenPatchLines: 0,
  };

  // 1. 检查 package.json 解析状态
  if (ctx.pkgError) {
    issues.push({
      id: 'HYG-PKG-JSON-INVALID',
      category: 'hygiene',
      severity: 'critical',
      plugin: 'profile/package.json',
      title: 'profile package.json 无法解析',
      detail: `读取 ${ctx.pkgPath} 失败：${ctx.pkgError.message}`,
      evidence: ctx.pkgPath,
      suggestion: '检查 package.json 语法或从最近一份正常备份恢复。',
    });
  }

  // 2. 检查 cordis.patch.yml 编码乱码导致的注释吞行问题（Windows 高频真坑！）
  if (ctx.patch.exists && ctx.patch.brokenCommentLines.length > 0) {
    summary.brokenPatchLines = ctx.patch.brokenCommentLines.length;
    for (const item of ctx.patch.brokenCommentLines) {
      issues.push({
        id: `HYG-PATCH-BROKEN-LINE-${item.lineNo}`,
        category: 'hygiene',
        severity: 'critical',
        plugin: 'cordis.patch.yml',
        title: `cordis.patch.yml 第 ${item.lineNo} 行疑似因编码乱码吞掉了换行符`,
        detail: `检测到注释行末尾直接粘连了 "- id:" 配置项，导致该插件配置被注释掉或引发 YAML 解析错误。片段：${item.text.slice(0, 80)}`,
        evidence: `${ctx.patchPath}:${item.lineNo}`,
        suggestion: '用 UTF-8 编码打开 cordis.patch.yml，在 "- id:" 前补回换行符并修复乱码注释。',
        fixAction: {
          action: 'fix-broken-patch-line',
          label: '一键补回换行符',
        },
      });
    }
  }

  // 3. 检查每个插件的依赖路径、脆性路径、Manifest & 导出一致性
  for (const plugin of ctx.plugins) {
    // 3.1 检查 link: / file: 指向的原始路径是否存在或位于脆性目录
    if (plugin.versionSpec.startsWith('link:') || plugin.versionSpec.startsWith('file:')) {
      const rawTarget = plugin.versionSpec.replace(/^(?:link|file):/, '');
      const absTarget = path.isAbsolute(rawTarget)
        ? rawTarget
        : path.resolve(ctx.profileDir, rawTarget);

      if (!fs.existsSync(absTarget)) {
        summary.brokenLinks++;
        issues.push({
          id: `HYG-BROKEN-LINK-${plugin.name}`,
          category: 'hygiene',
          severity: plugin.enabled ? 'critical' : 'warning',
          plugin: plugin.name,
          title: `本地插件依赖断链（目标不存在）`,
          detail: `依赖声明 "${plugin.versionSpec}" 指向的路径不存在：${absTarget}。`,
          evidence: absTarget,
          suggestion: '重新安装该插件，或将其从 package.json 与 bundles 中移除。',
          fixAction: plugin.enabled
            ? { action: 'disable-plugin', target: plugin.name, label: `安全禁用 ${plugin.name}` }
            : undefined,
        });
      } else {
        for (const fp of FRAGILE_PATH_PATTERNS) {
          if (fp.regex.test(absTarget)) {
            summary.fragileDeps++;
            issues.push({
              id: `HYG-FRAGILE-DEP-${plugin.name}`,
              category: 'hygiene',
              severity: 'warning',
              plugin: plugin.name,
              title: `插件依赖指向易失目录（${fp.label}）`,
              detail: `依赖 "${plugin.versionSpec}" 位于 ${fp.label}，一旦清理缓存该插件重装或更新时将立即损坏。`,
              evidence: absTarget,
              suggestion: '将离线包拷贝到 ~/.dsh/plugins/ 等固定目录后再引用，或改用 npm 正式版本。',
            });
            break;
          }
        }
      }
    }

    // 3.2 检查已启用插件在 node_modules 中是否真实存在
    if (plugin.enabled && !plugin.exists) {
      summary.brokenLinks++;
      issues.push({
        id: `HYG-MISSING-INSTALL-${plugin.name}`,
        category: 'hygiene',
        severity: 'critical',
        plugin: plugin.name,
        title: `已启用的插件未找到安装目录`,
        detail: `插件位于 bundles 启用列表，但本地目录不存在：${plugin.dir}。`,
        evidence: plugin.dir,
        suggestion: '重新执行安装，或从 dsh.profile.bundles 中暂时移除该条目。',
      });
      continue;
    }

    // 3.3 校验插件自身 package.json 的入口与 dsh.client 导出一致性
    if (!plugin.official && plugin.exists && plugin.pkg) {
      const p = plugin.pkg;
      const exportsField = p.exports;
      const mainTarget =
        (typeof exportsField === 'string' && exportsField) ||
        (exportsField && typeof exportsField === 'object' && (exportsField['.']?.default || exportsField['.']?.import || exportsField['.'])) ||
        p.main;

      if (typeof mainTarget === 'string') {
        const resolvedMain = path.resolve(plugin.dir, mainTarget);
        if (!fs.existsSync(resolvedMain)) {
          summary.manifestErrors++;
          issues.push({
            id: `HYG-MISSING-MAIN-${plugin.name}`,
            category: 'hygiene',
            severity: plugin.enabled ? 'critical' : 'warning',
            plugin: plugin.name,
            title: `插件主入口文件缺失（${mainTarget}）`,
            detail: `package.json 声明的主入口 "${mainTarget}" 在磁盘上不存在，启动时会导致加载失败。`,
            evidence: resolvedMain,
            suggestion: '尝试重装该插件，或检查本地插件是否忘记执行 build 构建。',
          });
        }
      }

      const hasDshClient = Boolean(p.dsh && p.dsh.client);
      const clientExport =
        exportsField && typeof exportsField === 'object'
          ? exportsField['./client']?.default || exportsField['./client']?.import || exportsField['./client']
          : null;

      if (hasDshClient && !clientExport) {
        summary.manifestErrors++;
        issues.push({
          id: `HYG-CLIENT-EXPORT-MISMATCH-${plugin.name}`,
          category: 'hygiene',
          severity: 'warning',
          plugin: plugin.name,
          title: `声明了 dsh.client 但缺少 exports["./client"]`,
          detail: `该插件在 package.json 中声明了前端 UI 配置，但未导出 "./client"，可能导致前端面板静默不显示。`,
          evidence: path.join(plugin.dir, 'package.json'),
          suggestion: '升级到插件最新版本，或联系作者补齐 exports["./client"] 映射。',
        });
      } else if (typeof clientExport === 'string') {
        const resolvedClient = path.resolve(plugin.dir, clientExport);
        if (!fs.existsSync(resolvedClient)) {
          summary.manifestErrors++;
          issues.push({
            id: `HYG-MISSING-CLIENT-BUNDLE-${plugin.name}`,
            category: 'hygiene',
            severity: plugin.enabled ? 'critical' : 'warning',
            plugin: plugin.name,
            title: `前端面板构建产物缺失（${clientExport}）`,
            detail: `exports["./client"] 指向的 "${clientExport}" 不存在，Web UI 加载该插件时会报错。`,
            evidence: resolvedClient,
            suggestion: '重装该插件，或在本机插件目录重新构建前端产物。',
          });
        }
      }
    }
  }

  // 4. 扫描 profile 目录下的 .bak* / .parked / _tmp_* 残骸堆积
  if (fs.existsSync(ctx.profileDir)) {
    const entries = fs.readdirSync(ctx.profileDir);
    const residues = entries.filter(
      (name) => /\.bak($|[-_.])/i.test(name) || /\.parked$/i.test(name) || /^_tmp_/i.test(name)
    );
    summary.backupResidues = residues.length;
    if (residues.length >= 10) {
      issues.push({
        id: 'HYG-BACKUP-RESIDUES',
        category: 'hygiene',
        severity: residues.length >= 30 ? 'warning' : 'info',
        plugin: `profiles/${ctx.profileName}`,
        title: `profile 目录堆积了 ${residues.length} 个历史备份/临时残骸文件`,
        detail: `发现大量 .bak-* / .parked / _tmp_* 文件（示例：${residues.slice(0, 4).join('、')} 等），影响目录整洁且可能干扰排障。`,
        evidence: `${ctx.profileDir} (${residues.length} files)`,
        suggestion: '确认当前配置稳定后，可将旧备份归档到单独目录或清理 14 天前的历史备份。',
        fixAction: {
          action: 'archive-backups',
          label: `一键安全归档 ${residues.length} 个残骸`,
        },
      });
    }
  }

  return { issues, summary };
}
