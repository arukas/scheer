/**
 * Logger 实现
 *
 * - 按 debug_logs.enabled 过滤 debug 级别
 * - 按 debug_logs.persist 决定是否写入 chrome.storage.local
 * - 自动脱敏 secret / token / Authorization / body 等敏感信息
 */

import type { Logger, DebugLogEntry, DebugLogLevel } from './schema';
import { getDebugLogs } from './storage';
import { sendMessage } from './messaging';

let logWriter: ((entry: DebugLogEntry) => Promise<void>) | null = null;

/** 后台注册直接写入函数；其余上下文只提交写入消息。 */
export function setLogWriter(writer: typeof logWriter): void {
  logWriter = writer;
}

const SENSITIVE_KEY_RE = /secret|authorization|token|password|cookie|api[-_]?key/i;
const BEARER_RE = /^Bearer\s+/i;
const MAX_BODY_LENGTH = 2048;

const LEVEL_PRIORITY: Record<DebugLogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

function shouldLog(level: DebugLogLevel, configLevel: DebugLogLevel, enabled: boolean): boolean {
  // 生产环境（enabled=false）默认只保留 info 及以上，且屏蔽 debug
  if (level === 'debug' && !enabled) return false;
  return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[configLevel];
}

/** 只清洗调用方已知的凭据值；不声称能识别任意秘密。 */
export function redactText(value: string, secrets: readonly string[] = []): string {
  for (const secret of [...secrets].filter(Boolean).sort((a, b) => b.length - a.length)) {
    value = value.split(secret).join('<redacted>');
  }
  return value;
}

export function redactSensitive(
  payload: Record<string, unknown>,
  secrets: readonly string[] = []
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = '<redacted>';
    } else if (typeof value === 'string' && BEARER_RE.test(value)) {
      out[key] = '<redacted>';
    } else if (typeof value === 'string') {
      out[key] = redactText(value, secrets);
    } else if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        typeof item === 'object' && item !== null
          ? redactSensitive(item as Record<string, unknown>, secrets)
          : typeof item === 'string'
            ? redactText(item, secrets)
            : item
      );
    } else if (typeof value === 'object' && value !== null) {
      out[key] = redactSensitive(value as Record<string, unknown>, secrets);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function truncateBody(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...payload };
  for (const key of ['body', 'responseText']) {
    const value = out[key];
    if (typeof value === 'string' && value.length > MAX_BODY_LENGTH) {
      out[key] = value.slice(0, MAX_BODY_LENGTH) + ' ... [truncated]';
    }
  }
  return out;
}

function normalizePayload(payload: unknown): Record<string, unknown> | undefined {
  if (payload === undefined || payload === null) return undefined;
  if (typeof payload === 'object' && !Array.isArray(payload)) {
    return { ...(payload as Record<string, unknown>) };
  }
  return { value: payload };
}

export function sanitizePayload(
  payload?: unknown,
  secrets: readonly string[] = []
): Record<string, unknown> | undefined {
  return truncateBody(redactSensitive(normalizePayload(payload) ?? {}, secrets));
}

export function buildLogEntry(
  context: string,
  level: DebugLogLevel,
  message: string,
  payload?: unknown,
  secrets: readonly string[] = []
): DebugLogEntry {
  return {
    timestamp: new Date().toISOString(),
    level,
    context,
    message: redactText(message, secrets),
    payload: sanitizePayload(payload, secrets),
  };
}

export function createLogger(context: string, secrets: readonly string[] = []): Logger {
  return {
    debug(message: string, payload?: unknown) {
      return log(context, 'debug', message, payload, secrets);
    },
    info(message: string, payload?: unknown) {
      return log(context, 'info', message, payload, secrets);
    },
    warn(message: string, payload?: unknown) {
      return log(context, 'warn', message, payload, secrets);
    },
    error(message: string, payload?: unknown) {
      return log(context, 'error', message, payload, secrets);
    },
  };
}

function log(
  context: string,
  level: DebugLogLevel,
  message: string,
  payload?: unknown,
  secrets: readonly string[] = []
): Promise<void> {
  // 异步读取配置，不阻塞业务
  return getDebugLogs()
    .then((logs) => {
      const entry = buildLogEntry(context, level, message, payload, secrets);
      const configLevel = logs.level ?? 'info';

      // console 输出规则：按配置的 level 过滤
      if (shouldLog(level, configLevel, logs.enabled)) {
        const consoleMethod =
          level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
        consoleMethod(`[${context}] ${entry.message}`, entry.payload ?? '');
      }

      // storage 写入规则：enabled && persist && 满足 level 过滤
      if (logs.enabled && logs.persist && shouldLog(level, configLevel, logs.enabled)) {
        const writing = logWriter
          ? logWriter(entry)
          : sendMessage({ type: 'APPEND_DEBUG_LOG', payload: { entry } });
        return writing
          .then(() => {})
          .catch((err) => {
            console.error('[logger] failed to persist debug log', redactText(String(err), secrets));
          });
      }
    })
    .catch((err) => {
      console.error('[logger] failed to read debug logs config', redactText(String(err), secrets));
    });
}
