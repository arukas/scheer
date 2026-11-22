/**
 * Storage API 封装
 *
 * 使用 WXT 的 storage 模块（wxt/storage）操作 chrome.storage.local。
 * Storage key 约定：
 * - config: Config
 * - debug_logs: DebugLogs
 * - history: HistoryItem[]
 * - token_status: TokenStatus | null
 */

import { storage } from 'wxt/storage';
import type { Config, DebugLogs, DebugLogEntry, HistoryItem, TokenStatus } from './schema';
import { DEFAULT_CONFIG, DEFAULT_DEBUG_LOGS, DEBUG_LOG_LEVELS } from './schema';
import { mergeWithDefaultConfig, validateConfig, serverConfigKey } from './config';
import type { ServerConfig } from './schema';
export { mergeWithDefaultConfig, mergeImportedConfig } from './config';

// ============================================================================
// Config
// ============================================================================

const configItem = storage.defineItem<Config>('local:config', {
  fallback: DEFAULT_CONFIG,
});

export async function getConfig(): Promise<Config> {
  const stored = await configItem.getValue();
  return mergeWithDefaultConfig(stored);
}

let writeQueue: Promise<unknown> = Promise.resolve();
let configRevision = 0;

// shortcut: 只协调当前后台实例，跨后台终止的持久事务需要另行实现。
export function queueStateWrite<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(task);
  writeQueue = result.catch(() => {});
  return result;
}

export function getConfigRevision(): number {
  return configRevision;
}

export async function setConfig(input: unknown): Promise<Config> {
  return queueStateWrite(() => writeConfig(input));
}

/** 仅供已经进入后台队列的配置/导入流程调用，避免嵌套队列死锁。 */
export async function writeConfig(input: unknown): Promise<Config> {
  const current = await getConfig();
  const config = validateConfig(input, current);
  if (serverConfigKey(current.server) !== serverConfigKey(config.server)) {
    await clearTokenStatus();
    configRevision++;
  }
  await configItem.setValue(config);
  const logs = await getDebugLogs();
  Object.assign(logs, config.debug);
  logs.entries = logs.entries.slice(-logs.maxEntries);
  await debugLogsItem.setValue(logs);
  return config;
}

export async function setTokenStatusForServer(
  status: TokenStatus,
  server: ServerConfig,
  revision: number
): Promise<boolean> {
  return queueStateWrite(async () => {
    const current = await getConfig();
    if (configRevision !== revision || serverConfigKey(current.server) !== serverConfigKey(server))
      return false;
    await setTokenStatus(status);
    return true;
  });
}

// ============================================================================
// Debug Logs
// ============================================================================

const debugLogsItem = storage.defineItem<DebugLogs>('local:debug_logs', {
  fallback: DEFAULT_DEBUG_LOGS,
});

export async function getDebugLogs(): Promise<DebugLogs> {
  return debugLogsItem.getValue();
}

export async function setDebugLogs(logs: DebugLogs): Promise<void> {
  return queueStateWrite(() => debugLogsItem.setValue(logs));
}

export async function appendDebugLog(entry: DebugLogEntry): Promise<void> {
  return queueStateWrite(async () => {
    const logs = await getDebugLogs();
    if (
      !logs.enabled ||
      !logs.persist ||
      DEBUG_LOG_LEVELS.indexOf(entry.level) < DEBUG_LOG_LEVELS.indexOf(logs.level ?? 'info')
    )
      return;
    logs.entries.push(entry);
    logs.entries = logs.entries.slice(-logs.maxEntries);
    await debugLogsItem.setValue(logs);
  });
}

export async function clearDebugLogs(): Promise<void> {
  return queueStateWrite(async () => {
    const logs = await getDebugLogs();
    logs.entries = [];
    await debugLogsItem.setValue(logs);
  });
}

/**
 * 导出日志为 NDJSON（Newline Delimited JSON）格式，文件后缀建议 .log。
 * 第一行为元数据，之后每一行是一个 DebugLogEntry JSON 对象。
 */
export function exportDebugLogs(logs: DebugLogs): string {
  const meta = {
    type: 'scheer-debug-logs',
    exported_at: new Date().toISOString(),
    enabled: logs.enabled,
    persist: logs.persist,
    maxEntries: logs.maxEntries,
    count: logs.entries.length,
  };
  return [JSON.stringify(meta), ...logs.entries.map((entry) => JSON.stringify(entry))].join('\n');
}

// ============================================================================
// Token Status
// ============================================================================

const tokenStatusItem = storage.defineItem<TokenStatus | null>('local:token_status', {
  fallback: null,
});

/** 读取缓存的 Token 有效期状态；从未查询过时返回 null */
export async function getTokenStatus(): Promise<TokenStatus | null> {
  return tokenStatusItem.getValue();
}

export async function setTokenStatus(status: TokenStatus): Promise<void> {
  return tokenStatusItem.setValue(status);
}

/** 清除缓存的 Token 有效期状态（配置变更后旧状态不再可信） */
export async function clearTokenStatus(): Promise<void> {
  return tokenStatusItem.removeValue();
}

// ============================================================================
// History
// ============================================================================

const historyItem = storage.defineItem<HistoryItem[]>('local:history', {
  fallback: [],
});

export async function getHistory(): Promise<HistoryItem[]> {
  return historyItem.getValue();
}

function isHistoryItemExpired(item: HistoryItem, keepDays: number): boolean {
  if (keepDays <= 0) return false;
  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  const itemTime = new Date(item.created_at).getTime();
  return Number.isFinite(itemTime) && itemTime < cutoff;
}

export async function appendHistory(item: HistoryItem): Promise<void> {
  return queueStateWrite(async () => {
    const config = await getConfig();
    const keepDays = config.storage?.keep_history_days ?? 30;

    const history = await getHistory();
    history.unshift(item);

    // 清理过期记录，避免 storage 无限增长
    const filtered =
      keepDays > 0 ? history.filter((h) => !isHistoryItemExpired(h, keepDays)) : history;
    const maxItems = config.storage?.max_history_items ?? 0;
    await historyItem.setValue(maxItems > 0 ? filtered.slice(0, maxItems) : filtered);
  });
}
