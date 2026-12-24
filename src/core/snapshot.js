import fs from 'node:fs';
import path from 'node:path';

/**
 * 获取快照根目录（~/.dsh/checkup-snapshots/<profile>）
 */
export function getSnapshotsDir(dshHome, profileName) {
  return path.join(dshHome, 'checkup-snapshots', profileName);
}

function makeSnapshotId(action) {
  const now = new Date();
  const ts = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, '')
    .replace('T', '-');
  const safeAction = String(action || 'manual').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${ts}-${safeAction}-${rand}`;
}

/**
 * 在执行写操作前创建不可变快照：备份 package.json / cordis.patch.yml，并记录归档文件映射
 */
export function createSnapshot({ dshHome, profileName, action, summary = '' }) {
  const profileDir = path.join(dshHome, 'profiles', profileName);
  const snapshotsRoot = getSnapshotsDir(dshHome, profileName);
  const id = makeSnapshotId(action);
  const snapDir = path.join(snapshotsRoot, id);
  const filesDir = path.join(snapDir, 'files');
  const archivedDir = path.join(snapDir, 'archived');

  fs.mkdirSync(filesDir, { recursive: true });
  fs.mkdirSync(archivedDir, { recursive: true });

  const backedUpFiles = [];
  for (const rel of ['package.json', 'cordis.patch.yml']) {
    const src = path.join(profileDir, rel);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(filesDir, rel));
      backedUpFiles.push(rel);
    }
  }

  const meta = {
    id,
    profile: profileName,
    action,
    summary,
    createdAt: new Date().toISOString(),
    backedUpFiles,
    archivedFiles: [],
    rolledBackAt: null,
  };

  fs.writeFileSync(path.join(snapDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return { id, snapDir, filesDir, archivedDir, meta };
}

/**
 * 更新快照元数据（例如记录被归档移动的文件列表）
 */
export function updateSnapshotMeta(snapDir, patch) {
  const metaPath = path.join(snapDir, 'meta.json');
  const current = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const next = { ...current, ...patch };
  fs.writeFileSync(metaPath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/**
 * 列出指定 profile 的全部历史快照（按时间倒序）
 */
export function listSnapshots(dshHome, profileName) {
  const snapshotsRoot = getSnapshotsDir(dshHome, profileName);
  if (!fs.existsSync(snapshotsRoot)) return [];

  const entries = fs.readdirSync(snapshotsRoot, { withFileTypes: true });
  const list = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const metaPath = path.join(snapshotsRoot, ent.name, 'meta.json');
    if (!fs.existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      list.push(meta);
    } catch {
      // 忽略损坏的快照元数据
    }
  }

  list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return list;
}

/**
 * 一键回滚指定快照：恢复配置备份，并将归档的残骸文件原样移回 profile 目录
 */
export function rollbackSnapshot({ dshHome, profileName, snapshotId }) {
  if (!snapshotId || /[\\/]|\.\./.test(snapshotId)) {
    throw new Error('非法的快照 ID');
  }

  const profileDir = path.join(dshHome, 'profiles', profileName);
  const snapDir = path.join(getSnapshotsDir(dshHome, profileName), snapshotId);
  const metaPath = path.join(snapDir, 'meta.json');

  if (!fs.existsSync(metaPath)) {
    throw new Error(`未找到快照：${snapshotId}`);
  }

  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const filesDir = path.join(snapDir, 'files');
  const archivedDir = path.join(snapDir, 'archived');

  const restoredFiles = [];
  for (const rel of meta.backedUpFiles || []) {
    const src = path.join(filesDir, rel);
    const dst = path.join(profileDir, rel);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
      restoredFiles.push(rel);
    }
  }

  const restoredArchived = [];
  for (const fileName of meta.archivedFiles || []) {
    const src = path.join(archivedDir, fileName);
    const dst = path.join(profileDir, fileName);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.renameSync(src, dst);
      restoredArchived.push(fileName);
    }
  }

  const updatedMeta = updateSnapshotMeta(snapDir, {
    rolledBackAt: new Date().toISOString(),
  });

  return {
    snapshotId,
    profile: profileName,
    restoredFiles,
    restoredArchived,
    meta: updatedMeta,
  };
}
