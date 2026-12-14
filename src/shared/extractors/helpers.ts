import { formatPrice, formatCompareAtPrice } from '../price';
import type {
  Product,
  ProductImage,
  ProductOption,
  ProductVariant,
  VariantOption,
} from '../schema';

type RawObject = Record<string, unknown>;

export function toStringOrUndefined(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return String(value);
}

export function parseJsonSafely(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function optionValueLookup(raw: unknown, key: 'id' | 'value_index', variants: number) {
  const values: RawObject[] = Array.isArray(raw) ? raw : [];
  // 少量查询直接扫描，避免为单个变体构建整个索引。
  if (variants <= 4) {
    return key === 'id'
      ? (id: number) => values.find((v) => v && typeof v === 'object' && v.id === id)
      : (id: number) => values.find((v) => v && typeof v === 'object' && v.value_index === id);
  }
  const index = new Map<number, RawObject>();
  for (const value of values) {
    if (!value || typeof value !== 'object') continue;
    const id = value[key];
    // 保留 find 的严格相等和首次匹配语义（包括首项缺少名称的情况）。
    if (typeof id === 'number' && !Number.isNaN(id) && !index.has(id)) index.set(id, value);
  }
  return (id: number) => index.get(id);
}

export function normalizeSrc(src: string): string {
  if (src.startsWith('http:') || src.startsWith('https:')) return src;
  if (src.startsWith('//')) return `https:${src}`;
  return src;
}

/**
 * 字符串感知的平衡括号扫描。
 * 从 text[start]（须为 { 或 [）开始，返回括号配平的子串；失败返回 null。
 */
export function scanBalanced(text: string, start: number): string | null {
  if (text[start] !== '{' && text[start] !== '[') return null;
  const stack: string[] = [];
  let quote = '';
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ']') {
      const open = stack.pop();
      if (open !== (ch === '}' ? '{' : '[')) return null;
      if (stack.length === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function asObject(value: unknown): RawObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RawObject)
    : undefined;
}

export function convertTags(tags: unknown): string[] | undefined {
  if (Array.isArray(tags)) return tags.map(String);
  if (typeof tags === 'string') {
    const trimmed = tags.trim();
    return trimmed ? trimmed.split(',').map((t) => t.trim()) : [];
  }
  return undefined;
}

export function toNumberOrUndefined(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function gramsFromWeight(weight: unknown, unit: unknown): number {
  const num = toNumberOrUndefined(weight);
  if (num === undefined) return 0;
  const u = String(unit ?? '').toLowerCase();
  if (u === 'kg') return Math.round(num * 1000);
  if (u === 'g') return Math.round(num);
  if (u === 'lb') return Math.round(num * 453.59237);
  if (u === 'oz') return Math.round(num * 28.3495);
  return 0;
}

export function buildVariantOptions(
  v: RawObject,
  productOptions: ProductOption[]
): VariantOption[] {
  const rawKeys = ['option1', 'option2', 'option3'] as const;

  // 优先用 product.options 的 name 作为维度名
  if (productOptions.length > 0) {
    return productOptions.map((opt, idx) => {
      const rawValue = v[rawKeys[idx]] as unknown;
      return {
        name: opt.name,
        value: toStringOrUndefined(rawValue) ?? '',
      };
    });
  }

  // 退化：没有 product.options 时，用 option1/2/3 自身生成 name
  return rawKeys
    .map((key, idx) => {
      const value = toStringOrUndefined(v[key]);
      if (value == null) return null;
      return { name: `Option ${idx + 1}`, value };
    })
    .filter((item): item is VariantOption => item !== null);
}

export function cleanDescriptionHtml(doc: Document, html: string, lazyAttrs: string[]): string {
  const container = doc.createElement('div');
  container.innerHTML = html;
  for (const img of Array.from(container.querySelectorAll('img'))) {
    // 按平台优先级取首个存在的属性，空字符串也会阻止后续回退。
    let lazy: string | null = null;
    for (const attr of lazyAttrs) lazy ??= img.getAttribute(attr);
    const src = img.getAttribute('src');
    if (lazy && (!src || src.startsWith('data:'))) img.setAttribute('src', lazy);
    for (const attr of lazyAttrs) img.removeAttribute(attr);
  }
  for (const el of Array.from(container.querySelectorAll('[src], [href]'))) {
    for (const attr of ['src', 'href'] as const) {
      const value = el.getAttribute(attr);
      if (value?.startsWith('//')) el.setAttribute(attr, normalizeSrc(value));
    }
  }
  return container.innerHTML;
}

// One lookup per product. Most products have few images or no linked variants.
export function imageIdLookup(images: ProductImage[]) {
  let queries = 0;
  let index: Set<string | undefined> | undefined;
  return (id: unknown): string | undefined => {
    const key = toStringOrUndefined(id);
    if (!key) return undefined;
    if (++queries === 5) index = new Set(images.map((img) => img.source_image_id));
    const found = index ? index.has(key) : images.some((img) => img.source_image_id === key);
    return found ? key : undefined;
  };
}

export function buildProduct(
  options: ProductOption[],
  variants: ProductVariant[],
  images: ProductImage[],
  details: Omit<Product, 'options' | 'published_scope' | 'variants' | 'images'>
): Product {
  if (variants.length === 1 && variants[0].options.length === 0) {
    variants[0].options = [{ name: 'Title', value: 'Default Title' }];
  }
  return { ...details, options, published_scope: undefined, variants, images };
}

export function convertProductImages(rawImages: unknown, mainImage?: unknown): ProductImage[] {
  const result: ProductImage[] = [];

  const addImage = (item: unknown, idx: number) => {
    if (!item || typeof item !== 'object') return;
    const img = item as RawObject;
    const src = toStringOrUndefined(img.src ?? img.url ?? img.image);
    if (!src) return;
    result.push({
      source_image_id: img.id != null ? String(img.id) : String(idx + 1),
      position: idx + 1,
      src: normalizeSrc(src),
      alt: toStringOrUndefined(img.alt),
      type: img.type === 'video' ? 'video' : 'image',
    });
  };

  if (Array.isArray(rawImages)) {
    rawImages.forEach(addImage);
  }

  if (result.length === 0) addImage(mainImage, 0);

  return result;
}

export function convertObjectOptions(options: RawObject[], key: 'name' | 'label'): ProductOption[] {
  if (!Array.isArray(options)) return [];

  return options.map((opt, idx) => {
    const values = Array.isArray(opt.values)
      ? opt.values
          .map((v: unknown) =>
            v && typeof v === 'object' ? toStringOrUndefined((v as RawObject)[key]) : undefined
          )
          .filter((v): v is string => v !== undefined)
      : [];

    return {
      name: String(opt[key] ?? opt.name ?? `Option ${idx + 1}`),
      position: idx + 1,
      values,
    };
  });
}

export function convertWeightedVariants(
  raw: RawObject,
  getOptions: (variant: RawObject) => VariantOption[],
  defaultUnit?: string
): ProductVariant[] {
  const variants: RawObject[] = Array.isArray(raw.variants) ? raw.variants : [];
  if (!variants.length) {
    return [defaultVariant(raw, raw.price, raw.compare_at_price, defaultUnit)];
  }
  return variants.map((v, idx) => {
    const price = formatPrice(v.price);
    return {
      source_variant_id: toStringOrUndefined(v.id),
      position: idx + 1,
      title: String(v.title ?? `Variant ${idx + 1}`),
      price,
      compare_at_price: formatCompareAtPrice(v.compare_at_price, price),
      sku: toStringOrUndefined(v.sku),
      barcode: toStringOrUndefined(v.barcode),
      options: getOptions(v),
      grams: gramsFromWeight(v.weight, v.weight_unit),
      weight: toNumberOrUndefined(v.weight) ?? null,
      weight_unit: toStringOrUndefined(v.weight_unit) ?? defaultUnit,
    };
  });
}

export function defaultVariant(
  raw: RawObject,
  salePrice: unknown,
  comparePrice: unknown,
  defaultUnit?: string
): ProductVariant {
  const price = formatPrice(salePrice);
  return {
    position: 1,
    title: 'Default Title',
    price,
    compare_at_price: formatCompareAtPrice(comparePrice, price),
    sku: toStringOrUndefined(raw.sku),
    barcode: toStringOrUndefined(raw.barcode),
    options: [{ name: 'Title', value: 'Default Title' }],
    grams: gramsFromWeight(raw.weight, raw.weight_unit),
    weight: toNumberOrUndefined(raw.weight) ?? null,
    weight_unit: toStringOrUndefined(raw.weight_unit) ?? defaultUnit,
  };
}
