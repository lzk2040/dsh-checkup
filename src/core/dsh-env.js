import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 定位 DSH_HOME 目录（支持显式传参、环境变量或默认 ~/.dsh）
 */
export function resolveDshHome(customHome) {
  if (customHome) return path.resolve(customHome);
  if (process.env.DSH_HOME) return path.resolve(process.env.DSH_HOME);
  return path.join(os.homedir(), '.dsh');
}

/**
 * 安全读取 JSON 文件，失败返回 null 及错误信息
 */
export function readJsonSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return { data: JSON.parse(raw), error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

/**
 * 列出 ~/.dsh/profiles 下所有可用 profile
 */
export function listProfiles(dshHome) {
  const profilesDir = path.join(dshHome, 'profiles');
  if (!fs.existsSync(profilesDir)) return [];
  return fs
    .readdirSync(profilesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

/**
 * 自动选择最合适的主力 profile（优先 desktop，其次 web，再其次包含最多依赖的 profile）
 */
export function selectDefaultProfile(dshHome, requestedProfile) {
  const profiles = listProfiles(dshHome);
  if (requestedProfile) {
    return profiles.includes(requestedProfile) ? requestedProfile : requestedProfile;
  }
  if (profiles.length === 0) return null;

  const scored = profiles.map((name) => {
    const pkgPath = path.join(dshHome, 'profiles', name, 'package.json');
    const { data } = readJsonSafe(pkgPath);
    const depCount = data?.dependencies ? Object.keys(data.dependencies).length : 0;
    const bundleCount = Array.isArray(data?.dsh?.profile?.bundles)
      ? data.dsh.profile.bundles.length
      : 0;
    const priority = name === 'desktop' ? 1000 : name === 'web' ? 500 : 0;
    return { name, score: priority + depCount * 10 + bundleCount };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0].name;
}

/**
 * 判断是否为官方内置包
 */
export function isOfficialPackage(pkgName) {
  return pkgName.startsWith('@deepseek-ai/');
}

/**
 * 去掉 npm scope 获取短包名（用于检测不同 scope 同名冲突）
 */
export function getBarePackageName(pkgName) {
  const idx = pkgName.indexOf('/');
  return idx >= 0 ? pkgName.slice(idx + 1) : pkgName;
}

/**
 * 解析单个依赖声明的物理路径
 */
export function resolvePluginDir(profileDir, pkgName, versionSpec) {
  if (typeof versionSpec === 'string') {
    if (versionSpec.startsWith('link:')) {
      const target = versionSpec.slice('link:'.length);
      return path.isAbsolute(target) ? target : path.resolve(profileDir, target);
    }
    if (versionSpec.startsWith('file:')) {
      const target = versionSpec.slice('file:'.length);
      const resolved = path.isAbsolute(target) ? target : path.resolve(profileDir, target);
      // 如果 file: 指向 .tgz，则实际解压代码仍在 node_modules/<pkgName>
      if (resolved.endsWith('.tgz') || resolved.endsWith('.tar.gz')) {
        return path.join(profileDir, 'node_modules', ...pkgName.split('/'));
      }
      return resolved;
    }
  }
  return path.join(profileDir, 'node_modules', ...pkgName.split('/'));
}

/**
 * 轻量解析 cordis.patch.yml（零依赖，保留行号以便精准定位问题）
 */
export function parseCordisPatch(patchPath) {
  if (!fs.existsSync(patchPath)) {
    return { exists: false, raw: '', lines: [], entries: [], brokenCommentLines: [] };
  }
  const raw = fs.readFileSync(patchPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const entries = [];
  const brokenCommentLines = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    // 检测常见编码乱码导致的“注释吞掉下一行 - id:”现象
    if (/^\s*#.*-\s+id\s*:/.test(line)) {
      brokenCommentLines.push({ lineNo, text: line.trim() });
    }

    // 匹配顶层或 insert 下的 `- id: xxx`
    const idMatch = line.match(/^(\s*)-\s+id\s*:\s*['"]?([^'"#\s]+)['"]?/);
    if (idMatch) {
      const indent = idMatch[1].length;
      const id = idMatch[2];
      let pkgName = null;
      let disabled = null;
      // 向下扫描同级直接子属性（indent + 2），忽略嵌套 config 内部的同名字段
      for (let j = i + 1; j < lines.length; j++) {
        const sub = lines[j];
        if (!sub.trim() || /^\s*#/.test(sub)) continue;
        const subIndentMatch = sub.match(/^(\s*)/);
        const subIndent = subIndentMatch ? subIndentMatch[1].length : 0;
        if (subIndent <= indent) break;
        if (subIndent !== indent + 2) continue;
        if (pkgName === null) {
          const nameMatch = sub.match(/^\s+name\s*:\s*['"]?([^'"#\s]+)['"]?/);
          if (nameMatch) pkgName = nameMatch[1];
        }
        const disabledMatch = sub.match(/^\s+disabled\s*:\s*(true|false)\b/i);
        if (disabledMatch) {
          disabled = disabledMatch[1].toLowerCase() === 'true';
        }
      }
      entries.push({ id, name: pkgName, lineNo, indent, disabled });
    }
  }

  return { exists: true, raw, lines, entries, brokenCommentLines };
}

/**
 * 收集目标 profile 的完整上下文信息（纯只读）
 */
export function loadProfileContext(dshHome, profileName) {
  const profileDir = path.join(dshHome, 'profiles', profileName);
  const pkgPath = path.join(profileDir, 'package.json');
  const patchPath = path.join(profileDir, 'cordis.patch.yml');

  const { data: pkg, error: pkgError } = readJsonSafe(pkgPath);
  const dependencies = pkg?.dependencies || {};
  const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : [];
  const bundleSet = new Set(bundles);

  const plugins = [];
  for (const [name, versionSpec] of Object.entries(dependencies)) {
    const dir = resolvePluginDir(profileDir, name, versionSpec);
    const exists = fs.existsSync(dir);
    const pluginPkgPath = path.join(dir, 'package.json');
    const pluginPkg = exists && fs.existsSync(pluginPkgPath) ? readJsonSafe(pluginPkgPath).data : null;

    plugins.push({
      name,
      bareName: getBarePackageName(name),
      versionSpec: String(versionSpec),
      installedVersion: pluginPkg?.version || null,
      official: isOfficialPackage(name),
      enabled: bundleSet.has(name),
      dir,
      exists,
      pkg: pluginPkg,
    });
  }

  const patch = parseCordisPatch(patchPath);

  return {
    dshHome,
    profileName,
    profileDir,
    pkgPath,
    pkg,
    pkgError,
    bundles,
    bundleSet,
    plugins,
    patchPath,
    patch,
  };
}

/**
 * 收集插件目录下的源码文件（忽略 node_modules/.git/大体积压缩文件，限制上限防卡顿）
 */
export function collectSourceFiles(rootDir, { maxFiles = 40, maxBytesPerFile = 256 * 1024 } = {}) {
  const results = [];
  if (!rootDir || !fs.existsSync(rootDir)) return results;

  const allowedExt = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
  const ignoreDirs = new Set([
    'node_modules',
    '.git',
    'dist-backup',
    'coverage',
    '.turbo',
    '.cache',
    'test',
    'tests',
    '__tests__',
    '__mocks__',
    'fixtures',
  ]);
  const testFileRegex = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;

  function walk(dir, depth) {
    if (results.length >= maxFiles || depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) return;
      if (ent.name.startsWith('.') && ent.name !== '.dsh') continue;
      const fullPath = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!ignoreDirs.has(ent.name)) walk(fullPath, depth + 1);
      } else if (ent.isFile()) {
        if (testFileRegex.test(ent.name)) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (!allowedExt.has(ext)) continue;
        try {
          const st = fs.statSync(fullPath);
          if (st.size > 0 && st.size <= maxBytesPerFile) {
            results.push({ fullPath, relPath: path.relative(rootDir, fullPath), size: st.size });
          }
        } catch {
          // 忽略无法读取的文件
        }
      }
    }
  }

  walk(rootDir, 0);
  return results;
}

/**
 * 读取并缓存单个插件的源码内容，避免多条规则重复扫盘
 */
export function getPluginSourceContents(plugin) {
  if (plugin._sourceCache) return plugin._sourceCache;
  const files = collectSourceFiles(plugin.dir);
  const loaded = [];
  for (const file of files) {
    try {
      const content = fs.readFileSync(file.fullPath, 'utf8');
      loaded.push({ ...file, content });
    } catch {
      // 忽略无法读取的文件
    }
  }
  plugin._sourceCache = loaded;
  return loaded;
}
