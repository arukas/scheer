/**
 * ShopBase 商品抓取器
 *
 * 1. 从 <script id="__INITIAL_STATE__" type="application/json"> 读取 JSON。
 * 2. 取 state.product.product 作为商品原始数据。
 * 3. 转换为通用 Product。
 */

import {
  toStringOrUndefined,
  parseJsonSafely,
  optionValueLookup,
  convertObjectOptions,
  toNumberOrUndefined,
  convertProductImages,
  convertWeightedVariants,
  buildProduct,
} from './helpers';
import type { CreateProductPayload, Product, ProductOption, VariantOption } from '../schema';
import { extractHandle } from '../platform';
import { createLogger } from '../logger';

const log = createLogger('shared/extractors/shopbase');

type RawObject = Record<string, unknown>;

function readInitialState(doc?: Document): RawObject {
  if (!doc) {
    throw new Error('页面未找到 <script id="__INITIAL_STATE__">');
  }

  const script = doc.querySelector('script#__INITIAL_STATE__');
  if (!script) {
    throw new Error('页面未找到 <script id="__INITIAL_STATE__">');
  }

  const text = script.textContent ?? '';
  const state = parseJsonSafely(text);
  if (!state || typeof state !== 'object') {
    throw new Error('<script id="__INITIAL_STATE__"> 内容不是有效 JSON');
  }

  log.debug('从 <script id="__INITIAL_STATE__"> 读取到数据');
  return state as RawObject;
}

function getRawProduct(state: RawObject): RawObject {
  const productState = (state.product ?? {}) as RawObject;
  if (!('product' in productState)) {
    throw new Error('__INITIAL_STATE__ 中未找到 product.product');
  }

  const rawProduct = productState.product;
  if (!rawProduct || typeof rawProduct !== 'object') {
    throw new Error('__INITIAL_STATE__ 中未找到 product.product');
  }

  const product = rawProduct as RawObject;
  if (!product.id && !product.title) {
    throw new Error('__INITIAL_STATE__.product.product 中未找到有效商品数据');
  }

  return product;
}

function convertTags(tags: unknown): string[] | undefined {
  if (typeof tags === 'string') {
    return tags
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
  }
  if (Array.isArray(tags)) return tags.map(String);
  return undefined;
}

function buildVariantOptions(
  variant: RawObject,
  options: ProductOption[],
  lookups: ReturnType<typeof optionValueLookup>[]
): VariantOption[] {
  const optionKeys = ['option1', 'option2', 'option3'] as const;

  return options.map((opt, idx) => {
    const valueId = toNumberOrUndefined(variant[optionKeys[idx]]);
    const value = valueId && valueId > 0 ? String(lookups[idx](valueId)?.name ?? '') : '';
    return { name: opt.name, value };
  });
}

function convertProduct(raw: RawObject, url: string): Product {
  const rawOptions = Array.isArray(raw.options) ? (raw.options as RawObject[]) : [];
  const options = convertObjectOptions(rawOptions, 'name');
  const images = convertProductImages(raw.images, raw.image);
  const count = Array.isArray(raw.variants) ? raw.variants.length : 0;
  const lookups = rawOptions.map((opt) => optionValueLookup(opt.values, 'id', count));
  const variants = convertWeightedVariants(
    raw,
    (v) => buildVariantOptions(v, options, lookups),
    'g'
  );

  const vendor = toStringOrUndefined(raw.vendor);
  const productType = toStringOrUndefined(raw.product_type);

  return buildProduct(options, variants, images, {
    title: String(raw.title ?? raw.name ?? ''),
    handle: toStringOrUndefined(raw.handle) ?? extractHandle(url).handle ?? undefined,
    description_html: toStringOrUndefined(raw.description),
    vendor: vendor || undefined,
    product_type: productType || undefined,
    tags: convertTags(raw.tags),
  });
}

export function extractShopbaseProduct(url: string, doc: Document): CreateProductPayload {
  const state = readInitialState(doc);
  const rawProduct = getRawProduct(state);

  return {
    platform: 'shopbase',
    source_url: url,
    source_product_id: toStringOrUndefined(rawProduct.id),
    product: convertProduct(rawProduct, url),
  };
}
