import os from 'node:os';

/**
 * 运行时只读探针：安全采集当前 DSH Host 进程状态与已注册工具数（绝不修改宿主状态）
 */
export function collectRuntimeProbe(ctx) {
  const mem = process.memoryUsage();
  const info = {
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    memoryMb: {
      rss: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsed: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      heapTotal: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
    },
    registeredToolsCount: null,
    estimatedRuntimeToolTokens: null,
  };

  try {
    if (ctx?.tools) {
      if (typeof ctx.tools.list === 'function') {
        const list = ctx.tools.list();
        if (Array.isArray(list)) info.registeredToolsCount = list.length;
      } else if (ctx.tools.registry instanceof Map) {
        info.registeredToolsCount = ctx.tools.registry.size;
      }
    }
    if (typeof info.registeredToolsCount === 'number') {
      info.estimatedRuntimeToolTokens = info.registeredToolsCount * 220;
    }
  } catch {
    // 忽略运行时探针非关键异常
  }

  return info;
}
