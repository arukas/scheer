/**
 * ShopLazza 商品抓取器
 *
 * 1. 从 <script id="product-json" data-id="..."> 读取商品 ID。
 * 2. 请求 /api/product/list?ids[]=ID&limit=1&page=1 取商品数据。
 * 3. 转换为通用 Product。
 */

import {
  toStringOrUndefined,
  convertTags,
  convertProductImages,
  convertWeightedVariants,
  buildVariantOptions,
  asObject,
  buildProduct,
} from './helpers';
import type { CreateProductPayload, Product, ProductOption } from '../schema';
import { isPlainObject } from '../config';
import { extractHandle } from '../platform';
import { fetchProductJson } from '../fetch';
import { createLogger } from '../logger';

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

function convertProduct(raw: RawObject, url: string): Product {
  const productOptions = convertOptions((raw.options ?? []) as RawObject[]);
  const images = convertProductImages(raw.images);
  const variants = convertWeightedVariants(raw, (v) => buildVariantOptions(v, productOptions));

  return buildProduct(productOptions, variants, images, {
    title: String(raw.title ?? raw.name ?? ''),
    handle: toStringOrUndefined(raw.handle) ?? extractHandle(url).handle ?? undefined,
    description_html: toStringOrUndefined(raw.description ?? raw.body_html),
    vendor: toStringOrUndefined(raw.vendor) || undefined,
    product_type: toStringOrUndefined(raw.product_type ?? raw.type),
    tags: convertTags(raw.tags),
  });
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
