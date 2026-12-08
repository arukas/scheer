import type { ProductOption, VariantOption } from '../schema';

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
