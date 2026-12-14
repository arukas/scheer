/**
 * ShadowShop 商品抓取器
 *
 * ShadowShop 基于 Vue Storefront，商品数据以 `window.__INITIAL_STATE__`
 * 的形式注入页面。本抓取器优先读取页面全局对象，其次从 <script> 标签
 * 中反序列化该对象，最后转换为通用 Product。
 */

import {
  toStringOrUndefined,
  parseJsonSafely,
  optionValueLookup,
  convertObjectOptions,
  scanBalanced,
  normalizeSrc,
  toNumberOrUndefined,
  gramsFromWeight,
  defaultVariant,
  buildProduct,
} from './helpers';
import type {
  CreateProductPayload,
  Product,
  ProductImage,
  ProductVariant,
  VariantOption,
} from '../schema';
import { extractHandle } from '../platform';
import { createLogger } from '../logger';
import { formatPrice, formatCompareAtPrice } from '../price';

const log = createLogger('shared/extractors/shadowshop');

type RawObject = Record<string, unknown>;

function joinImageUrl(baseUrl: string | undefined, path: string): string {
  if (!baseUrl) return normalizeSrc(path);
  const base = baseUrl.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalizedPath}`;
}

/**
 * 从 script 标签文本中提取 window.__INITIAL_STATE__ 的 JSON 内容。
 * 由于 JSON 体积可能很大，这里先定位赋值语句，再按平衡括号原则
 * 取出完整对象（Vue Storefront 通常直接序列化一个根对象）。
 */
function extractInitialStateFromScript(text: string): unknown {
  const marker = 'window.__INITIAL_STATE__';
  const idx = text.indexOf(marker);
  if (idx < 0) return undefined;

  // 跳过 marker 和赋值符号
  let cursor = idx + marker.length;
  const end = text.length;
  while (cursor < end && /\s|=/.test(text[cursor])) cursor++;
  if (cursor >= end || text[cursor] !== '{') return undefined;

  const jsonText = scanBalanced(text, cursor);
  return jsonText ? parseJsonSafely(jsonText) : undefined;
}

function readInitialStateFromWindow(): unknown {
  const win = typeof window !== 'undefined' ? (window as unknown as RawObject) : undefined;
  return win?.__INITIAL_STATE__;
}

function readInitialStateFromDoc(doc: Document): unknown {
  const scripts = doc.querySelectorAll('script');
  for (const script of scripts) {
    const text = script.textContent ?? '';
    const state = extractInitialStateFromScript(text);
    if (state !== undefined) return state;
  }
  return undefined;
}

function getInitialState(doc?: Document): RawObject {
  const fromWindow = readInitialStateFromWindow();
  if (fromWindow && typeof fromWindow === 'object') {
    log.debug('从 window.__INITIAL_STATE__ 读取到数据');
    return fromWindow as RawObject;
  }

  if (doc) {
    const fromDoc = readInitialStateFromDoc(doc);
    if (fromDoc && typeof fromDoc === 'object') {
      log.debug('从 <script> 标签解析到 window.__INITIAL_STATE__');
      return fromDoc as RawObject;
    }
  }

  throw new Error('页面未找到 window.__INITIAL_STATE__');
}

function getImageBaseUrl(state: RawObject): string | undefined {
  const config = (state.config ?? {}) as RawObject;
  const images = (config.images ?? {}) as RawObject;
  return toStringOrUndefined(images.baseUrl);
}

function convertImages(mediaGallery: RawObject[], baseUrl: string | undefined): ProductImage[] {
  if (!Array.isArray(mediaGallery)) return [];

  const result: ProductImage[] = [];
  for (let idx = 0; idx < mediaGallery.length; idx++) {
    const item = mediaGallery[idx];
    if (!item || typeof item !== 'object') continue;

    const rawPath = toStringOrUndefined(item.image ?? item.src ?? item.baseSrc);
    if (!rawPath) continue;

    const src = joinImageUrl(baseUrl, rawPath);
    const type = toStringOrUndefined(item.typ ?? item.type) ?? 'image';

    result.push({
      source_image_id: item.vid != null ? String(item.vid) : String(idx + 1),
      position: typeof item.pos === 'number' ? item.pos : idx + 1,
      src,
      alt: toStringOrUndefined(item.lab ?? item.alt),
      type: type === 'video' ? 'video' : 'image',
    });
  }
  return result;
}

function convertTags(tags: unknown, categories: unknown): string[] | undefined {
  const result = new Set<string>();

  if (Array.isArray(tags)) {
    tags.forEach((t) => result.add(String(t)));
  } else if (typeof tags === 'string') {
    tags
      .trim()
      .split(',')
      .map((t) => t.trim())
      .forEach((t) => {
        if (t) result.add(t);
      });
  }

  if (Array.isArray(categories)) {
    categories.forEach((cat) => {
      if (cat && typeof cat === 'object') {
        const name = toStringOrUndefined((cat as RawObject).name);
        if (name) result.add(name);
      }
    });
  }

  return result.size > 0 ? Array.from(result) : undefined;
}

function buildVariantOptions(
  child: RawObject,
  configurableOptions: RawObject[],
  lookups: ReturnType<typeof optionValueLookup>[]
): VariantOption[] {
  return configurableOptions.map((opt, idx) => {
    const attributeCode = toStringOrUndefined(opt.attribute_code) ?? '';
    const optionName = String(opt.label ?? opt.name ?? attributeCode);
    const rawValue = attributeCode ? child[attributeCode] : undefined;
    const valueIndex = typeof rawValue === 'number' ? rawValue : undefined;
    const fallback = toStringOrUndefined(child.name);
    const value =
      (valueIndex === undefined
        ? undefined
        : toStringOrUndefined(lookups[idx](valueIndex)?.label)) ??
      fallback ??
      '';

    return { name: optionName, value };
  });
}

function convertVariants(
  configurableChildren: RawObject[],
  configurableOptions: RawObject[]
): ProductVariant[] {
  if (!Array.isArray(configurableChildren)) return [];

  const lookups = configurableOptions.map((opt) =>
    optionValueLookup(opt.values, 'value_index', configurableChildren.length)
  );
  return configurableChildren.map((child, idx) => {
    const price = formatPrice(child.final_price ?? child.special_price ?? child.price);

    return {
      source_variant_id: toStringOrUndefined(child.id),
      position: idx + 1,
      title: String(child.name ?? `Variant ${idx + 1}`),
      price,
      compare_at_price: formatCompareAtPrice(child.original_price, price),
      sku: toStringOrUndefined(child.sku),
      barcode: toStringOrUndefined(child.barcode),
      options: buildVariantOptions(child, configurableOptions, lookups),
      grams: gramsFromWeight(child.weight, child.weight_unit),
      weight: toNumberOrUndefined(child.weight) ?? null,
      weight_unit: toStringOrUndefined(child.weight_unit),
    };
  });
}

function convertProduct(raw: RawObject, state: RawObject, url: string): Product {
  const baseUrl = getImageBaseUrl(state);
  const configurableOptions = Array.isArray(raw.configurable_options)
    ? (raw.configurable_options as RawObject[])
    : [];
  const productOptions = convertObjectOptions(configurableOptions, 'label');
  const images = convertImages((raw.media_gallery ?? []) as RawObject[], baseUrl);
  let variants = convertVariants(
    (raw.configurable_children ?? []) as RawObject[],
    configurableOptions
  );

  if (variants.length === 0) {
    variants = [
      defaultVariant(raw, raw.final_price ?? raw.special_price ?? raw.price, raw.original_price),
    ];
  }

  const vendor = toStringOrUndefined(raw.vendor);
  const productType = toStringOrUndefined(raw.productType ?? raw.type_id);

  return buildProduct(productOptions, variants, images, {
    title: String(raw.name ?? raw.title ?? ''),
    handle: toStringOrUndefined(raw.slug) ?? extractHandle(url).handle ?? undefined,
    description_html: toStringOrUndefined(raw.description),
    vendor: vendor || undefined,
    product_type: productType || undefined,
    tags: convertTags(raw.tags, raw.category),
  });
}

export async function extractShadowshopProduct(
  url: string,
  doc?: Document
): Promise<CreateProductPayload> {
  const state = getInitialState(doc);
  const productState = (state.product ?? {}) as RawObject;
  const current = (productState.current ?? {}) as RawObject;

  if (!current.id && !current.name) {
    throw new Error('window.__INITIAL_STATE__ 中未找到商品数据');
  }

  return {
    platform: 'shadowshop',
    source_url: url,
    source_product_id: toStringOrUndefined(current.id),
    product: convertProduct(current, state, url),
  };
}
