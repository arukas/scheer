/**
 * ShopLazza 商品抓取器
 *
 * 1. 从 <script id="product-json" data-id="..."> 读取商品 ID。
 * 2. 请求 /api/product/list?ids[]=ID&limit=1&page=1 取商品数据。
 * 3. 转换为通用 Product。
 */

import {
  toStringOrUndefined,
  normalizeSrc,
  convertTags,
  toNumberOrUndefined,
  gramsFromWeight,
  buildVariantOptions,
  asObject,
} from './helpers';
import type {
  CreateProductPayload,
  Product,
  ProductImage,
  ProductOption,
  ProductVariant,
} from '../schema';
import { isPlainObject } from '../config';
import { extractHandle } from '../platform';
import { fetchProductJson } from '../fetch';
import { createLogger } from '../logger';
import { formatPrice, formatCompareAtPrice } from '../price';

const log = createLogger('shared/extractors/shoplazza');

type RawObject = Record<string, unknown>;

function extractProductIdFromDoc(doc?: Document): string {
  if (!doc) {
    throw new Error('页面未找到 <script id="product-json">');
  }

  const script = doc.querySelector('script#product-json');
  if (!script) {
    throw new Error('页面未找到 <script id="product-json">');
  }

  const dataId = script.getAttribute('data-id');
  if (!dataId) {
    throw new Error('<script id="product-json"> 缺少 data-id 属性');
  }

  return dataId;
}

async function fetchShoplazzaProduct(url: string, resourceId: string): Promise<unknown> {
  const apiUrl = new URL('/api/product/list', url);
  apiUrl.searchParams.append('ids[]', resourceId);
  apiUrl.searchParams.set('limit', '1');
  apiUrl.searchParams.set('page', '1');

  log.debug('请求 ShopLazza 商品 API', { url: apiUrl.toString() });

  return fetchProductJson(apiUrl.toString(), {
    headers: { Accept: 'application/json' },
  });
}

function findRequestedProduct(response: unknown, id: string): RawObject | undefined {
  const data = asObject(response)?.data;
  const nested = asObject(data) ?? {};
  const named = [nested.products, nested.list].filter(Array.isArray);
  const lists = Array.isArray(data)
    ? [data]
    : named.length
      ? named
      : Object.values(nested).filter(Array.isArray);
  const products = lists
    .flat()
    .filter(isPlainObject)
    .filter((product) => product.id != null || product.title || product.name);
  const exact = products.find((product) => toStringOrUndefined(product.id) === id);
  if (exact) return exact;
  // 旧响应可能省略 ID，只有一个具名商品时才能按请求归属。
  if (products.length === 1 && products[0].id == null) return products[0];
}

function convertOptions(options: RawObject[]): ProductOption[] {
  if (!Array.isArray(options)) return [];
  return options.map((opt, idx) => ({
    name: String(opt.name ?? `Option ${idx + 1}`),
    position: idx + 1,
    values: Array.isArray(opt.values) ? opt.values.map(String) : [],
  }));
}

function convertImages(rawImages: unknown[]): ProductImage[] {
  if (!Array.isArray(rawImages)) return [];

  const result: ProductImage[] = [];
  for (let idx = 0; idx < rawImages.length; idx++) {
    const item = rawImages[idx];
    if (!item || typeof item !== 'object') continue;
    const img = item as RawObject;
    const src = toStringOrUndefined(img.src ?? img.url ?? img.image);
    if (!src) continue;

    result.push({
      source_image_id: img.id != null ? String(img.id) : String(idx + 1),
      position: idx + 1,
      src: normalizeSrc(src),
      alt: toStringOrUndefined(img.alt),
      type: img.type === 'video' ? ('video' as const) : ('image' as const),
    });
  }
  return result;
}

function convertVariants(variants: RawObject[], productOptions: ProductOption[]): ProductVariant[] {
  if (!Array.isArray(variants)) return [];

  return variants.map((v, idx) => {
    const price = formatPrice(v.price);
    return {
      source_variant_id: v.id != null ? String(v.id) : undefined,
      position: idx + 1,
      title: String(v.title ?? `Variant ${idx + 1}`),
      price,
      compare_at_price: formatCompareAtPrice(v.compare_at_price, price),
      sku: toStringOrUndefined(v.sku),
      barcode: toStringOrUndefined(v.barcode),
      options: buildVariantOptions(v, productOptions),
      grams: gramsFromWeight(v.weight, v.weight_unit),
      weight: toNumberOrUndefined(v.weight) ?? null,
      weight_unit: toStringOrUndefined(v.weight_unit),
    };
  });
}

function convertProduct(raw: RawObject, url: string): Product {
  const productOptions = convertOptions((raw.options ?? []) as RawObject[]);
  const images = convertImages((raw.images ?? []) as unknown[]);
  let variants = convertVariants((raw.variants ?? []) as RawObject[], productOptions);

  // 无变体时兜底
  if (variants.length === 0) {
    const price = formatPrice(raw.price);
    variants = [
      {
        position: 1,
        title: 'Default Title',
        price,
        compare_at_price: formatCompareAtPrice(raw.compare_at_price, price),
        sku: toStringOrUndefined(raw.sku),
        barcode: toStringOrUndefined(raw.barcode),
        options: [{ name: 'Title', value: 'Default Title' }],
        grams: gramsFromWeight(raw.weight, raw.weight_unit),
        weight: toNumberOrUndefined(raw.weight) ?? null,
        weight_unit: toStringOrUndefined(raw.weight_unit),
      },
    ];
  }

  // 单 variant 且无有效 option 时强制 Default Title
  if (variants.length === 1 && variants[0].options.length === 0) {
    variants[0].options = [{ name: 'Title', value: 'Default Title' }];
  }

  return {
    title: String(raw.title ?? raw.name ?? ''),
    handle: toStringOrUndefined(raw.handle) ?? extractHandle(url).handle ?? undefined,
    description_html: toStringOrUndefined(raw.description ?? raw.body_html),
    vendor: toStringOrUndefined(raw.vendor) || undefined,
    product_type: toStringOrUndefined(raw.product_type ?? raw.type),
    tags: convertTags(raw.tags),
    options: productOptions,
    published_scope: undefined,
    variants,
    images,
  };
}

export async function extractShoplazzaProduct(
  url: string,
  doc?: Document
): Promise<CreateProductPayload> {
  const productId = extractProductIdFromDoc(doc);
  const data = await fetchShoplazzaProduct(url, productId);

  const rawProduct = findRequestedProduct(data, productId);
  if (!rawProduct) throw new Error('ShopLazza API 未返回商品数据');

  return {
    platform: 'shoplazza',
    source_url: url,
    source_product_id: toStringOrUndefined(rawProduct.id) ?? productId,
    product: convertProduct(rawProduct, url),
  };
}
