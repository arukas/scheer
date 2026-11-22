/**
 * Scheer 共享类型定义
 *
 * 本文件按 docs/design.md §6 与 docs/debug-logging-design.md 定义：
 * - 商品 / 变体 / 图片结构（用于创建商品请求）
 * - 用户配置（Config）
 * - 本地历史（HistoryItem）
 * - Debug 日志相关类型
 */

// ============================================================================
// 基础辅助类型
// ============================================================================

/** 支持的平台内部 key（与 docs/design.md §7.3 对齐） */
export const PLATFORM_KEYS = [
  'shopify',
  'newshop',
  'shopbase',
  'shopline',
  'xshoppy',
  'shoplazza',
  'tiktok',
  'wordpress',
  'shadowshop',
  'amazon',
  'alibaba1688',
  'myshopage',
] as const;

export type PlatformKey = (typeof PLATFORM_KEYS)[number];

/** 提交给后端时使用的平台代码（newshop 在后端可能对应 wshop） */
export type PlatformCode = PlatformKey | 'wshop';

// ============================================================================
// 商品相关类型（v1 商品采集，评论等待 v2）
// ============================================================================

/** 图片对象，对应后端 images 表 */
export interface ProductImage {
  /** 平台原始 image id，仅用于日志 / variant 映射 */
  source_image_id?: string;
  /** 与 product_id 唯一的 position */
  position: number;
  /** 图片 URL，必须补全 https: */
  src: string;
  alt?: string;
  /** 媒体类型：image 或 video */
  type?: 'image' | 'video';
}

/** 变体上的具体选项值 */
export interface VariantOption {
  /** 规格维度名称，如 "Farbe" */
  name: string;
  /** 该变体在此维度上的取值，如 "Schwarz" */
  value: string;
}

/** 变体对象，对应后端 variants 表 */
export interface ProductVariant {
  /** 平台原始 variant id，仅用于日志 / 排查 */
  source_variant_id?: string;
  /** 与 product_id 唯一的 position */
  position: number;
  title: string;
  /** decimal(8,2) 字符串 */
  price: string;
  compare_at_price?: string;
  sku?: string;
  barcode?: string;
  /** 该变体在所有规格维度上的取值 */
  options: VariantOption[];
  /** 关联 images[].source_image_id */
  source_image_id?: string;
  grams: number;
  weight?: number | null;
  weight_unit?: string | null;
}

/** 商品规格维度定义 */
export interface ProductOption {
  name: string;
  position: number;
  values: string[];
}

/** 商品对象，对应后端 products 表 */
export interface Product {
  title: string;
  handle?: string;
  description_html?: string;
  vendor?: string;
  product_type?: string;
  tags?: string[];
  options?: ProductOption[];
  published_scope?: string;
  variants: ProductVariant[];
  images: ProductImage[];
}

/** 创建商品请求体（docs/design.md §6.1） */
export interface CreateProductPayload {
  platform: PlatformCode;
  source_url: string;
  source_product_id?: string;
  product: Product;
}

/** 创建商品成功响应 */
export interface CreateProductSuccessResponse {
  product_id: string;
  log_id: string;
  user: { id: string; name: string };
  message?: string;
}

/** 创建商品失败响应 */
export interface CreateProductErrorResponse {
  message: string;
}

// ============================================================================
// 配置与历史
// ============================================================================

/** 远端服务配置 */
export interface ServerConfig {
  /** 后端域名，如 https://api.example.com */
  base: string;
  /** 创建商品接口；默认相对路径 /scheer/products，也支持完整 URL */
  create_product_endpoint: string;
  /** 获取当前用户信息接口；默认相对路径 /scheer/me，也支持完整 URL */
  current_user_endpoint: string;
  method?: 'POST';
  secret: string;
  /** secret 投递的 header 名，默认 Authorization */
  secret_header?: string;
  /** secret 值前缀，默认 Bearer */
  secret_prefix?: string;
  /** 自定义请求头；相同 key 会覆盖默认头 */
  headers?: Record<string, string>;
  timeout_ms?: number;
}

/** 日志级别，按 verbosity 从低到高排列 */
export const DEBUG_LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type DebugLogLevel = (typeof DEBUG_LOG_LEVELS)[number];

/** 采集行为配置（v1 固定字段，评论相关等待 v2） */
export interface CrawlConfig {
  product_mode: 'manual';
  extract_reviews: false;
  /** v2 占位，当前不采集评论。 */
  review_strategy?: 'visible';
  /** v2 占位，当前不翻页采集评论。 */
  review_max_pages?: number;
}

/** Debug 子配置 */
export interface DebugConfig {
  /** Debug 模式总开关 */
  enabled: boolean;
  /** 是否把日志持久化到 chrome.storage.local */
  persist: boolean;
  /** 本地日志最大条数，默认 500 */
  maxEntries: number;
  /** 日志留存级别：debug < info < warn < error */
  level: DebugLogLevel;
}

