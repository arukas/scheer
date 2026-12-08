/**
 * Shopify 商品抓取器
 *
 * 通过 `/products/<handle>.json` 取结构化数据，转换为通用 Product。
 */

import { toStringOrUndefined, normalizeSrc, convertTags, buildVariantOptions } from './helpers';
import type {
  CreateProductPayload,
  Product,
  ProductImage,
  ProductOption,
  ProductVariant,
} from '../schema';
import { extractHandle } from '../platform';
import { fetchProductJson } from '../fetch';
import { formatPrice, formatCompareAtPrice } from '../price';

type RawObject = Record<string, unknown>;

async function fetchShopifyProductJson(url: string): Promise<unknown> {
  const { handle } = extractHandle(url);
  if (!handle) {
    throw new Error('当前页面暂时无法支持，待后续支持（无法从 URL 提取商品 handle）');
  }

  const apiUrl = new URL(`/products/${handle}.json`, url).toString();
  return fetchProductJson(apiUrl);
}

function convertOptions(options: RawObject[]): ProductOption[] {
  if (!Array.isArray(options)) return [];
  return options.map((opt, idx) => ({
    name: String(opt.name ?? ''),
    position: Number(opt.position ?? idx + 1),
    values: Array.isArray(opt.values) ? opt.values.map(String) : [],
  }));
}

function convertImages(images: RawObject[]): ProductImage[] {
  if (!Array.isArray(images)) return [];
  return images.map((img, idx) => ({
    source_image_id: img.id != null ? String(img.id) : undefined,
    position: Number(img.position ?? idx + 1),
    src: normalizeSrc(String(img.src ?? '')),
    alt: toStringOrUndefined(img.alt),
    type: 'image' as const,
  }));
}

function convertVariants(
  variants: RawObject[],
  images: ProductImage[],
  productOptions: ProductOption[]
): ProductVariant[] {
  if (!Array.isArray(variants)) return [];
  return variants.map((v, idx) => {
    const sku = toStringOrUndefined(v.sku);
    const imageId = v.image_id != null ? String(v.image_id) : undefined;
    const sourceImageId =
      imageId && images.some((img) => img.source_image_id === imageId) ? imageId : undefined;

    return {
      source_variant_id: v.id != null ? String(v.id) : undefined,
      position: Number(v.position ?? idx + 1),
      title: String(v.title ?? ''),
      price: formatPrice(v.price),
      compare_at_price: formatCompareAtPrice(v.compare_at_price, formatPrice(v.price)),
      sku,
      barcode: toStringOrUndefined(v.barcode),
      options: buildVariantOptions(v, productOptions),
      source_image_id: sourceImageId,
      grams: Number(v.grams ?? 0),
      weight: v.weight != null ? Number(v.weight) : null,
      weight_unit: toStringOrUndefined(v.weight_unit),
    };
  });
}

function convertProduct(raw: RawObject): Product {
  const images = convertImages((raw.images ?? []) as RawObject[]);
  const productOptions = convertOptions((raw.options ?? []) as RawObject[]);
  return {
    title: String(raw.title ?? ''),
    handle: toStringOrUndefined(raw.handle),
    description_html: toStringOrUndefined(raw.body_html),
    vendor: toStringOrUndefined(raw.vendor),
    product_type: toStringOrUndefined(raw.product_type),
    tags: convertTags(raw.tags),
    options: productOptions,
    published_scope: toStringOrUndefined(raw.published_scope),
    variants: convertVariants((raw.variants ?? []) as RawObject[], images, productOptions),
    images,
  };
}

export async function extractShopifyProduct(url: string): Promise<CreateProductPayload> {
  const data = (await fetchShopifyProductJson(url)) as Record<string, unknown>;
  const rawProduct = data.product as Record<string, unknown>;
  if (!rawProduct) throw new Error('Shopify API 返回格式异常');

  return {
    platform: 'shopify',
    source_url: url,
    source_product_id: rawProduct.id != null ? String(rawProduct.id) : undefined,
    product: convertProduct(rawProduct),
  };
}
