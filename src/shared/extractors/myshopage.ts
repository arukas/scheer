/**
 * MyShopage 商品抓取器
 *
 * MyShopage 站点基于 Nuxt 2 SSR，商品数据以
 * `window.__NUXT__=(function(a,b,…){…}(…))` 的形式内联在页面 script 中。
 * content script 运行在 isolated world，读不到页面全局变量，因此这里只取
 * script 文本，用受限的字面量解析器还原返回值——不执行页面脚本，也不使用
 * eval / new Function。
 */

import { toStringOrUndefined, normalizeSrc } from './helpers';
import type {
  CreateProductPayload,
  PlatformCode,
  Product,
  ProductImage,
  ProductOption,
  ProductVariant,
  VariantOption,
} from '../schema';
import { extractHandle } from '../platform';
import { createLogger } from '../logger';
import { formatPrice, formatCompareAtPrice } from '../price';

const log = createLogger('shared/extractors/myshopage');

const PAYLOAD_MARKER = 'window.__NUXT__';

type RawObject = Record<string, unknown>;

function isRawObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toNumberOrUndefined(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function toTrimmedString(value: unknown): string | undefined {
  const text = toStringOrUndefined(value);
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  return trimmed === '' ? undefined : trimmed;
}

// ============================================================================
// Nuxt 2 payload 解析（只支持序列化数据用到的 JS 字面量子集）
// ============================================================================

class LiteralParser {
  private index: number;

  constructor(
    private readonly text: string,
    start = 0,
    private readonly resolve?: (name: string) => unknown
  ) {
    this.index = start;
  }

  atEnd(): boolean {
    return this.index >= this.text.length;
  }

  peek(): string {
    return this.text[this.index] ?? '';
  }

  skip(): void {
    this.index++;
  }

  skipWhitespace(): void {
    while (this.index < this.text.length && /\s/.test(this.text[this.index])) this.index++;
  }

  expect(char: string): void {
    this.skipWhitespace();
    if (this.text[this.index] !== char) {
      throw new Error(`__NUXT__ 数据格式异常：期望 ${char}，实际为 ${this.preview()}`);
    }
    this.index++;
  }

  parseValue(): unknown {
    this.skipWhitespace();
    const char = this.text[this.index];

    if (char === '{') return this.parseObject();
    if (char === '[') return this.parseArray();
    if (char === '"' || char === "'") return this.parseString();
    if (char === '!') {
      this.index++;
      return !this.parseValue();
    }
    if (
      char === '-' ||
      (char >= '0' && char <= '9') ||
      (char === '.' && /[0-9]/.test(this.text[this.index + 1] ?? ''))
    ) {
      return this.parseNumber();
    }
    return this.parseIdentifier();
  }

  private preview(): string {
    return JSON.stringify(this.text.slice(this.index, this.index + 20));
  }

  private parseIdentifier(): unknown {
    const match = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(this.text.slice(this.index));
    if (!match) throw new Error(`__NUXT__ 数据格式异常：无法识别 ${this.preview()}`);
    this.index += match[0].length;

    switch (match[0]) {
      case 'true':
        return true;
      case 'false':
        return false;
      case 'null':
        return null;
      case 'undefined':
        return undefined;
      case 'void':
        this.parseValue();
        return undefined;
      default:
        return this.resolve?.(match[0]);
    }
  }

  private parseNumber(): number {
    const match = /^-?(?:0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(
      this.text.slice(this.index)
    );
    if (!match) throw new Error(`__NUXT__ 数据格式异常：无法识别数字 ${this.preview()}`);
    this.index += match[0].length;
    return Number(match[0]);
  }

  private parseString(): string {
    const quote = this.text[this.index];
    this.index++;
    let out = '';

    while (this.index < this.text.length) {
      const char = this.text[this.index++];
      if (char === quote) return out;
      if (char !== '\\') {
        out += char;
        continue;
      }

      const escape = this.text[this.index++];
      switch (escape) {
        case 'n':
          out += '\n';
          break;
        case 'r':
          out += '\r';
          break;
        case 't':
          out += '\t';
          break;
        case 'b':
          out += '\b';
          break;
        case 'f':
          out += '\f';
          break;
        case 'v':
          out += '\v';
          break;
        case '0':
          out += '\0';
          break;
        case 'u': {
          if (this.text[this.index] === '{') {
            const end = this.text.indexOf('}', this.index);
            if (end < 0) throw new Error('__NUXT__ 数据格式异常：\\u{…} 未闭合');
            const codePoint = Number.parseInt(this.text.slice(this.index + 1, end), 16);
            if (!Number.isFinite(codePoint)) {
              throw new Error('__NUXT__ 数据格式异常：\\u{…} 非法');
            }
            out += String.fromCodePoint(codePoint);
            this.index = end + 1;
          } else {
            const codeUnit = Number.parseInt(this.text.slice(this.index, this.index + 4), 16);
            if (!Number.isFinite(codeUnit)) {
              throw new Error('__NUXT__ 数据格式异常：\\uXXXX 非法');
            }
            out += String.fromCharCode(codeUnit);
            this.index += 4;
          }
          break;
        }
        case 'x': {
          const codeUnit = Number.parseInt(this.text.slice(this.index, this.index + 2), 16);
          if (!Number.isFinite(codeUnit)) throw new Error('__NUXT__ 数据格式异常：\\xXX 非法');
          out += String.fromCharCode(codeUnit);
          this.index += 2;
          break;
        }
        default:
          out += escape;
      }
    }

    throw new Error('__NUXT__ 数据格式异常：字符串未闭合');
  }

  parseObject(): RawObject {
    this.expect('{');
    const object: RawObject = {};

    for (;;) {
      this.skipWhitespace();
      if (this.peek() === '}') {
        this.index++;
        return object;
      }

      let key: string;
      if (this.peek() === '"' || this.peek() === "'") {
        key = this.parseString();
      } else {
        const match = /^(?:[A-Za-z_$][A-Za-z0-9_$]*|\d+)/.exec(this.text.slice(this.index));
        if (!match) throw new Error(`__NUXT__ 数据格式异常：非法键名 ${this.preview()}`);
        key = match[0];
        this.index += match[0].length;
      }

      this.skipWhitespace();
      if (this.peek() === ':') {
        this.index++;
        object[key] = this.parseValue();
      } else {
        // ES6 简写属性
        object[key] = key;
      }

      this.skipWhitespace();
      if (this.peek() === ',') {
        this.index++;
        continue;
      }
      if (this.peek() === '}') {
        this.index++;
        return object;
      }
      throw new Error(`__NUXT__ 数据格式异常：对象分隔符错误 ${this.preview()}`);
    }
  }

  private parseArray(): unknown[] {
    this.expect('[');
    const array: unknown[] = [];

    for (;;) {
      this.skipWhitespace();
      if (this.peek() === ']') {
        this.index++;
        return array;
      }
      if (this.peek() === ',') {
        array.push(undefined);
        this.index++;
        continue;
      }

      array.push(this.parseValue());
      this.skipWhitespace();
      if (this.peek() === ',') {
        this.index++;
        continue;
      }
      if (this.peek() === ']') {
        this.index++;
        return array;
      }
      throw new Error(`__NUXT__ 数据格式异常：数组分隔符错误 ${this.preview()}`);
    }
  }
}

/** 从 start 处的 `{` 找到配对的 `}`，跳过字符串内容 */
function findMatchingBrace(text: string, start: number): number {
  let depth = 0;
  let index = start;

  while (index < text.length) {
    const char = text[index];

    if (char === '"' || char === "'" || char === '`') {
      const quote = char;
      index++;
      while (index < text.length) {
        if (text[index] === '\\') {
          index += 2;
          continue;
        }
        if (text[index] === quote) break;
        index++;
      }
      index++;
      continue;
    }

    if (char === '{') {
      depth++;
    } else if (char === '}') {
      depth--;
      if (depth === 0) return index;
    }
    index++;
  }

  return -1;
}

/** 解析 `window.__NUXT__=(function(a,b,…){…}(…))` 的返回值 */
function parseNuxtPayload(scriptText: string): RawObject {
  const markerAt = scriptText.indexOf(PAYLOAD_MARKER);
  if (markerAt < 0) throw new Error('页面未找到 window.__NUXT__ 数据');
  const code = scriptText.slice(markerAt + PAYLOAD_MARKER.length);

  let cursor = 0;
  while (cursor < code.length && /\s/.test(code[cursor])) cursor++;
  if (code[cursor] !== '=') throw new Error('页面 __NUXT__ 格式不受支持');
  cursor++;
  while (cursor < code.length && /\s/.test(code[cursor])) cursor++;

  // 少数站点直接序列化为对象字面量，不包函数
  if (code[cursor] === '{') return new LiteralParser(code, cursor).parseObject();

  if (code[cursor] !== '(') throw new Error('页面 __NUXT__ 格式不受支持');
  cursor++;
  while (cursor < code.length && /\s/.test(code[cursor])) cursor++;
  if (!code.startsWith('function', cursor))
    throw new Error('页面 __NUXT__ 不是 Nuxt 2 函数式 payload');
  cursor += 'function'.length;
  while (cursor < code.length && /\s/.test(code[cursor])) cursor++;

  const paramsStart = code.indexOf('(', cursor);
  const paramsEnd = code.indexOf(')', paramsStart);
  if (paramsStart < 0 || paramsEnd < 0) throw new Error('页面 __NUXT__ 参数列表不完整');
  const params = code
    .slice(paramsStart + 1, paramsEnd)
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

  const bodyStart = code.indexOf('{', paramsEnd);
  if (bodyStart < 0) throw new Error('页面 __NUXT__ 函数体缺失');
  const returnMatch = /return\s*\{/.exec(code.slice(bodyStart));
  if (!returnMatch) throw new Error('页面 __NUXT__ 中未找到 return 对象');
  const objectStart = bodyStart + returnMatch.index + returnMatch[0].length - 1;
  const objectEnd = findMatchingBrace(code, objectStart);
  if (objectEnd < 0) throw new Error('页面 __NUXT__ return 对象括号不匹配');

  const argsParser = new LiteralParser(code, objectEnd + 1);
  argsParser.expect('}');
  argsParser.expect('(');
  const args: unknown[] = [];

  for (;;) {
    argsParser.skipWhitespace();
    if (argsParser.peek() === ')') {
      argsParser.skip();
      break;
    }
    args.push(argsParser.parseValue());
    argsParser.skipWhitespace();
    if (argsParser.peek() === ',') {
      argsParser.skip();
      continue;
    }
    if (argsParser.peek() === ')') {
      argsParser.skip();
      break;
    }
    throw new Error('页面 __NUXT__ 调用参数格式异常');
  }

  if (params.length !== args.length) {
    log.debug('__NUXT__ 参数与实参数量不一致', { params: params.length, args: args.length });
  }

  const variables = new Map<string, unknown>();
  params.forEach((name, index) => variables.set(name, args[index]));

  return new LiteralParser(code, objectStart, (name) => variables.get(name)).parseObject();
}

function readNuxtPayload(doc?: Document): RawObject {
  if (!doc) throw new Error('页面未找到 window.__NUXT__ 数据');

  for (const script of Array.from(doc.querySelectorAll('script'))) {
    const text = script.textContent ?? '';
    if (text.includes(PAYLOAD_MARKER)) return parseNuxtPayload(text);
  }

  throw new Error('页面未找到 window.__NUXT__ 数据');
}

function findProductInfo(payload: RawObject): RawObject {
  const data = payload.data;
  if (Array.isArray(data)) {
    for (const entry of data) {
      if (!isRawObject(entry)) continue;
      const info = entry.info;
      if (isRawObject(info) && (info.productId != null || toTrimmedString(info.name))) {
        return info;
      }
    }
  }

  throw new Error('页面 __NUXT__ 中未找到商品数据');
}

// ============================================================================
// 原始字段 → 通用 Product
// ============================================================================

function convertOptions(rawOptions: unknown): ProductOption[] {
  if (!Array.isArray(rawOptions)) return [];

  return rawOptions.map((item, index) => {
    const option = isRawObject(item) ? item : {};
    const values = Array.isArray(option.values)
      ? option.values
          .map((value) =>
            isRawObject(value)
              ? toTrimmedString(value.name ?? value.title ?? value.value)
              : toTrimmedString(value)
          )
          .filter((value): value is string => value !== undefined)
      : [];

    return {
      name: toTrimmedString(option.name) ?? `Option ${index + 1}`,
      position: index + 1,
      values,
    };
  });
}

function buildVariantOptions(combine: RawObject, options: ProductOption[]): VariantOption[] {
  return options.map((option, index) => ({
    name: option.name,
    value: toStringOrUndefined(combine[`option${index + 1}`]) ?? '',
  }));
}

function imageTypeFromExt(ext: string | undefined): 'image' | 'video' {
  const normalized = ext?.toLowerCase() ?? '';
  return ['mp4', 'mov', 'webm', 'm4v'].includes(normalized) ? 'video' : 'image';
}

interface ImageRefs {
  byItemId: Map<string, string>;
  byUrl: Map<string, string>;
}

function convertImages(info: RawObject): { images: ProductImage[]; refs: ImageRefs } {
  const refs: ImageRefs = { byItemId: new Map(), byUrl: new Map() };
  const collection = isRawObject(info.imgCollection) ? info.imgCollection : {};
  const items = Array.isArray(collection.items) ? collection.items : [];

  const sorted = items
    .map((item, index) => ({ item, index }))
    .filter((entry): entry is { item: RawObject; index: number } => isRawObject(entry.item))
    .sort((a, b) => {
      const sortA = toNumberOrUndefined(a.item.sortOrder) ?? a.index;
      const sortB = toNumberOrUndefined(b.item.sortOrder) ?? b.index;
      return sortA - sortB || a.index - b.index;
    });

  const images: ProductImage[] = [];

  for (const { item } of sorted) {
    const file = isRawObject(item.file) ? item.file : undefined;
    const src = toTrimmedString(file?.url) ?? toTrimmedString(item.link);
    if (!src) continue;

    const sourceId = toTrimmedString(item.itemId) ?? String(images.length + 1);
    images.push({
      source_image_id: sourceId,
      position: images.length + 1,
      src: normalizeSrc(src),
      alt: toTrimmedString(item.title),
      type: imageTypeFromExt(toTrimmedString(file?.ext)),
    });
    refs.byItemId.set(sourceId, sourceId);
    refs.byUrl.set(normalizeSrc(src), sourceId);
  }

  if (images.length === 0 && isRawObject(info.file)) {
    const src = toTrimmedString(info.file.url);
    if (src) {
      images.push({
        source_image_id: '1',
        position: 1,
        src: normalizeSrc(src),
        type: imageTypeFromExt(toTrimmedString(info.file.ext)),
      });
    }
  }

  return { images, refs };
}

function resolveVariantImageId(combine: RawObject, refs: ImageRefs): string | undefined {
  const collItemId = toTrimmedString(combine.collItemId);
  if (collItemId && refs.byItemId.has(collItemId)) return collItemId;

  const images = Array.isArray(combine.images) ? combine.images : [];
  for (const item of images) {
    if (!isRawObject(item)) continue;
    const file = isRawObject(item.file) ? item.file : undefined;
    const src = toTrimmedString(file?.url) ?? toTrimmedString(item.url);
    if (!src) continue;
    const matched = refs.byUrl.get(normalizeSrc(src));
    if (matched) return matched;
  }

  return undefined;
}

/** MyShopage 未暴露重量单位，按平台惯例视 `weight` 为克 */
function gramsFromWeight(weight: unknown): number {
  const grams = toNumberOrUndefined(weight);
  if (grams === undefined || grams <= 0) return 0;
  return Math.round(grams);
}

function defaultVariant(info: RawObject, options: ProductOption[]): ProductVariant {
  const price = formatPrice(info.price ?? info.minPrice);
  return {
    position: 1,
    title: 'Default Title',
    price,
    compare_at_price: formatCompareAtPrice(info.marketPrice ?? info.minMarketPrice, price),
    sku: toTrimmedString(info.sku),
    options:
      options.length > 0
        ? options.map((option) => ({ name: option.name, value: '' }))
        : [{ name: 'Title', value: 'Default Title' }],
    grams: gramsFromWeight(info.weight),
    weight: toNumberOrUndefined(info.weight) ?? null,
    weight_unit: 'g',
  };
}

function convertVariants(
  info: RawObject,
  options: ProductOption[],
  refs: ImageRefs
): ProductVariant[] {
  const combines = Array.isArray(info.combines) ? info.combines.filter(isRawObject) : [];
  const active = combines.filter((combine) => {
    const status = toTrimmedString(combine.status);
    return !status || status === 'ACTIVE';
  });
  const usable = active.length > 0 ? active : combines;

  if (usable.length === 0) return [defaultVariant(info, options)];

  return usable.map((combine, index) => {
    const price = formatPrice(combine.price ?? info.price ?? info.minPrice);
    const weight = toNumberOrUndefined(combine.weight);
    // 单规格商品没有变体级原价时，回退到商品级 marketPrice
    const marketPrice = combine.marketPrice ?? (usable.length === 1 ? info.marketPrice : undefined);

    return {
      source_variant_id: toTrimmedString(combine.combineId),
      position: index + 1,
      title: toTrimmedString(combine.title) ?? `Variant ${index + 1}`,
      price,
      compare_at_price: formatCompareAtPrice(marketPrice, price),
      sku: toTrimmedString(combine.sku),
      options: buildVariantOptions(combine, options),
      source_image_id: resolveVariantImageId(combine, refs),
      grams: gramsFromWeight(weight),
      weight: weight ?? null,
      weight_unit: 'g',
    };
  });
}

function convertTags(rawTags: unknown): string[] | undefined {
  if (!Array.isArray(rawTags)) return undefined;

  const tags = rawTags
    .map((tag) => (isRawObject(tag) ? toTrimmedString(tag.name) : toTrimmedString(tag)))
    .filter((tag): tag is string => tag !== undefined);

  return tags.length > 0 ? tags : undefined;
}

function convertVendor(brand: unknown): string | undefined {
  if (isRawObject(brand)) return toTrimmedString(brand.name);
  return toTrimmedString(brand);
}

function convertProductType(categories: unknown): string | undefined {
  if (!Array.isArray(categories)) return undefined;

  for (const category of categories) {
    const name = isRawObject(category) ? toTrimmedString(category.name) : toTrimmedString(category);
    if (name) return name;
  }
  return undefined;
}

/** 描述 HTML 清洗：懒加载属性并入 src，协议相对 URL 补 https: */
function cleanDescriptionHtml(doc: Document | undefined, html: string): string {
  if (!doc) return html;

  const container = doc.createElement('div');
  container.innerHTML = html;

  for (const img of Array.from(container.querySelectorAll('img'))) {
    const lazy =
      img.getAttribute('data-original') ??
      img.getAttribute('data-src') ??
      img.getAttribute('data-lazy-src');
    const src = img.getAttribute('src');
    if (lazy && (!src || src.startsWith('data:'))) img.setAttribute('src', lazy);
    for (const attr of ['data-original', 'data-src', 'data-lazy-src'] as const) {
      img.removeAttribute(attr);
    }
  }

  for (const element of Array.from(container.querySelectorAll('[src], [href]'))) {
    for (const attr of ['src', 'href'] as const) {
      const value = element.getAttribute(attr);
      if (value?.startsWith('//')) element.setAttribute(attr, `https:${value}`);
    }
  }

  return container.innerHTML;
}

function convertProduct(info: RawObject, doc: Document | undefined, url: string): Product {
  const options = convertOptions(info.options);
  const { images, refs } = convertImages(info);
  const variants = convertVariants(info, options, refs);

  if (variants.length === 1 && options.length === 0) {
    variants[0].options = [{ name: 'Title', value: 'Default Title' }];
  }

  const title = toTrimmedString(info.name) ?? toTrimmedString(info.metaTitle);
  if (!title) throw new Error('商品数据中未找到 title');

  const description = toTrimmedString(info.description) ?? toTrimmedString(info.mobileDescription);

  return {
    title,
    handle: toTrimmedString(info.handle) ?? extractHandle(url).handle ?? undefined,
    description_html: description ? cleanDescriptionHtml(doc, description) : undefined,
    vendor: convertVendor(info.brand),
    product_type: convertProductType(info.categories),
    tags: convertTags(info.tags),
    options,
    published_scope: undefined,
    variants,
    images,
  };
}

export function extractMyShopageProduct(url: string, doc: Document): CreateProductPayload {
  const payload = readNuxtPayload(doc);
  const info = findProductInfo(payload);
  const platform: PlatformCode = 'myshopage';

  log.debug('从 window.__NUXT__ 读取到商品数据', { productId: info.productId });

  return {
    platform,
    source_url: url,
    source_product_id: toTrimmedString(info.productId),
    product: convertProduct(info, doc, url),
  };
}
