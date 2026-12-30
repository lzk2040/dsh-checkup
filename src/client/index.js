/* global window, fetch, Blob, URL, document */
window.__ModuleLoader__.load({
  id: '@qingfeng155/dsh-checkup',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo } = React;

    const API_BASE = '/api/dsh-checkup';
    const REPO_URL = 'https://github.com/lzk2040/dsh-checkup';
    const ISSUES_URL = `${REPO_URL}/issues`;
    const WRITE_HEADERS = {
      'Content-Type': 'application/json',
      'X-DSH-Checkup-Intent': 'write',
    };

    const CAT_META = [
      { key: 'security', label: '安全与权限', weight: '35%', desc: '裸奔路由、敏感路径、明文密钥' },
      { key: 'conflict', label: '冲突与劫持', weight: '25%', desc: '同名工具、原生路由撞车、重复 Patch' },
      { key: 'budget', label: '体积与 Token 税', weight: '20%', desc: '磁盘膨胀、吃灰依赖、重型工具' },
      { key: 'hygiene', label: '兼容与环境残骸', weight: '20%', desc: '断链、易失路径、备份堆积' },
    ];

    const SCAN_STAGES = [
      { key: 'security', label: '安全与权限', detail: '扫描未鉴权路由、敏感路径与明文密钥' },
      { key: 'conflict', label: '冲突与劫持', detail: '排查同名 Agent 工具、路由撞车与重复 Patch' },
      { key: 'budget', label: '体积与 Token 税', detail: '统计第三方依赖磁盘体积与预估常驻上下文' },
      { key: 'hygiene', label: '兼容与环境残骸', detail: '检测断链依赖、客户端导出清单与备份堆积' },
    ];

    const LOADING_KEYFRAMES = [
      '@keyframes dshCheckupScanBar {',
      '  0% { transform: translateX(-100%); }',
      '  100% { transform: translateX(260%); }',
      '}',
      '@keyframes dshCheckupPulse {',
      '  0%, 100% { opacity: 0.45; }',
      '  50% { opacity: 0.9; }',
      '}',
    ].join('\n');

    const SEV_META = {
      critical: { label: '严重', bg: 'rgba(239,68,68,0.14)', fg: '#ef4444', border: 'rgba(239,68,68,0.35)' },
      warning: { label: '警告', bg: 'rgba(245,158,11,0.14)', fg: '#d97706', border: 'rgba(245,158,11,0.35)' },
      info: { label: '提示', bg: 'rgba(59,130,246,0.14)', fg: '#2563eb', border: 'rgba(59,130,246,0.35)' },
    };

    function scoreColor(score) {
      if (score >= 90) return '#16a34a';
      if (score >= 75) return '#0ea5e9';
      if (score >= 60) return '#d97706';
      return '#ef4444';
    }

    function formatBytes(bytes) {
      if (!bytes || bytes < 1024) return `${bytes || 0} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    /**
     * 安全复制到剪贴板（优先 Clipboard API，受限 WebView 自动降级为 textarea + execCommand）
     */
    async function copyText(text) {
      try {
        if (window?.navigator?.clipboard?.writeText) {
          await window.navigator.clipboard.writeText(text);
          return true;
        }
      } catch {
        // 降级走 execCommand
      }
      let ta = null;
      try {
        ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute?.('readonly', '');
        if (ta.style) {
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          ta.style.pointerEvents = 'none';
        }
        document.body?.appendChild?.(ta);
        ta.select?.();
        return Boolean(document.execCommand?.('copy'));
      } catch {
        return false;
      } finally {
        try {
          if (ta) document.body?.removeChild?.(ta);
        } catch {
          // 忽略节点移除异常
        }
      }
    }

    function CheckupSettingsPage() {
      const [profiles, setProfiles] = useState([]);
      const [selectedProfile, setSelectedProfile] = useState('');
      const [report, setReport] = useState(null);
      const [snapshots, setSnapshots] = useState([]);
      const [showSnapshots, setShowSnapshots] = useState(false);
      const [showTopBudget, setShowTopBudget] = useState(false);
      const [loading, setLoading] = useState(false);
      const [busyAction, setBusyAction] = useState('');
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const [catFilter, setCatFilter] = useState('all');
      const [sevFilter, setSevFilter] = useState('all');
      const [scanStage, setScanStage] = useState(0);

      useEffect(() => {
        if (!loading) {
          setScanStage(0);
          return undefined;
        }
        setScanStage(0);
        if (typeof setInterval !== 'function') return undefined;
        const timer = setInterval(() => {
          setScanStage((prev) => (prev + 1) % SCAN_STAGES.length);
        }, 240);
        return () => {
          if (typeof clearInterval === 'function') clearInterval(timer);
        };
      }, [loading]);

      const fetchSnapshots = useCallback(async (profileName) => {
        try {
          const qs = profileName ? `?profile=${encodeURIComponent(profileName)}` : '';
          const res = await fetch(`${API_BASE}/snapshots${qs}`, { cache: 'no-store' });
          const data = await res.json();
          if (res.ok && data.ok) setSnapshots(data.snapshots || []);
        } catch {
          // 忽略快照列表拉取失败
        }
      }, []);

      const runScan = useCallback(async (profileName) => {
        setLoading(true);
        setError('');
        try {
          const qs = profileName ? `?profile=${encodeURIComponent(profileName)}` : '';
          const res = await fetch(`${API_BASE}/report${qs}`, { cache: 'no-store' });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            throw new Error(data.error || `HTTP ${res.status}`);
          }
          setReport(data.report);
          if (Array.isArray(data.report?.availableProfiles)) {
            setProfiles(data.report.availableProfiles);
          }
          const activeProf = profileName || data.report?.profile || '';
          if (!profileName && activeProf) setSelectedProfile(activeProf);
          fetchSnapshots(activeProf);
        } catch (err) {
          setError(err?.message || String(err));
        } finally {
          setLoading(false);
        }
      }, [fetchSnapshots]);

      useEffect(() => {
        runScan('');
      }, [runScan]);

      const handleApplyFix = useCallback(
        async (fixAction) => {
          if (!fixAction || busyAction) return;
          setBusyAction(fixAction.action);
          setError('');
          setNotice('');
          try {
            const res = await fetch(`${API_BASE}/fix`, {
              method: 'POST',
              headers: WRITE_HEADERS,
              body: JSON.stringify({
                profile: selectedProfile || report?.profile,
                action: fixAction.action,
                target: fixAction.target,
              }),
            });
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
            setNotice(data.result?.summary || '修复完成');
            await runScan(selectedProfile || report?.profile);
          } catch (err) {
            setError(`修复失败：${err?.message || String(err)}`);
          } finally {
            setBusyAction('');
          }
        },
        [busyAction, selectedProfile, report, runScan]
      );

      const handleRollback = useCallback(
        async (snapshotId) => {
          if (!snapshotId || busyAction) return;
          setBusyAction(snapshotId);
          setError('');
          setNotice('');
          try {
            const res = await fetch(`${API_BASE}/rollback`, {
              method: 'POST',
              headers: WRITE_HEADERS,
              body: JSON.stringify({
                profile: selectedProfile || report?.profile,
                snapshotId,
              }),
            });
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
            setNotice(`已成功回滚快照 ${snapshotId}`);
            await runScan(selectedProfile || report?.profile);
          } catch (err) {
            setError(`回滚失败：${err?.message || String(err)}`);
          } finally {
            setBusyAction('');
          }
        },
        [busyAction, selectedProfile, report, runScan]
      );

      const handleCopyMarkdown = useCallback(async () => {
        if (busyAction) return;
        setBusyAction('copy-md');
        setError('');
        setNotice('');
        try {
          const activeProf = selectedProfile || report?.profile || '';
          const qs = activeProf ? `?profile=${encodeURIComponent(activeProf)}` : '';
          const res = await fetch(`${API_BASE}/markdown${qs}`, { cache: 'no-store' });
          const data = await res.json();
          if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
          const copied = await copyText(data.markdown);
          if (!copied) throw new Error('当前环境禁止写入剪贴板，请使用 CLI：dsh-checkup --markdown');
          setNotice('已复制脱敏 Markdown 诊断报告（已自动隐藏本机用户名、$DSH_HOME 与疑似密钥）');
        } catch (err) {
          setError(`复制脱敏报告失败：${err?.message || String(err)}`);
        } finally {
          setBusyAction('');
        }
      }, [busyAction, selectedProfile, report]);

      const handleCopyShareSummary = useCallback(async () => {
        if (!report) return;
        setError('');
        setNotice('');
        const scores = report.scores || {};
        const cats = scores.categoryScores || {};
        const counts = scores.counts || {};
        const budget = report.summaries?.budget || {};
        const diff = report.diff;
        let deltaSuffix = '';
        if (diff && typeof diff.overallDelta === 'number' && diff.overallDelta !== 0) {
          deltaSuffix = `，较上次 ${diff.overallDelta > 0 ? `+${diff.overallDelta}` : diff.overallDelta} 分`;
        }
        const summaryText = [
          `🩺 DSH 插件体检（${report.profile || 'default'}）：${scores.overall ?? 0} / 100（评级 ${scores.grade || 'D'}${deltaSuffix}）`,
          `安全 ${cats.security ?? 0} · 冲突 ${cats.conflict ?? 0} · 体积 ${cats.budget ?? 0} · 残骸 ${cats.hygiene ?? 0} | 严重 ${counts.critical ?? 0} · 警告 ${counts.warning ?? 0} · 提示 ${counts.info ?? 0}`,
          `第三方插件 ${report.stats?.thirdPartyPlugins ?? 0} 个 · 磁盘 ${formatBytes(budget.totalDiskBytes || 0)} · 预估常驻 ~${budget.totalEstimatedTokens || 0} Tokens/轮`,
          `体检工具：@qingfeng155/dsh-checkup (${REPO_URL})`,
        ].join('\n');
        const copied = await copyText(summaryText);
        if (copied) {
          setNotice('已复制 4 行群聊晒分短摘要（已脱敏，不含本机路径）');
        } else {
          setError('当前环境禁止写入剪贴板，请使用 CLI：dsh-checkup --share');
        }
      }, [report]);

      const handleCopyBisectCmd = useCallback(async () => {
        const prof = selectedProfile || report?.profile || 'desktop';
        const cmd = `npx @qingfeng155/dsh-checkup bisect start --profile ${prof}`;
        setError('');
        const copied = await copyText(cmd);
        if (copied) {
          setNotice(`已复制离线二分排错命令：${cmd}`);
        } else {
          setError(`请手动在终端执行：${cmd}`);
        }
      }, [selectedProfile, report]);

      const filteredIssues = useMemo(() => {
        const list = report?.issues || [];
        return list.filter((item) => {
          if (catFilter !== 'all' && item.category !== catFilter) return false;
          if (sevFilter !== 'all' && item.severity !== sevFilter) return false;
          return true;
        });
      }, [report, catFilter, sevFilter]);

      const fixableCount = useMemo(
        () => (report?.issues || []).filter((i) => Boolean(i.fixAction)).length,
        [report]
      );

      const addedIssueIds = useMemo(
        () => new Set((report?.diff?.addedIssues || []).map((i) => i.id)),
        [report]
      );

      const exportJson = useCallback(() => {
        if (!report) return;
        const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `dsh-checkup-${report.profile}-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }, [report]);

      const cardStyle = {
        border: '1px solid var(--border-color, rgba(128,128,128,0.22))',
        borderRadius: 10,
        padding: 14,
        background: 'var(--bg-secondary, rgba(128,128,128,0.05))',
      };

      const btnStyle = (primary, disabled) => ({
        padding: '6px 12px',
        borderRadius: 7,
        border: primary ? 'none' : '1px solid var(--border-color, rgba(128,128,128,0.3))',
        background: primary ? '#2563eb' : 'transparent',
        color: primary ? '#fff' : 'inherit',
        cursor: disabled ? 'not-allowed' : 'pointer',
        fontSize: 13,
        fontWeight: 500,
        opacity: disabled ? 0.6 : 1,
      });

      const activeProfileLabel = selectedProfile || report?.profile || 'desktop';
      const activeStage = SCAN_STAGES[scanStage % SCAN_STAGES.length] || SCAN_STAGES[0];
      const topDisk = report?.summaries?.budget?.topDiskPlugins || [];
      const topLeader = topDisk[0] || null;

      const skelBar = (width, height = 10, extraStyle = {}) =>
        h('div', {
          style: {
            width,
            height,
            borderRadius: 6,
            background: 'rgba(128,128,128,0.18)',
            animation: 'dshCheckupPulse 1.35s ease-in-out infinite',
            ...extraStyle,
          },
        });

      const scanBeam = () =>
        h(
          'div',
          {
            style: {
              position: 'relative',
              height: 3,
              borderRadius: 99,
              overflow: 'hidden',
              background: 'rgba(14,165,233,0.14)',
              marginBottom: 12,
            },
          },
          h('div', {
            style: {
              width: '38%',
              height: '100%',
              borderRadius: 99,
              background: 'linear-gradient(90deg, #14b8a6, #0ea5e9, #2563eb)',
              animation: 'dshCheckupScanBar 1.15s cubic-bezier(0.4, 0, 0.2, 1) infinite',
            },
          })
        );

      return h(
        'div',
        { style: { padding: '16px 20px', maxWidth: 920, fontFamily: 'system-ui, -apple-system, sans-serif' } },
        h('style', null, LOADING_KEYFRAMES),
        // 顶部精简操作栏（Profile + 3 个核心主动作）
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 16 } },
          h(
            'div',
            null,
            h('h2', { style: { margin: 0, fontSize: 18, fontWeight: 600 } }, '🩺 DSH 插件体检中心'),
            h(
              'div',
              { style: { fontSize: 12, opacity: 0.72, marginTop: 4 } },
              '零依赖 · 零 Agent Token 税 · 写前强制快照与一键回滚'
            )
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            profiles.length > 0 &&
              h(
                'select',
                {
                  value: selectedProfile,
                  onChange: (e) => {
                    const next = e.target.value;
                    setSelectedProfile(next);
                    runScan(next);
                  },
                  style: {
                    padding: '6px 10px',
                    borderRadius: 7,
                    border: '1px solid var(--border-color, rgba(128,128,128,0.3))',
                    background: 'transparent',
                    color: 'inherit',
                    fontSize: 13,
                  },
                },
                profiles.map((p) => h('option', { key: p, value: p }, `Profile: ${p}`))
              ),
            h(
              'button',
              { type: 'button', disabled: loading, onClick: () => runScan(selectedProfile), style: btnStyle(true, loading) },
              loading ? '体检中...' : '一键体检'
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: !report || busyAction === 'copy-md',
                onClick: handleCopyMarkdown,
                style: {
                  ...btnStyle(false, !report || busyAction === 'copy-md'),
                  borderColor: '#2563eb',
                  color: '#2563eb',
                },
              },
              busyAction === 'copy-md' ? '生成中...' : '复制脱敏报告'
            ),
            h(
              'button',
              { type: 'button', onClick: () => setShowSnapshots(!showSnapshots), style: btnStyle(false, false) },
              `快照回滚 (${snapshots.length})`
            )
          )
        ),

        // 通知与错误提示
        notice &&
          h(
            'div',
            {
              style: {
                ...cardStyle,
                borderColor: 'rgba(22,163,74,0.45)',
                background: 'rgba(22,163,74,0.1)',
                color: '#16a34a',
                marginBottom: 12,
                fontSize: 13,
              },
            },
            `✓ ${notice}`
          ),
        error &&
          h(
            'div',
            {
              style: {
                ...cardStyle,
                borderColor: 'rgba(239,68,68,0.5)',
                background: 'rgba(239,68,68,0.1)',
                color: '#ef4444',
                marginBottom: 12,
                fontSize: 13,
              },
            },
            error
          ),

        // 历史快照与一键回滚面板
        showSnapshots &&
          h(
            'div',
            { style: { ...cardStyle, marginBottom: 14 } },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
              h('strong', { style: { fontSize: 14 } }, '写前快照与一键回滚'),
              h('span', { style: { fontSize: 12, opacity: 0.7 } }, '每次修复或 bisect 前自动备份配置与归档文件')
            ),
            snapshots.length === 0
              ? h('div', { style: { fontSize: 12, opacity: 0.7 } }, '暂无快照记录（执行一键修复或 bisect 后会自动生成）。')
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                  snapshots.slice(0, 10).map((s) =>
                    h(
                      'div',
                      {
                        key: s.id,
                        style: {
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                          padding: '8px 10px',
                          borderRadius: 7,
                          background: 'rgba(128,128,128,0.06)',
                          fontSize: 12,
                        },
                      },
                      h(
                        'div',
                        null,
                        h('div', { style: { fontWeight: 600 } }, `${s.summary || s.action} (${s.id})`),
                        h(
                          'div',
                          { style: { opacity: 0.7, marginTop: 2 } },
                          `时间: ${s.createdAt} · 备份配置: ${(s.backedUpFiles || []).length} · 归档文件: ${(s.archivedFiles || []).length}` +
                            (s.rolledBackAt ? ` · 已于 ${s.rolledBackAt} 回滚` : '')
                        )
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          disabled: Boolean(busyAction),
                          onClick: () => handleRollback(s.id),
                          style: btnStyle(false, Boolean(busyAction)),
                        },
                        busyAction === s.id ? '回滚中...' : '一键回滚'
                      )
                    )
                  )
                )
          ),

        // 首次进入体检中：四维诊断流水线 + 等高骨架屏（告别空白）
        loading &&
          !report &&
          h(
            'div',
            { 'data-checkup-state': 'initial-loading' },
            h(
              'div',
              { style: { ...cardStyle, marginBottom: 14 } },
              scanBeam(),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' } },
                h(
                  'div',
                  {
                    style: {
                      width: 68,
                      height: 68,
                      minWidth: 68,
                      flexShrink: 0,
                      borderRadius: '50%',
                      border: '4px solid rgba(14,165,233,0.32)',
                      borderTopColor: '#0ea5e9',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      animation: 'dshCheckupPulse 1.35s ease-in-out infinite',
                    },
                  },
                  h('span', { style: { fontSize: 18, fontWeight: 700, color: '#0ea5e9', lineHeight: 1 } }, '🩺'),
                  h('span', { style: { fontSize: 10, opacity: 0.72, marginTop: 3 } }, '扫描中')
                ),
                h(
                  'div',
                  { style: { flex: 1, minWidth: 240 } },
                  h(
                    'div',
                    { style: { fontSize: 15, fontWeight: 600, marginBottom: 6 } },
                    `正在为 Profile "${activeProfileLabel}" 执行四维只读体检...`
                  ),
                  h(
                    'div',
                    { style: { fontSize: 12, opacity: 0.78, marginBottom: 10 } },
                    `当前步骤：${activeStage.label} — ${activeStage.detail}`
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                    SCAN_STAGES.map((st, idx) => {
                      const isDone = idx < scanStage;
                      const isCurrent = idx === scanStage % SCAN_STAGES.length;
                      return h(
                        'span',
                        {
                          key: st.key,
                          style: {
                            padding: '2px 8px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: isCurrent ? 600 : 500,
                            border: isCurrent
                              ? '1px solid rgba(14,165,233,0.55)'
                              : isDone
                                ? '1px solid rgba(22,163,74,0.4)'
                                : '1px solid var(--border-color, rgba(128,128,128,0.25))',
                            background: isCurrent
                              ? 'rgba(14,165,233,0.12)'
                              : isDone
                                ? 'rgba(22,163,74,0.08)'
                                : 'transparent',
                            color: isCurrent ? '#0284c7' : isDone ? '#16a34a' : 'inherit',
                            opacity: isCurrent || isDone ? 1 : 0.6,
                          },
                        },
                        `${isDone ? '✓ ' : isCurrent ? '● ' : '○ '}${st.label}`
                      );
                    })
                  )
                )
              )
            ),
            // 四维得分等高骨架卡
            h(
              'div',
              {
                style: {
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                  gap: 10,
                  marginBottom: 14,
                },
              },
              CAT_META.map((cat) =>
                h(
                  'div',
                  { key: cat.key, style: cardStyle },
                  h(
                    'div',
                    { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                    h('span', { style: { fontSize: 13, fontWeight: 600, opacity: 0.78 } }, cat.label),
                    skelBar(32, 18)
                  ),
                  skelBar('100%', 6, { margin: '10px 0 8px', borderRadius: 99 }),
                  h('div', { style: { fontSize: 11, opacity: 0.55 } }, `${cat.desc}（权重 ${cat.weight}）`)
                )
              )
            ),
            // 诊断列表骨架占位（2 行）
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              [0, 1].map((idx) =>
                h(
                  'div',
                  { key: idx, style: { ...cardStyle, borderLeft: '4px solid rgba(128,128,128,0.28)' } },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 } },
                    skelBar(40, 18, { borderRadius: 5 }),
                    skelBar(idx === 0 ? '48%' : '38%', 14)
                  ),
                  skelBar('88%', 11, { marginBottom: 8 }),
                  skelBar('62%', 11)
                )
              )
            )
          ),

        // 复检中提示条（保留已有旧报告不闪白）
        loading &&
          report &&
          h(
            'div',
            {
              'data-checkup-state': 'rescanning',
              style: {
                ...cardStyle,
                padding: '10px 14px',
                marginBottom: 12,
                borderColor: 'rgba(14,165,233,0.4)',
                background: 'rgba(14,165,233,0.06)',
              },
            },
            scanBeam(),
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: 12 } },
              h(
                'span',
                { style: { fontWeight: 600, color: '#0284c7' } },
                `🩺 正在复检 Profile "${activeProfileLabel}" 并与上次结果对比...`
              ),
              h('span', { style: { opacity: 0.78 } }, `${activeStage.label}：${activeStage.detail}`)
            )
          ),

        // 空状态兜底（无报告、非加载、无报错）
        !loading &&
          !report &&
          !error &&
          h(
            'div',
            { style: { ...cardStyle, textAlign: 'center', padding: 28, fontSize: 13, opacity: 0.78 } },
            '点击右上角「一键体检」，开始对本机 DSH 插件进行四维只读审计。'
          ),

        // 主报告内容
        report &&
          h(
            'div',
            { style: { opacity: loading ? 0.65 : 1, transition: 'opacity 180ms ease' } },
            h(
              'div',
              {
                style: {
                  ...cardStyle,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 16,
                  marginBottom: 14,
                },
              },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 16 } },
                h(
                  'div',
                  {
                    style: {
                      width: 68,
                      height: 68,
                      minWidth: 68,
                      flexShrink: 0,
                      borderRadius: '50%',
                      border: `4px solid ${scoreColor(report.scores.overall)}`,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                    },
                  },
                  h('span', { style: { fontSize: 22, fontWeight: 700, color: scoreColor(report.scores.overall), lineHeight: 1 } }, report.scores.overall),
                  h('span', { style: { fontSize: 11, opacity: 0.75, marginTop: 2 } }, `评级 ${report.scores.grade}`)
                ),
                h(
                  'div',
                  null,
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 5 } },
                    h(
                      'span',
                      { style: { fontSize: 15, fontWeight: 600 } },
                      `Profile "${report.profile}" 体检完成 · ${report.durationMs}ms`
                    ),
                    fixableCount > 0 &&
                      h(
                        'span',
                        {
                          style: {
                            padding: '2px 8px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 600,
                            border: '1px solid rgba(22,163,74,0.5)',
                            color: '#16a34a',
                            background: 'rgba(22,163,74,0.08)',
                          },
                        },
                        `${fixableCount} 项可一键安全修复（写前快照）`
                      ),
                    report.diff &&
                      !report.diff.unchanged &&
                      h(
                        'span',
                        {
                          style: {
                            padding: '2px 8px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 600,
                            border:
                              report.diff.overallDelta > 0
                                ? '1px solid rgba(22,163,74,0.45)'
                                : report.diff.overallDelta < 0
                                  ? '1px solid rgba(239,68,68,0.45)'
                                  : '1px solid rgba(14,165,233,0.45)',
                            color:
                              report.diff.overallDelta > 0
                                ? '#16a34a'
                                : report.diff.overallDelta < 0
                                  ? '#ef4444'
                                  : '#0ea5e9',
                            background:
                              report.diff.overallDelta > 0
                                ? 'rgba(22,163,74,0.08)'
                                : report.diff.overallDelta < 0
                                  ? 'rgba(239,68,68,0.08)'
                                  : 'rgba(14,165,233,0.08)',
                          },
                        },
                        [
                          report.diff.overallDelta !== 0
                            ? `较上次 ${report.diff.overallDelta > 0 ? `+${report.diff.overallDelta}` : report.diff.overallDelta} 分`
                            : '较上次有变化',
                          report.diff.addedCount > 0 ? `新增 ${report.diff.addedCount} 项` : null,
                          report.diff.resolvedCount > 0 ? `已解决 ${report.diff.resolvedCount} 项` : null,
                          Math.abs(report.diff.diskBytesDelta || 0) >= 10240
                            ? `体积 ${report.diff.diskBytesDelta > 0 ? '+' : '-'}${formatBytes(Math.abs(report.diff.diskBytesDelta))}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      )
                  ),
                  h(
                    'div',
                    { style: { fontSize: 12, opacity: 0.82, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' } },
                    h('span', null, `第三方插件: ${report.stats.thirdPartyPlugins}`),
                    h('span', null, `已启用 Bundles: ${report.stats.enabledBundles}`),
                    h('span', null, `预估常驻 Token: ~${report.summaries?.budget?.totalEstimatedTokens || 0}`),
                    typeof report.runtime?.registeredToolsCount === 'number' &&
                      h('span', null, `运行时工具: ${report.runtime.registeredToolsCount}`),
                    report.runtime &&
                      h('span', null, `Node ${report.runtime.nodeVersion} · RSS ${report.runtime.memoryMb?.rss} MB`),
                    h(
                      'button',
                      {
                        type: 'button',
                        onClick: handleCopyShareSummary,
                        style: {
                          background: 'transparent',
                          border: 'none',
                          padding: 0,
                          color: '#2563eb',
                          textDecoration: 'underline',
                          cursor: 'pointer',
                          fontSize: 12,
                          fontWeight: 500,
                        },
                      },
                      '复制晒分摘要'
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        onClick: exportJson,
                        style: {
                          background: 'transparent',
                          border: 'none',
                          padding: 0,
                          color: 'inherit',
                          textDecoration: 'underline',
                          cursor: 'pointer',
                          fontSize: 12,
                          opacity: 0.85,
                        },
                      },
                      '导出 JSON'
                    )
                  )
                )
              ),
              h(
                'div',
                { style: { display: 'flex', gap: 10, fontSize: 13 } },
                ['critical', 'warning', 'info'].map((sev) =>
                  h(
                    'span',
                    {
                      key: sev,
                      onClick: () => setSevFilter(sevFilter === sev ? 'all' : sev),
                      style: {
                        padding: '4px 10px',
                        borderRadius: 999,
                        background: SEV_META[sev].bg,
                        color: SEV_META[sev].fg,
                        border: sevFilter === sev ? `1px solid ${SEV_META[sev].fg}` : `1px solid ${SEV_META[sev].border}`,
                        cursor: 'pointer',
                        fontWeight: 600,
                      },
                    },
                    `${SEV_META[sev].label} ${report.scores.counts[sev]}`
                  )
                )
              )
            ),

            // 四维得分卡片
            h(
              'div',
              {
                style: {
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                  gap: 10,
                  marginBottom: 12,
                },
              },
              CAT_META.map((cat) => {
                const val = report.scores.categoryScores[cat.key];
                const catDelta = report.diff?.categoryDeltas?.[cat.key] || 0;
                const active = catFilter === cat.key;
                return h(
                  'div',
                  {
                    key: cat.key,
                    onClick: () => setCatFilter(active ? 'all' : cat.key),
                    style: {
                      ...cardStyle,
                      cursor: 'pointer',
                      borderColor: active ? scoreColor(val) : 'var(--border-color, rgba(128,128,128,0.22))',
                      boxShadow: active ? `0 0 0 1px ${scoreColor(val)}` : 'none',
                    },
                  },
                  h(
                    'div',
                    { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' } },
                    h('span', { style: { fontSize: 13, fontWeight: 600 } }, cat.label),
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'baseline', gap: 5 } },
                      catDelta !== 0 &&
                        h(
                          'span',
                          {
                            style: {
                              fontSize: 11,
                              fontWeight: 600,
                              color: catDelta > 0 ? '#16a34a' : '#ef4444',
                            },
                          },
                          catDelta > 0 ? `+${catDelta}` : `${catDelta}`
                        ),
                      h('span', { style: { fontSize: 18, fontWeight: 700, color: scoreColor(val) } }, `${val}`)
                    )
                  ),
                  h(
                    'div',
                    {
                      style: {
                        height: 6,
                        borderRadius: 99,
                        background: 'rgba(128,128,128,0.18)',
                        margin: '8px 0 6px',
                        overflow: 'hidden',
                      },
                    },
                    h('div', {
                      style: {
                        width: `${val}%`,
                        height: '100%',
                        background: scoreColor(val),
                        borderRadius: 99,
                      },
                    })
                  ),
                  h('div', { style: { fontSize: 11, opacity: 0.7 } }, `${cat.desc}（权重 ${cat.weight}）`)
                );
              })
            ),

            // 紧凑默认折叠的「占用与 Token 税概览」条
            topDisk.length > 0 &&
              h(
                'div',
                { style: { ...cardStyle, padding: '10px 14px', marginBottom: 16 } },
                h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: 12 } },
                  h(
                    'div',
                    { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' } },
                    h('strong', null, '📦 占用与 Token 税概览'),
                    h(
                      'span',
                      { style: { opacity: 0.78 } },
                      `第三方总计 ${formatBytes(report.summaries?.budget?.totalDiskBytes)} · 常驻 ~${report.summaries?.budget?.totalEstimatedTokens || 0} Tokens/轮` +
                        (topLeader ? ` · Top 1: ${topLeader.name} (${formatBytes(topLeader.diskBytes)})` : '')
                    )
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => setShowTopBudget(!showTopBudget),
                      style: { ...btnStyle(false, false), padding: '3px 9px', fontSize: 12 },
                    },
                    showTopBudget ? `收起 Top ${topDisk.length}` : `展开 Top ${topDisk.length}`
                  )
                ),
                showTopBudget &&
                  h(
                    'div',
                    { style: { marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border-color, rgba(128,128,128,0.2))', overflowX: 'auto' } },
                    h(
                      'table',
                      { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12 } },
                      h(
                        'thead',
                        null,
                        h(
                          'tr',
                          { style: { textAlign: 'left', opacity: 0.7 } },
                          h('th', { style: { padding: '4px 8px 4px 0' } }, '插件包名'),
                          h('th', { style: { padding: '4px 8px' } }, '状态'),
                          h('th', { style: { padding: '4px 8px', textAlign: 'right' } }, '磁盘体积'),
                          h('th', { style: { padding: '4px 8px', textAlign: 'right' } }, '静态工具'),
                          h('th', { style: { padding: '4px 0 4px 8px', textAlign: 'right' } }, '预估 Token')
                        )
                      ),
                      h(
                        'tbody',
                        null,
                        topDisk.map((item) =>
                          h(
                            'tr',
                            { key: item.name, style: { borderTop: '1px solid rgba(128,128,128,0.14)' } },
                            h('td', { style: { padding: '5px 8px 5px 0', fontWeight: 500 } }, item.name),
                            h(
                              'td',
                              { style: { padding: '5px 8px', color: item.enabled ? '#16a34a' : 'inherit', opacity: item.enabled ? 1 : 0.65 } },
                              item.enabled ? '已启用' : '未启用'
                            ),
                            h('td', { style: { padding: '5px 8px', textAlign: 'right' } }, formatBytes(item.diskBytes)),
                            h('td', { style: { padding: '5px 8px', textAlign: 'right' } }, String(item.toolCount ?? 0)),
                            h('td', { style: { padding: '5px 0 5px 8px', textAlign: 'right' } }, `~${item.estimatedToolTokens ?? 0}`)
                          )
                        )
                      )
                    )
                  )
              ),

            // 诊断详情
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
              h('h3', { style: { margin: 0, fontSize: 15, fontWeight: 600 } }, `诊断详情（${filteredIssues.length} 项）`),
              (catFilter !== 'all' || sevFilter !== 'all') &&
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => {
                      setCatFilter('all');
                      setSevFilter('all');
                    },
                    style: { ...btnStyle(false, false), padding: '3px 9px', fontSize: 12 },
                  },
                  '重置筛选'
                )
            ),

            filteredIssues.length === 0
              ? h(
                  'div',
                  { style: { ...cardStyle, textAlign: 'center', padding: 24, color: '#16a34a', fontWeight: 500 } },
                  '✓ 当前筛选条件下未发现异常问题'
                )
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  filteredIssues.map((issue) => {
                    const st = SEV_META[issue.severity] || SEV_META.info;
                    return h(
                      'div',
                      { key: issue.id, style: { ...cardStyle, borderLeft: `4px solid ${st.fg}` } },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 } },
                        h(
                          'span',
                          {
                            style: {
                              padding: '2px 7px',
                              borderRadius: 5,
                              fontSize: 11,
                              fontWeight: 600,
                              background: st.bg,
                              color: st.fg,
                            },
                          },
                          st.label
                        ),
                        addedIssueIds.has(issue.id) &&
                          h(
                            'span',
                            {
                              style: {
                                padding: '1px 6px',
                                borderRadius: 4,
                                fontSize: 10,
                                fontWeight: 600,
                                border: '1px solid rgba(245,158,11,0.5)',
                                background: 'rgba(245,158,11,0.12)',
                                color: '#d97706',
                              },
                            },
                            '新增'
                          ),
                        h('span', { style: { fontSize: 14, fontWeight: 600 } }, issue.title),
                        h('span', { style: { fontSize: 12, opacity: 0.65 } }, `· ${issue.plugin}`)
                      ),
                      h('div', { style: { fontSize: 13, opacity: 0.88, lineHeight: 1.5, marginBottom: 8 } }, issue.detail),
                      h(
                        'div',
                        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
                        h('div', { style: { fontSize: 12, color: '#16a34a' } }, `建议：${issue.suggestion}`),
                        issue.fixAction &&
                          h(
                            'button',
                            {
                              type: 'button',
                              disabled: Boolean(busyAction),
                              onClick: () => handleApplyFix(issue.fixAction),
                              style: {
                                ...btnStyle(false, Boolean(busyAction)),
                                padding: '4px 10px',
                                fontSize: 12,
                                borderColor: '#16a34a',
                                color: '#16a34a',
                              },
                            },
                            busyAction === issue.fixAction.action ? '修复中...' : issue.fixAction.label
                          )
                      )
                    );
                  })
                ),

            // 底部克制一行：离线 CLI 二分急救入口
            h(
              'div',
              {
                style: {
                  ...cardStyle,
                  marginTop: 16,
                  padding: '10px 14px',
                  borderStyle: 'dashed',
                  borderColor: 'rgba(37,99,235,0.45)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                  fontSize: 12,
                },
              },
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
                  h('strong', { style: { color: '#2563eb' } }, '🚑 白屏/运行时故障急救：'),
                  h('span', { style: { opacity: 0.78 } }, '静态体检未发现异常？在终端用离线二分排错 3~4 步锁定元凶：'),
                  h(
                    'code',
                    {
                      style: {
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'rgba(128,128,128,0.12)',
                        fontFamily: 'monospace',
                      },
                    },
                    `npx @qingfeng155/dsh-checkup bisect start --profile ${activeProfileLabel}`
                  )
                ),
                report.lastBisect?.culprit &&
                  h(
                    'div',
                    { style: { fontSize: 11, opacity: 0.76 } },
                    `📌 上次二分锁定元凶：${report.lastBisect.culprit}（${report.lastBisect.step || 1} 步收敛 · ${report.lastBisect.disabledCulprit ? '已禁用' : '已恢复基线'}${report.lastBisect.finishedAt ? ` · ${String(report.lastBisect.finishedAt).slice(0, 10)}` : ''}）`
                  )
              ),
              h(
                'button',
                {
                  type: 'button',
                  onClick: handleCopyBisectCmd,
                  style: {
                    ...btnStyle(false, false),
                    padding: '3px 9px',
                    fontSize: 12,
                    borderColor: '#2563eb',
                    color: '#2563eb',
                  },
                },
                '复制命令'
              )
            ),

            // 极克制底部栏：版本号 + 反馈误报 / GitHub Star 入口
            h(
              'div',
              {
                style: {
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border-color, rgba(128,128,128,0.16))',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                  fontSize: 11,
                  opacity: 0.72,
                },
              },
              h('span', null, `dsh-checkup v${report.version || ''} · MIT 开源 · 零第三方依赖`),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 12 } },
                h(
                  'a',
                  {
                    href: ISSUES_URL,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    style: { color: 'inherit', textDecoration: 'underline' },
                  },
                  '反馈误报 / 提建议'
                ),
                h(
                  'a',
                  {
                    href: REPO_URL,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    style: { color: 'inherit', textDecoration: 'underline', fontWeight: 600 },
                  },
                  'GitHub ★'
                )
              )
            )
          )
      );
    }

    return {
      name: 'dsh-checkup-client',
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-checkup',
              order: 55,
              label: () => '插件体检',
              inject: () => ({}),
            },
            CheckupSettingsPage
          )
        );
      },
    };
  },
});
