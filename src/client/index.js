/* global window, fetch, Blob, URL, document */
window.__ModuleLoader__.load({
  id: '@lzk2040/dsh-checkup',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useMemo } = React;

    const API_BASE = '/api/dsh-checkup';

    const CAT_META = [
      { key: 'security', label: '安全与权限', weight: '35%', desc: '裸奔路由、敏感路径、明文密钥' },
      { key: 'conflict', label: '冲突与劫持', weight: '25%', desc: '同名工具、路由覆盖、重复 Patch' },
      { key: 'budget', label: '体积与 Token 税', weight: '20%', desc: '磁盘膨胀、吃灰依赖、重型工具' },
      { key: 'hygiene', label: '兼容与环境残骸', weight: '20%', desc: '断链、易失路径、备份堆积' },
    ];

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

    function CheckupSettingsPage() {
      const [profiles, setProfiles] = useState([]);
      const [selectedProfile, setSelectedProfile] = useState('');
      const [report, setReport] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [catFilter, setCatFilter] = useState('all');
      const [sevFilter, setSevFilter] = useState('all');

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
          if (!profileName && data.report?.profile) {
            setSelectedProfile(data.report.profile);
          }
        } catch (err) {
          setError(err?.message || String(err));
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        runScan('');
      }, [runScan]);

      const filteredIssues = useMemo(() => {
        const list = report?.issues || [];
        return list.filter((item) => {
          if (catFilter !== 'all' && item.category !== catFilter) return false;
          if (sevFilter !== 'all' && item.severity !== sevFilter) return false;
          return true;
        });
      }, [report, catFilter, sevFilter]);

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

      const btnStyle = (primary) => ({
        padding: '6px 12px',
        borderRadius: 7,
        border: primary ? 'none' : '1px solid var(--border-color, rgba(128,128,128,0.3))',
        background: primary ? '#2563eb' : 'transparent',
        color: primary ? '#fff' : 'inherit',
        cursor: loading ? 'not-allowed' : 'pointer',
        fontSize: 13,
        fontWeight: 500,
        opacity: loading ? 0.65 : 1,
      });

      return h(
        'div',
        { style: { padding: '16px 20px', maxWidth: 920, fontFamily: 'system-ui, -apple-system, sans-serif' } },
        // 顶部标题与操作栏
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
              '纯只读诊断 · 零 Agent 工具 Token 税 · 覆盖安全、冲突、体积与残骸四维审计'
            )
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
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
              { type: 'button', disabled: loading, onClick: () => runScan(selectedProfile), style: btnStyle(true) },
              loading ? '体检中...' : '一键体检'
            ),
            h(
              'button',
              { type: 'button', disabled: !report, onClick: exportJson, style: btnStyle(false) },
              '导出 JSON'
            )
          )
        ),

        // 错误提示
        error &&
          h(
            'div',
            {
              style: {
                ...cardStyle,
                borderColor: 'rgba(239,68,68,0.5)',
                background: 'rgba(239,68,68,0.1)',
                color: '#ef4444',
                marginBottom: 14,
                fontSize: 13,
              },
            },
            `体检请求失败：${error}`
          ),

        // 主报告内容
        report &&
          h(
            React.Fragment,
            null,
            // 综合健康分总览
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
                    { style: { fontSize: 15, fontWeight: 600, marginBottom: 4 } },
                    `Profile "${report.profile}" 体检完成 · 耗时 ${report.durationMs}ms`
                  ),
                  h(
                    'div',
                    { style: { fontSize: 12, opacity: 0.8, display: 'flex', gap: 12, flexWrap: 'wrap' } },
                    h('span', null, `第三方插件: ${report.stats.thirdPartyPlugins}`),
                    h('span', null, `已启用 Bundles: ${report.stats.enabledBundles}`),
                    h('span', null, `总体积: ${formatBytes(report.summaries?.budget?.totalDiskBytes)}`),
                    report.runtime &&
                      h('span', null, `Node ${report.runtime.nodeVersion} · RSS ${report.runtime.memoryMb?.rss} MB`)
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
                  marginBottom: 16,
                },
              },
              CAT_META.map((cat) => {
                const val = report.scores.categoryScores[cat.key];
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
                    h('span', { style: { fontSize: 18, fontWeight: 700, color: scoreColor(val) } }, `${val}`)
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

            // 问题列表标题与重置筛选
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
                    style: { ...btnStyle(false), padding: '3px 9px', fontSize: 12 },
                  },
                  '重置筛选'
                )
            ),

            // 问题卡片列表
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
                        h('span', { style: { fontSize: 14, fontWeight: 600 } }, issue.title),
                        h('span', { style: { fontSize: 12, opacity: 0.65 } }, `· ${issue.plugin}`)
                      ),
                      h('div', { style: { fontSize: 13, opacity: 0.88, lineHeight: 1.5, marginBottom: 6 } }, issue.detail),
                      h(
                        'div',
                        { style: { fontSize: 12, color: '#16a34a' } },
                        `建议：${issue.suggestion}`
                      )
                    );
                  })
                )
          )
      );
    }

    return {
      name: 'dsh-checkup-client',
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
