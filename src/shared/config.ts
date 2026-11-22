import { DEFAULT_CONFIG, DEBUG_LOG_LEVELS, PLATFORM_KEYS, UI_LANGUAGES } from './schema';
import type { Config, ServerConfig, ImportedConfig, DebugLogLevel, PlatformKey } from './schema';

export function isAbsoluteUrl(url: string): boolean {
  return /^([a-z][a-z0-9+.-]*:)?\/\//i.test(url.trim());
}

/** 保留 base 的路径前缀；完整 endpoint 直接使用。 */
export function resolveEndpoint(base: string, endpoint: string): string {
  const path = endpoint.trim();
  if (!path) return '';
  if (isAbsoluteUrl(path)) return path;
  const prefix = base.trim().replace(/\/+$/g, '');
  if (!prefix) return path;
  return `${prefix}${path.startsWith('/') ? '' : '/'}${path}`;
}

export function getServerTargets(server: ServerConfig): [string, string] {
  return [
    resolveEndpoint(server.base, server.create_product_endpoint),
    resolveEndpoint(server.base, server.current_user_endpoint),
  ];
}

export function requestOriginsChanged(current: ServerConfig, next: ServerConfig): boolean {
  const origin = (target: string) => {
    try {
      return new URL(target).origin;
    } catch {
      return null;
    }
  };
  const previous = getServerTargets(current).map(origin);
  return getServerTargets(next).some((target, i) => origin(target) !== previous[i]);
}

export class ConfigError extends Error {
  constructor(
    public code: 'INVALID_CONFIG' | 'INVALID_FIELD' | 'EMPTY_CONFIG',
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'ConfigError';
  }
}

function validateHeader(name: string, value: string): void {
  try {
    new Headers({ [name]: value });
  } catch {
    fail('server.headers: invalid header name or value');
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new ConfigError('INVALID_FIELD', message);
}

function asString(value: unknown, field: string, maxLen: number, allowEmpty: boolean): string {
  if (typeof value !== 'string') fail(`${field}: expected string`);
  if (value.length > maxLen) fail(`${field}: exceeds max length ${maxLen}`);
  if (!allowEmpty && value.trim() === '') fail(`${field}: must not be empty`);
  return value;
}

function asBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail(`${field}: expected boolean`);
  return value;
}

function asInt(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) fail(`${field}: expected integer`);
  if (value < min || value > max) fail(`${field}: out of range [${min}, ${max}]`);
  return value;
}

function asLiteral<T extends string | boolean>(
  value: unknown,
  field: string,
  allowed: readonly T[]
): T {
  if (!allowed.includes(value as T)) fail(`${field}: expected ${allowed.join(' | ')}`);
  return value as T;
}

function isLocalHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** 校验为 https URL；localhost/127.0.0.1 允许 http（本地开发后端场景） */
function asSecureUrl(value: unknown, field: string, maxLen = 2048): string {
  const raw = asString(value, field, maxLen, false);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail(`${field}: invalid URL`);
  }
  const allowed =
    url.protocol === 'https:' || (url.protocol === 'http:' && isLocalHostname(url.hostname));
  if (!allowed) fail(`${field}: only https URLs are allowed (http allowed on localhost)`);
  return raw;
}

/** 接口地址：相对路径（/ 开头）或完整 URL */
function asEndpoint(value: unknown, field: string): string {
  const raw = asString(value, field, 512, false);
  if (raw.trim().startsWith('//') || raw.includes('\\'))
    fail(`${field}: protocol-relative URLs are not allowed`);
  if (raw.trim().startsWith('/')) return raw;
  return asSecureUrl(raw, field, 512);
}

// ============================================================================
// config 字段白名单清洗
// ============================================================================
//
// 规则与 options 页"粘贴导入"一致：白名单之外的字段直接丢弃；
// 白名单之内但值非法时抛 ConfigError（调用方可获得具体字段错误）。

type CrawlConfig = Config['crawl'];
type UiConfig = Config['ui'];
type DebugConfig = Config['debug'];

