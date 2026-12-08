/**
 * 1688（detail.1688.com）商品抓取器
 *
 * 1. 数据入口：内联 script `window.context=(function...)(window.contextPath, { ... })`，
 *    第二个实参即注水数据（result.data.* / result.global.globalData.model.*）。
 *    该对象是 JS 字面量而非严格 JSON（含未加引号的数字键，如 {5953855396376: {...}}），
 *    采用字符串感知平衡括号扫描截取后，数字键补引号再 JSON.parse（与 Amazon twister 同思路）。
 * 2. 详情 HTML：result.data.description.fields.detailUrl 指向 itemcdn.tmall.com，
 *    响应为 `var offer_details={"content":"..."}`；该 CDN 返回 CORS *，content script 可直接 fetch。
 * 3. 价格：1688 为批发阶梯价（skuPriceScale 如 "19.90-29.90"），SKU 级取
 *    SKU 折扣价、原价，均缺失时取起订量最低的批发阶梯价。
 */

import {
  toStringOrUndefined,
  parseJsonSafely,
  normalizeSrc,
  scanBalanced,
  asObject,
  toNumberOrUndefined,
} from './helpers';
import type {
  CreateProductPayload,
  Product,
  ProductImage,
  ProductOption,
  ProductVariant,
  VariantOption,
} from '../schema';
import { extractAlibaba1688OfferIdFromUrl } from '../platform';
import { createLogger } from '../logger';
import { formatPrice } from '../price';

const log = createLogger('shared/extractors/alibaba1688');

type RawObject = Record<string, unknown>;

const CONTEXT_MARKER = 'window.context=';
const CONTEXT_ANCHOR = 'contextPath,';
const DETAIL_PREFIX_RE = /^[^=]*=\s*/;

// ============================================================================
// 基础工具
// ============================================================================

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 按路径逐层取值，任一环节缺失返回 undefined */
function getPath(obj: unknown, ...path: string[]): unknown {
  let current: unknown = obj;
  for (const key of path) {
    current = asObject(current)?.[key];
    if (current === undefined) return undefined;
  }
  return current;
}

// ============================================================================
// window.context 注水对象解析
// ============================================================================

/**
 * 从内联 script 中提取 window.context 注水对象。
 */
function readContextObject(doc: Document): RawObject {
  const scripts = doc.querySelectorAll('script');

  for (const script of Array.from(scripts)) {
    const text = script.textContent ?? '';
    const markerIdx = text.indexOf(CONTEXT_MARKER);
    if (markerIdx === -1) continue;

    const anchorIdx = text.indexOf(CONTEXT_ANCHOR, markerIdx);
    if (anchorIdx === -1) continue;

    let i = anchorIdx + CONTEXT_ANCHOR.length;
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] !== '{') continue;

    const blob = scanBalanced(text, i);
    if (!blob) {
      throw new Error('window.context 注水对象括号扫描失败');
    }

    // 匹配完整 JSON 字符串，只有字符串以外的数字键才加引号。
    const fixed = blob.replace(
      /"(?:\\.|[^"\\])*"|([{,]\s*)(\d+)(?=\s*:)/g,
      (token, prefix, digits) => (digits === undefined ? token : prefix + '"' + digits + '"')
    );
    const parsed = parseJsonSafely(fixed);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('window.context 注水对象不是有效 JSON');
    }

    log.debug('解析 window.context 注水对象成功');
    return parsed as RawObject;
  }

  throw new Error('页面未找到 window.context 注水脚本');
}

// ============================================================================
// 详情 HTML（itemcdn.tmall.com 二次请求）
// ============================================================================

