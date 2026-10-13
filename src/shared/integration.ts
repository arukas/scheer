/**
 * 外部配置导入协议（Scheer Extension Import Protocol v1）
 *
 * 任意 HTTP/HTTPS 网站可通过 Web Accessible 的 bridge.html 发起配置导入请求：
 * - bridge 校验请求后把待导入配置写入 chrome.storage.session（带 TTL）
 * - 扩展弹出 import.html 确认页，用户确认后才写入正式配置（local:config）
 *
 * 安全边界：外部页面只能"提出导入请求"，不能读取或直接修改正式配置。
 * 本文件只放协议常量与纯函数，chrome API 调用在 bridge/import 入口中。
 */

import { storage } from 'wxt/storage';
import { sendMessage } from './messaging';
import { ConfigError, isPlainObject, sanitizeImportedConfig as sanitizeConfig } from './config';
import type { ImportedConfig } from './schema';

// ============================================================================
// 协议常量
// ============================================================================

export const IMPORT_PROTOCOL = 'scheer-config-import';
export const IMPORT_PROTOCOL_VERSION = 1;

/** 请求 timestamp 与本地时间允许的最大偏差（同一浏览器内，理论上无时钟偏差） */
export const IMPORT_REQUEST_MAX_AGE_MS = 30_000;

/** 待确认导入请求在 chrome.storage.session 中的存活时间 */
export const PENDING_IMPORT_TTL_MS = 5 * 60_000;

/** bridge 页（Web Accessible Resource）在构建产物中的路径 */
export const BRIDGE_PAGE_PATH = 'bridge.html';

/** 确认页（扩展内部页面，不对外暴露）在构建产物中的路径 */
export const IMPORT_PAGE_PATH = 'import.html';

// ============================================================================
// 协议消息类型
// ============================================================================

export interface ConfigImportRequest {
  protocol: typeof IMPORT_PROTOCOL;
  version: typeof IMPORT_PROTOCOL_VERSION;
  type: 'REQUEST_CONFIG_IMPORT';
  requestId: string;
  timestamp: number;
  /** 未校验的原始 config，需经 sanitizeImportedConfig 清洗 */
  config: unknown;
}

/** 写入 chrome.storage.session 的待确认导入请求 */
export interface PendingImport {
  requestId: string;
  sourceOrigin: string;
  receivedAt: number;
  expiresAt: number;
  /** 确认窗口 id，用于判断旧 pending 的窗口是否仍存活 */
  windowId?: number;
  config: ImportedConfig;
}

export type ImportErrorCode =
  | 'INVALID_MESSAGE'
  | 'INVALID_REQUEST_ID'
  | 'REQUEST_EXPIRED'
  | 'INVALID_CONFIG'
  | 'INVALID_FIELD'
  | 'EMPTY_CONFIG'
  | 'IMPORT_BUSY'
  | 'UNKNOWN_ERROR';

export class ImportError extends Error {
  constructor(
    public code: ImportErrorCode,
    message?: string,
    options?: ErrorOptions
  ) {
    super(message ?? code, options);
    this.name = 'ImportError';
  }
}

// ============================================================================
// 通用校验辅助
// ============================================================================

export function sanitizeImportedConfig(input: unknown): ImportedConfig {
  try {
    return sanitizeConfig(input);
  } catch (err) {
    if (err instanceof ConfigError) throw new ImportError(err.code, err.message, { cause: err });
    throw err;
  }
}

// ============================================================================
// 协议请求校验
// ============================================================================

export function isHttpOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** 校验 postMessage 信封；不校验 config 内容（那是 sanitizeImportedConfig 的职责） */
export function validateImportRequest(
  input: unknown,
  now: number = Date.now()
): ConfigImportRequest {
  if (!isPlainObject(input)) throw new ImportError('INVALID_MESSAGE', 'message must be an object');
  if (input.protocol !== IMPORT_PROTOCOL || input.version !== IMPORT_PROTOCOL_VERSION) {
    throw new ImportError('INVALID_MESSAGE', 'unsupported protocol or version');
  }
  if (input.type !== 'REQUEST_CONFIG_IMPORT') {
    throw new ImportError('INVALID_MESSAGE', 'unsupported message type');
  }
  if (
    typeof input.requestId !== 'string' ||
    input.requestId.length === 0 ||
    input.requestId.length > 128
  ) {
    throw new ImportError('INVALID_REQUEST_ID', 'requestId must be a non-empty string');
  }
  if (
    typeof input.timestamp !== 'number' ||
    !Number.isFinite(input.timestamp) ||
    Math.abs(now - input.timestamp) > IMPORT_REQUEST_MAX_AGE_MS
  ) {
    throw new ImportError('REQUEST_EXPIRED', 'timestamp outside allowed window');
  }
  return input as unknown as ConfigImportRequest;
}

/**
 * 是否应拒绝新的导入请求（BUSY）。
 * 仅当旧 pending 未过期且其确认窗口仍存活时拒绝；
 * 窗口已被用户直接关闭的 pending 允许被覆盖，避免 TTL 内无法再发起导入。
 */
export function shouldBlockImport(
  pending: PendingImport | null | undefined,
  now: number,
  windowAlive: boolean
): boolean {
  return !!pending && pending.expiresAt > now && windowAlive;
}

// ============================================================================
// 确认页展示辅助
// ============================================================================

/** 敏感路径：预览时掩码，且绝不展示旧值 */
const SENSITIVE_PATHS = new Set(['server.secret', 'server.headers']);

export interface ImportPreviewRow {
  /** 点分字段路径，如 server.base */
  path: string;
  value: unknown;
  sensitive: boolean;
}

const SECTION_ORDER = ['server', 'crawl', 'debug', 'platforms', 'retry', 'ui', 'storage'] as const;

/** 把清洗后的 ImportedConfig 展平成预览行（section 固定顺序，section 内按字段名排序），供确认页逐行展示 */
export function flattenImportedConfig(config: ImportedConfig): ImportPreviewRow[] {
  const rows: ImportPreviewRow[] = [];
  for (const section of SECTION_ORDER) {
    const value = config[section];
    if (!isPlainObject(value)) continue;
    const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
    for (const [key, leaf] of entries) {
      if (leaf === undefined) continue;
      rows.push({
        path: `${section}.${key}`,
        value: leaf,
        sensitive: SENSITIVE_PATHS.has(`${section}.${key}`),
      });
    }
  }
  return rows;
}

/** 按点分路径从 Config 中取值（用于展示当前值） */
export function getConfigValueByPath(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (!isPlainObject(acc)) return undefined;
    return acc[key];
  }, source);
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 8) return '••••••••';
  return `${value.slice(0, 4)}••••••••${value.slice(-4)}`;
}

// ============================================================================
// pending 存储（chrome.storage.session）
// ============================================================================

const pendingImportItem = storage.defineItem<PendingImport | null>(
  'session:pendingExternalConfigImport',
  { fallback: null }
);

export async function getPendingImport(): Promise<PendingImport | null> {
  return pendingImportItem.getValue();
}

export async function setPendingImport(pending: PendingImport): Promise<void> {
  await sendMessage({ type: 'SET_PENDING_IMPORT', payload: { pending } });
}

export async function clearPendingImport(): Promise<void> {
  await sendMessage({ type: 'CLEAR_PENDING_IMPORT' });
}