export const UI_LANGUAGES = ['auto', 'zh-CN', 'en', 'es'] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

/** 界面显示偏好 */
export interface UiConfig {
  /** 仅覆盖用户可见名称；内部平台代码保持不变。 */
  platform_labels?: Partial<Record<PlatformKey, string>>;
  language?: UiLanguage;
  /** 空字符串表示使用默认品牌 Scheer。 */
  brand_name?: string;
}

/** 用户配置，整体存 chrome.storage.local 的 config 键 */
export interface Config {
  server: ServerConfig;
  crawl: CrawlConfig;
  ui: UiConfig;
  debug: DebugConfig;
  /** 显式 false 禁用；无映射的旧配置全部可用。 */
  platforms?: Record<PlatformKey, boolean>;
  storage?: { keep_history_days: number; max_history_items: number };
}

/**
 * 导入场景（粘贴导入 / 外部配置导入）接受的部分配置：
 * 顶层 section 可选，嵌套 section 内部也只需给出要修改的字段。
 * platforms 为整体替换语义，需提供完整映射。
 */
export interface ImportedConfig {
  server?: Partial<ServerConfig>;
  crawl?: Partial<CrawlConfig>;
  ui?: Partial<UiConfig>;
  debug?: Partial<DebugConfig>;
  platforms?: Record<PlatformKey, boolean>;
  storage?: Partial<NonNullable<Config['storage']>>;
}

/** 默认配置 */
export const DEFAULT_CONFIG: Config = {
  server: {
    base: '',
    create_product_endpoint: '/scheer/products',
    current_user_endpoint: '/scheer/me',
    secret: '',
    timeout_ms: 30000,
  },
  crawl: {
    product_mode: 'manual',
    extract_reviews: false,
  },
  ui: {
    platform_labels: {},
    language: 'auto',
    brand_name: '',
  },
  debug: {
    enabled: false,
    persist: false,
    maxEntries: 500,
    level: 'info',
  },
  storage: {
    keep_history_days: 30,
    max_history_items: 0,
  },
};

/** 本地历史项 */
export interface HistoryItem {
  id: string;
  source_url: string;
  /** platform code，与 CreateProductPayload.platform 保持一致 */
  platform: PlatformCode;
  status: 'success' | 'failed';
  product_id?: string;
  log_id?: string;
  user?: { id: string; name: string };
  error?: { message: string };
  created_at: string;
  updated_at: string;
}

/**
 * Token 有效期状态（由当前用户信息接口响应解析并缓存在本地）
 *
 * 后端可在该接口响应中返回可选字段 `token_expires_at`（ISO 8601 字符串）；
 * 字段缺失、为 null 或无法解析时，一律视为永久有效。
 */
export interface TokenStatus {
  /** ISO 8601 过期时间；null 表示永久有效 */
  expires_at: string | null;
  /** 最近一次向后端查询该状态的时间（ISO 8601） */
  checked_at: string;
}

// ============================================================================
// Debug 日志类型
// ============================================================================

/** 单条日志条目 */
export interface DebugLogEntry {
  /** ISO 8601 时间戳 */
  timestamp: string;
  /** 日志级别 */
  level: DebugLogLevel;
  /**
   * 上下文标识，建议格式：
   * - scraper/<platform>   如 scraper/shopify
   * - background/<module>  如 background/submit
   * - popup/<module>       如 popup/ui
   * - options/<module>     如 options/config
   * - shared/<module>      如 shared/storage
   */
  context: string;
  /** 日志消息 */
  message: string;
  /** 结构化附加信息，写入前会经过脱敏处理 */
  payload?: Record<string, unknown>;
}

/** 本地存储的 Debug 日志集合，存 chrome.storage.local 的 debug_logs 键 */
export interface DebugLogs {
  /** Debug 模式总开关，与 Config.debug.enabled 保持一致 */
  enabled: boolean;
  /** 是否持久化到 storage */
  persist: boolean;
  /** 最大保留条数 */
  maxEntries: number;
  /** 日志留存级别，与 Config.debug.level 保持一致 */
  level: DebugLogLevel;
  /** 日志条目，按时间递增 */
  entries: DebugLogEntry[];
}

/** Debug 日志默认值 */
export const DEFAULT_DEBUG_LOGS: DebugLogs = {
  enabled: false,
  persist: false,
  maxEntries: 500,
  level: 'info',
  entries: [],
};

/** Logger 接口 */
export interface Logger {
  debug(message: string, payload?: unknown): Promise<void>;
  info(message: string, payload?: unknown): Promise<void>;
  warn(message: string, payload?: unknown): Promise<void>;
  error(message: string, payload?: unknown): Promise<void>;
}