function sanitizeServer(
  input: Record<string, unknown>,
  allowUnconfigured = false
): Partial<ServerConfig> {
  const out: Partial<ServerConfig> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    switch (key) {
      case 'base':
        out.base = allowUnconfigured && value === '' ? '' : asSecureUrl(value, 'server.base');
        break;
      case 'create_product_endpoint':
        out.create_product_endpoint =
          allowUnconfigured && value === ''
            ? ''
            : asEndpoint(value, 'server.create_product_endpoint');
        break;
      case 'current_user_endpoint':
        out.current_user_endpoint =
          allowUnconfigured && value === ''
            ? ''
            : asEndpoint(value, 'server.current_user_endpoint');
        break;
      case 'method':
        out.method = asLiteral(value, 'server.method', ['POST'] as const);
        break;
      case 'secret':
        // 不允许通过导入清空密钥；不想修改时应省略该字段
        out.secret = asString(value, 'server.secret', 4096, allowUnconfigured);
        break;
      case 'secret_header':
        out.secret_header = asString(value, 'server.secret_header', 128, false);
        validateHeader(out.secret_header, 'placeholder');
        break;
      case 'secret_prefix':
        // 允许空字符串：不需要前缀的场景
        out.secret_prefix = asString(value, 'server.secret_prefix', 64, true);
        break;
      case 'headers': {
        if (!isPlainObject(value)) fail('server.headers: expected object');
        const entries = Object.entries(value);
        if (entries.length > 20) fail('server.headers: too many entries (max 20)');
        const headers: Record<string, string> = {};
        for (const [hKey, hValue] of entries) {
          if (!hKey || hKey.length > 128) fail('server.headers: invalid header name');
          headers[hKey] = asString(hValue, `server.headers.${hKey}`, 1024, true);
          validateHeader(hKey, headers[hKey]);
        }
        out.headers = headers;
        break;
      }
      case 'timeout_ms':
        out.timeout_ms = asInt(value, 'server.timeout_ms', 1000, 120000);
        break;
      default:
        // 未知字段丢弃
        break;
    }
  }
  return out;
}

function sanitizeCrawl(input: Record<string, unknown>): Partial<CrawlConfig> {
  const out: Partial<CrawlConfig> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    switch (key) {
      case 'product_mode':
        out.product_mode = asLiteral(value, 'crawl.product_mode', ['manual'] as const);
        break;
      case 'extract_reviews':
        out.extract_reviews = asLiteral(value, 'crawl.extract_reviews', [false] as const);
        break;
      case 'review_strategy':
        out.review_strategy = asLiteral(value, 'crawl.review_strategy', ['visible'] as const);
        break;
      case 'review_max_pages':
        out.review_max_pages = asInt(value, 'crawl.review_max_pages', 1, 100);
        break;
      default:
        break;
    }
  }
  return out;
}

function sanitizeUi(input: Record<string, unknown>): Partial<UiConfig> {
  const out: Partial<UiConfig> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    switch (key) {
      case 'language':
        out.language = asLiteral(value, 'ui.language', UI_LANGUAGES);
        break;
      case 'brand_name':
        out.brand_name = asString(value, 'ui.brand_name', 40, true).trim();
        break;
      case 'platform_labels': {
        if (!isPlainObject(value)) fail('ui.platform_labels: expected object');
        const labels: Partial<Record<PlatformKey, string>> = {};
        for (const [platform, label] of Object.entries(value)) {
          if (!(PLATFORM_KEYS as readonly string[]).includes(platform)) continue;
          labels[platform as PlatformKey] = asString(
            label,
            `ui.platform_labels.${platform}`,
            40,
            true
          ).trim();
        }
        if (Object.keys(labels).length > 0) out.platform_labels = labels;
        break;
      }
      default:
        break;
    }
  }
  return out;
}

function sanitizeDebug(input: Record<string, unknown>): Partial<DebugConfig> {
  const out: Partial<DebugConfig> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    switch (key) {
      case 'enabled':
        out.enabled = asBoolean(value, 'debug.enabled');
        break;
      case 'persist':
        out.persist = asBoolean(value, 'debug.persist');
        break;
      case 'maxEntries':
        // 与 options 页一致的取值范围
        out.maxEntries = asInt(value, 'debug.maxEntries', 50, 5000);
        break;
      case 'level':
        out.level = asLiteral(value, 'debug.level', DEBUG_LOG_LEVELS) as DebugLogLevel;
        break;
      default:
        break;
    }
  }
  return out;
}