/** 清洗详情 HTML：懒加载属性并入 src，协议相对 URL 补 https: */
function cleanDetailHtml(doc: Document, html: string): string {
  const container = doc.createElement('div');
  container.innerHTML = html;

  for (const img of Array.from(container.querySelectorAll('img'))) {
    const lazy =
      img.getAttribute('data-src') ??
      img.getAttribute('data-original') ??
      img.getAttribute('data-lazy-src');
    const src = img.getAttribute('src');
    if (lazy && (!src || src.startsWith('data:'))) {
      img.setAttribute('src', lazy);
    }
    img.removeAttribute('data-src');
    img.removeAttribute('data-original');
    img.removeAttribute('data-lazy-src');
  }
  for (const el of Array.from(container.querySelectorAll('[src], [href]'))) {
    for (const attr of ['src', 'href'] as const) {
      const value = el.getAttribute(attr);
      if (value?.startsWith('//')) el.setAttribute(attr, `https:${value}`);
    }
  }
  return container.innerHTML;
}

/** 拉取详情 HTML；失败不阻断整体采集，仅告警并返回 undefined */
async function fetchDescriptionHtml(
  detailUrl: string | undefined,
  doc: Document
): Promise<string | undefined> {
  if (!detailUrl) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const res = await fetch(detailUrl, { credentials: 'omit', signal: controller.signal });
    if (!res.ok) {
      log.warn('详情请求失败', { detailUrl, status: res.status });
      return undefined;
    }
    const text = await res.text();
    // 响应形如 var offer_details={"content":"..."}，剥掉赋值前缀
    const jsonText = text.replace(DETAIL_PREFIX_RE, '').replace(/;\s*$/, '');
    const parsed = asObject(parseJsonSafely(jsonText));
    const content = toStringOrUndefined(parsed?.content);
    if (!content) {
      log.warn('详情响应中未找到 content 字段', { detailUrl });
      return undefined;
    }
    return cleanDetailHtml(doc, content);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    log.warn(controller.signal.aborted ? '详情请求超时，保留基础商品信息' : '详情获取异常', {
      detailUrl,
      error,
    });
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 商品属性表（offerDetail.featureAttributes，如 品牌/货号/面料）。
 * 剔除与规格维度同名的项（如 颜色/适合身高已在 options 中，避免重复），
 * 拼在详情 HTML 前面，作为 description_html 的一部分。
 */
function buildAttributesHtml(
  offerDetail: RawObject | undefined,
  skuProps: SkuProp[]
): string | undefined {
  const skuNames = new Set(skuProps.map((p) => p.name));
  const rows: string[] = [];

  for (const raw of asArray(offerDetail?.featureAttributes)) {
    const attr = asObject(raw);
    const name = toStringOrUndefined(attr?.name)?.trim();
    if (!name || skuNames.has(name)) continue;

    let value = toStringOrUndefined(attr?.value)?.trim();
    if (!value) {
      value = asArray(attr?.values)
        .map((v) => toStringOrUndefined(v))
        .filter((v): v is string => Boolean(v))
        .join(',');
    }
    if (!value) continue;

    rows.push(`<tr><th>${escapeHtml(name)}</th><td>${escapeHtml(value)}</td></tr>`);
  }

  if (rows.length === 0) return undefined;
  return `<table><tbody>${rows.join('')}</tbody></table>`;
}

// ============================================================================
// 字段转换
// ============================================================================

/** specAttrs 形如 "粉色&gt;80cm"，需解码 HTML 实体后按 > 拆分 */
function splitSpecAttrs(specAttrs: unknown): string[] {
  const raw = toStringOrUndefined(specAttrs);
  if (!raw) return [];
  const decoded = raw.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
  return decoded.split('>').map((s) => s.trim());
}

interface SkuPropValue {
  name: string;
  imageUrl?: string;
}

interface SkuProp {
  name: string;
  values: SkuPropValue[];
}

function readSkuProps(offerDetail: RawObject | undefined): SkuProp[] {
  const result: SkuProp[] = [];
  for (const raw of asArray(offerDetail?.skuProps)) {
    const prop = asObject(raw);
    const name = toStringOrUndefined(prop?.prop);
    if (!name) continue;
    const values: SkuPropValue[] = [];
    for (const v of asArray(prop?.value)) {
      const value = asObject(v);
      const valueName = toStringOrUndefined(value?.name);
      if (!valueName) continue;
      values.push({ name: valueName, imageUrl: toStringOrUndefined(value?.imageUrl) });
    }
    result.push({ name, values });
  }
  return result;
}

function convertOptions(skuProps: SkuProp[]): ProductOption[] {
  return skuProps.map((prop, idx) => ({
    name: prop.name,
    position: idx + 1,
    values: prop.values.map((v) => v.name),
  }));
}

function convertImages(
  offerDetail: RawObject | undefined,
  data: RawObject | undefined
): ProductImage[] {
  const srcs: string[] = [];

  // 优先 imageList（主图 + SKU 图全集，主图在前；实测 = mainImageList 5 张 + 色卡图 7 张），
  // 回退 mainImageList（仅主图），再回退 gallery.offerImgList（字符串数组）
  const lists = [offerDetail?.imageList, offerDetail?.mainImageList];
  for (const list of lists) {
    for (const item of asArray(list)) {
      const src = toStringOrUndefined(asObject(item)?.fullPathImageURI);
      if (src) srcs.push(normalizeSrc(src));
    }
    if (srcs.length > 0) break;
  }
  if (srcs.length === 0) {
    for (const item of asArray(getPath(data, 'gallery', 'fields', 'offerImgList'))) {
      const src = toStringOrUndefined(item);
      if (src) srcs.push(normalizeSrc(src));
    }
  }

  // 去重保持顺序
  const seen = new Set<string>();
  return srcs
    .filter((src) => (seen.has(src) ? false : (seen.add(src), true)))
    .map((src, idx) => ({
      source_image_id: String(idx + 1),
      position: idx + 1,
      src,
      type: 'image' as const,
    }));
}

function readPrice(raw: unknown): number | undefined {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return undefined;
  const price = toNumberOrUndefined(raw);
  return price !== undefined && price >= 0 ? price : undefined;
}

function firstWholesalePrice(tradeModel: RawObject | undefined): number | undefined {
  let price: number | undefined;
  let minimum = Infinity;
  for (const row of asArray(getPath(tradeModel, 'offerPriceModel', 'currentPrices'))) {
    const tier = asObject(row);
    const amount = toNumberOrUndefined(tier?.beginAmount) ?? Infinity;
    const value = readPrice(tier?.price);
    if (value !== undefined && (price === undefined || amount < minimum)) {
      price = value;
      minimum = amount;
    }
  }
  return price;
}

function convertVariants(
  skuModel: RawObject | undefined,
  options: ProductOption[],
  skuProps: SkuProp[],
  images: ProductImage[],
  grams: number,
  weight: number | undefined,
  wholesalePrice: number | undefined
): ProductVariant[] {
  const skuInfoMap = asObject(skuModel?.skuInfoMap) ?? {};
  const entries = Object.values(skuInfoMap);

  // 第一维度（通常是颜色）色卡图：value 名 → imageUrl → images 中的 source_image_id
  const imageByValueName = new Map<string, string>();
  const firstProp = skuProps[0];
  if (firstProp) {
    for (const v of firstProp.values) {
      if (!v.imageUrl) continue;
      const matched = images.find((img) => img.src === normalizeSrc(v.imageUrl ?? ''));
      if (matched?.source_image_id) imageByValueName.set(v.name, matched.source_image_id);
    }
  }

  return entries
    .map((raw, idx): ProductVariant | null => {
      const entry = asObject(raw);
      if (!entry) return null;

      const values = splitSpecAttrs(entry.specAttrs);
      const variantOptions: VariantOption[] = options.map((opt, optIdx) => ({
        name: opt.name,
        value: values[optIdx] ?? '',
      }));

      const rawPrice = readPrice(entry.price);
      const sellPrice = readPrice(entry.discountPrice) ?? rawPrice ?? wholesalePrice;
      if (sellPrice === undefined) throw new Error('1688 SKU 缺少有效报价');
      const price = formatPrice(sellPrice);
      const compareAt =
        rawPrice !== undefined && rawPrice > Number(price) ? rawPrice.toFixed(2) : undefined;

      const skuId = toStringOrUndefined(entry.skuId);
      const specId = toStringOrUndefined(entry.specId);
      const title = values.filter((v) => v.length > 0).join(' / ') || `Variant ${idx + 1}`;

      return {
        source_variant_id: skuId ?? specId,
        position: idx + 1,
        title,
        price,
        compare_at_price: compareAt,
        sku: skuId,
        options: variantOptions,
        source_image_id: imageByValueName.get(values[0] ?? ''),
        grams,
        weight: weight ?? null,
        weight_unit: weight !== undefined ? 'kg' : null,
      };
    })
    .filter((v): v is ProductVariant => v !== null);
}

/** 无 SKU 商品兜底：取 tradeModel 当前阶梯价首档 */
function buildFallbackVariant(
  price: number | undefined,
  grams: number,
  weight: number | undefined
): ProductVariant {
  if (price === undefined) throw new Error('1688 商品缺少有效报价');

  return {
    position: 1,
    title: 'Default Title',
    price: formatPrice(price),
    options: [{ name: 'Title', value: 'Default Title' }],
    grams,
    weight: weight ?? null,
    weight_unit: weight !== undefined ? 'kg' : null,
  };
}

// ============================================================================
// 主入口
// ============================================================================

export async function extractAlibaba1688Product(
  url: string,
  doc: Document
): Promise<CreateProductPayload> {
  const context = readContextObject(doc);

  const data = asObject(getPath(context, 'result', 'data'));
  const model = asObject(getPath(context, 'result', 'global', 'globalData', 'model'));
  const offerDetail = asObject(model?.offerDetail);

  const title = toStringOrUndefined(offerDetail?.subject);
  if (!title) {
    throw new Error('window.context 中未找到商品标题（offerDetail.subject）');
  }

  const offerId =
    extractAlibaba1688OfferIdFromUrl(url) ?? toStringOrUndefined(offerDetail?.offerId);

  // 件重：productPackInfo.unitWeight 单位为 kg（0.100 → 100g）
  const unitWeight = toNumberOrUndefined(getPath(data, 'productPackInfo', 'fields', 'unitWeight'));
  const grams = unitWeight !== undefined ? Math.round(unitWeight * 1000) : 0;

  const skuProps = readSkuProps(offerDetail);
  const options = convertOptions(skuProps);
  const images = convertImages(offerDetail, data);

  const skuModel = asObject(getPath(data, 'Root', 'fields', 'dataJson', 'skuModel'));
  const tradeModel = asObject(model?.tradeModel);
  const wholesalePrice = firstWholesalePrice(tradeModel);
  let variants = convertVariants(
    skuModel,
    options,
    skuProps,
    images,
    grams,
    unitWeight,
    wholesalePrice
  );
  if (variants.length === 0) {
    const price =
      wholesalePrice ?? readPrice(tradeModel?.minPrice) ?? readPrice(tradeModel?.maxPrice);
    variants = [buildFallbackVariant(price, grams, unitWeight)];
  }

  const detailUrl = toStringOrUndefined(getPath(data, 'description', 'fields', 'detailUrl'));
  const detailHtml = await fetchDescriptionHtml(detailUrl, doc);
  const attributesHtml = buildAttributesHtml(offerDetail, skuProps);
  const descriptionHtml = [attributesHtml, detailHtml].filter(Boolean).join('') || undefined;

  const vendor = toStringOrUndefined(
    getPath(data, 'productTitle', 'fields', 'shopInfo', 'companyName')
  );
  const productType = toStringOrUndefined(offerDetail?.leafCategoryName);

  const product: Product = {
    title,
    description_html: descriptionHtml,
    vendor: vendor || undefined,
    product_type: productType || undefined,
    options,
    variants,
    images,
  };

  return {
    platform: 'alibaba1688',
    source_url: url,
    source_product_id: offerId,
    product,
  };
}
