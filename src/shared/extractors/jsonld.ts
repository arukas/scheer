/**
 * 通用 JSON-LD / Schema.org Product 抓取器
 *
 * 作为 ShopLine 等平台的兜底采集方案：
 * 从页面的 `<script type="application/ld+json">` 中读取 Product 结构化数据。
 */

import type {
  CreateProductPayload,
  PlatformCode,
  Product,
  ProductImage,
  ProductVariant,
} from '../schema';
import { extractHandle } from '../platform';
import { formatPrice } from '../price';

type RawObject = Record<string, unknown>;

function isRawObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasType(node: RawObject, type: string): boolean {
  return node['@type'] === type || (Array.isArray(node['@type']) && node['@type'].includes(type));
}

function parseLdJsonScripts(doc: Document): RawObject[] {
  const result: RawObject[] = [];
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const parsed: unknown = JSON.parse(script.textContent ?? '');
      result.push(...(Array.isArray(parsed) ? parsed : [parsed]).filter(isRawObject));
    } catch {
      // 无效 JSON-LD 脚本不影响后续脚本。
    }
  }
  return result;
}

function findProductGraph(nodes: unknown[]): RawObject | null {
  for (const node of nodes) {
    if (!isRawObject(node)) continue;
    if (hasType(node, 'Product')) return node;
    if (Array.isArray(node['@graph'])) {
      const found = findProductGraph(node['@graph']);
      if (found) return found;
    }
  }
  return null;
}

function normalizeSrc(src: string): string {
  if (src.startsWith('http:') || src.startsWith('https:')) return src;
  if (src.startsWith('//')) return `https:${src}`;
  return src;
}

function toStringOrUndefined(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return String(value);
}

function extractImages(product: RawObject): ProductImage[] {
  const images: string[] = [];
  const rawImage = product.image;
  if (typeof rawImage === 'string') {
    images.push(rawImage);
  } else if (Array.isArray(rawImage)) {
    rawImage.forEach((item) => {
      if (typeof item === 'string') images.push(item);
      else if (item && typeof item === 'object' && typeof (item as RawObject).url === 'string') {
        images.push(String((item as RawObject).url));
      }
    });
  } else if (
    rawImage &&
    typeof rawImage === 'object' &&
    typeof (rawImage as RawObject).url === 'string'
  ) {
    images.push(String((rawImage as RawObject).url));
  }

  return images.map((src, idx) => ({
    position: idx + 1,
    src: normalizeSrc(src),
    type: 'image' as const,
  }));
}

function extractVariants(product: RawObject): {
  variants: ProductVariant[];
  options: { name: string; values: string[] } | null;
} {
  const offers = Array.isArray(product.offers) ? product.offers : [product.offers];
  if (offers.length === 0 || !isRawObject(offers[0])) {
    throw new Error('JSON-LD 缺少有效商品报价');
  }
  if (offers.length > 1) {
    throw new Error('JSON-LD 多个报价无法确定商品规格，暂不支持');
  }
  const offer = offers[0];
  if (hasType(offer, 'AggregateOffer')) {
    throw new Error('JSON-LD 范围报价暂不支持，请提供明确的商品单价');
  }
  const raw = offer.price;
  const price =
    typeof raw === 'number' ||
    (typeof raw === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim()))
      ? Number(raw)
      : NaN;
  if (!Number.isFinite(price) || price < 0) {
    throw new Error('JSON-LD 商品报价缺少有效单价');
  }
  const sku = toStringOrUndefined(offer.sku);
  return {
    variants: [
      {
        source_variant_id: sku,
        position: 1,
        title: 'Default Title',
        options: [{ name: 'Title', value: 'Default Title' }],
        price: formatPrice(price),
        sku,
        grams: 0,
      },
    ],
    options: { name: 'Title', values: ['Default Title'] },
  };
}

function buildProduct(product: RawObject, url: string): Product {
  const { variants, options } = extractVariants(product);
  const images = extractImages(product);

  return {
    title: String(product.name ?? ''),
    handle: extractHandle(url).handle ?? undefined,
    description_html: toStringOrUndefined(product.description),
    vendor: toStringOrUndefined((product.brand as RawObject)?.name),
    product_type: undefined,
    tags: undefined,
    options: options
      ? [
          {
            name: options.name,
            position: 1,
            values: options.values,
          },
        ]
      : undefined,
    published_scope: undefined,
    variants,
    images,
  };
}

export async function extractJsonLdProduct(
  url: string,
  platform: PlatformCode,
  doc: Document
): Promise<CreateProductPayload> {
  const nodes = parseLdJsonScripts(doc);
  const productNode = findProductGraph(nodes);
  if (!productNode) {
    throw new Error('页面未找到 schema.org Product JSON-LD');
  }

  return {
    platform,
    source_url: url,
    source_product_id:
      toStringOrUndefined(productNode.sku) ?? toStringOrUndefined(productNode.productID),
    product: buildProduct(productNode, url),
  };
}