function sanitizePlatforms(input: Record<string, unknown>): Partial<Record<PlatformKey, boolean>> {
  const out: Partial<Record<PlatformKey, boolean>> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (!(PLATFORM_KEYS as readonly string[]).includes(key)) continue; // 未知平台 key 丢弃
    out[key as PlatformKey] = asBoolean(value, `platforms.${key}`);
  }
  if (PLATFORM_KEYS.some((key) => !(key in out)))
    fail('platforms: expected a complete platform map');
  return out;
}

function sanitizeStorage(input: Record<string, unknown>): Partial<NonNullable<Config['storage']>> {
  const out: Partial<NonNullable<Config['storage']>> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    switch (key) {
      case 'keep_history_days':
        out.keep_history_days = asInt(value, 'storage.keep_history_days', 0, 3650);
        break;
      case 'max_history_items':
        out.max_history_items = asInt(value, 'storage.max_history_items', 0, 10000);
        break;
      default:
        break;
    }
  }
  return out;
}

function pickSection(
  input: Record<string, unknown>,
  key: string,
  sanitize: (section: Record<string, unknown>) => Record<string, unknown>
): Record<string, unknown> | undefined {
  const raw = input[key];
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) throw new ConfigError('INVALID_CONFIG', `${key} must be an object`);
  const cleaned = sanitize(raw);
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/**
 * 按白名单清洗外部提交的配置。返回可安全交给 mergeImportedConfig 的 ImportedConfig。
 * 白名单外字段丢弃；白名单内非法值抛 INVALID_FIELD；无有效字段抛 EMPTY_CONFIG。
 */
function sanitizeConfig(input: unknown, allowUnconfigured: boolean): ImportedConfig {
  if (!isPlainObject(input)) {
    throw new ConfigError('INVALID_CONFIG', 'config must be a plain object');
  }

  const out: ImportedConfig = {};

  const server = pickSection(input, 'server', (section) =>
    sanitizeServer(section, allowUnconfigured)
  );
  if (server) out.server = server as Partial<ServerConfig>;

  const crawl = pickSection(input, 'crawl', sanitizeCrawl);
  if (crawl) out.crawl = crawl as Partial<CrawlConfig>;

  // 旧版本曾把 ui 当作退役字段忽略，null 需继续按无配置处理。
  if (input.ui !== null) {
    const ui = pickSection(input, 'ui', sanitizeUi);
    if (ui) out.ui = ui as Partial<UiConfig>;
  }

  const debug = pickSection(input, 'debug', sanitizeDebug);
  if (debug) out.debug = debug as Partial<DebugConfig>;

  const platforms = pickSection(input, 'platforms', sanitizePlatforms);
  if (platforms) out.platforms = platforms as Record<PlatformKey, boolean>;

  const storageSection = pickSection(input, 'storage', sanitizeStorage);
  if (storageSection) out.storage = storageSection as ImportedConfig['storage'];

  if (!allowUnconfigured && Object.keys(out).length === 0) {
    throw new ConfigError('EMPTY_CONFIG', 'no importable config fields');
  }
  return out;
}

/**
 * 把存储的配置与默认值做兜底合并，确保嵌套字段不缺省。
 */
export function mergeWithDefaultConfig(stored: Config): Config {
  // 旧存储可能只有部分平台开关；新增/缺失平台保持可用，外部导入仍须完整映射。
  const platforms = stored.platforms
    ? Object.fromEntries(PLATFORM_KEYS.map((key) => [key, stored.platforms?.[key] ?? true]))
    : undefined;
  const supported = sanitizeConfig({ ...stored, platforms }, true);
  return {
    ...DEFAULT_CONFIG,
    ...supported,
    server: { ...DEFAULT_CONFIG.server, ...supported.server },
    crawl: { ...DEFAULT_CONFIG.crawl, ...supported.crawl },
    ui: {
      ...DEFAULT_CONFIG.ui,
      ...supported.ui,
      platform_labels: {
        ...DEFAULT_CONFIG.ui.platform_labels,
        ...supported.ui?.platform_labels,
      },
    },
    debug: { ...DEFAULT_CONFIG.debug, ...supported.debug },
    storage: { ...DEFAULT_CONFIG.storage!, ...supported.storage },
  };
}

function mergeOptionalNested<T extends object>(
  current: T | undefined,
  imported: Partial<T> | undefined
): T | undefined {
  if (!imported) return current;
  return { ...(current ?? ({} as T)), ...imported } as T;
}

/**
 * 把粘贴导入的配置合并到当前配置之上。
 * imported 提供的字段覆盖 current，未提供的字段保持 current 的值。
 * 最后用默认值兜底，防止导入的嵌套对象缺字段。
 */
export function mergeImportedConfig(current: Config, imported: ImportedConfig): Config {
  const merged: Config = {
    ...current,
    ...imported,
    server: { ...current.server, ...imported.server },
    crawl: { ...current.crawl, ...imported.crawl },
    ui: {
      ...current.ui,
      ...imported.ui,
      platform_labels: {
        ...current.ui?.platform_labels,
        ...imported.ui?.platform_labels,
      },
    },
    debug: { ...current.debug, ...imported.debug },
    platforms: imported.platforms ?? current.platforms,
    storage: mergeOptionalNested(current.storage, imported.storage),
  };
  const next = mergeWithDefaultConfig(merged);
  if (requestOriginsChanged(current.server, next.server)) {
    if (current.server.secret.trim() && imported.server?.secret === undefined) {
      throw new Error('请求 origin 改变时必须显式导入 server.secret，不能继承旧密钥');
    }
    // 换收件方时不继承可能包含额外凭据的自定义头。
    next.server.headers = imported.server?.headers;
  }
  return next;
}

export function sanitizeImportedConfig(input: unknown): ImportedConfig {
  if (typeof input === 'string') return parseImportedConfigText(input);
  return sanitizeConfig(input, false);
}

const MAX_IMPORT_TEXT_LENGTH = 65_536;

export function parseImportedConfigText(text: string): ImportedConfig {
  if (text.length > MAX_IMPORT_TEXT_LENGTH) {
    throw new ConfigError(
      'INVALID_CONFIG',
      `config text exceeds max length ${MAX_IMPORT_TEXT_LENGTH}`
    );
  }

  let parsed: unknown;
  try {
    const trimmed = text.trim();
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const bytes = Uint8Array.from(atob(trimmed.replace(/\s/g, '')), (char) => char.charCodeAt(0));
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }
  } catch (err) {
    throw new ConfigError('INVALID_CONFIG', 'config must be JSON text or Base64-encoded JSON', {
      cause: err,
    });
  }
  return sanitizeConfig(parsed, false);
}

/** 正式保存允许未配置后端；非空地址仍需合法。 */
export function validateConfig(input: unknown, current: Config = DEFAULT_CONFIG): Config {
  const config = mergeImportedConfig(current, sanitizeConfig(input, true));
  for (const target of getServerTargets(config.server)) {
    if (target && (config.server.base || isAbsoluteUrl(target)))
      asSecureUrl(target, 'server.endpoint');
  }
  return config;
}

/** 网络边界必须同时有合法的两个最终目标和有效密钥。 */
export function validateServerReady(input: unknown): ServerConfig {
  const server = validateConfig({ server: input }).server;
  if (!server.secret.trim()) throw new Error('后端密钥未配置');
  const prefix = server.secret_prefix?.trim() ?? 'Bearer';
  validateHeader(
    server.secret_header?.trim() || 'Authorization',
    prefix ? `${prefix} ${server.secret}` : server.secret
  );
  for (const target of getServerTargets(server)) asSecureUrl(target, 'server.endpoint');
  return server;
}

/** 仅用于内部比较，包含凭据，不得记录或导出。 */
export function serverConfigKey(server: ServerConfig): string {
  return JSON.stringify([
    getServerTargets(server),
    server.secret,
    server.secret_header?.trim().toLowerCase() || 'authorization',
    server.secret_prefix?.trim() ?? 'Bearer',
    Object.entries(server.headers ?? {})
      .map(([key, value]) => [key.toLowerCase(), value])
      .sort(([a], [b]) => a.localeCompare(b)),
  ]);
}
