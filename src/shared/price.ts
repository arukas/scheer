function parseNumericPrice(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value !== 'string') return 0;

  let text = value.replace(/[^0-9.,]/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) {
    text = text.replaceAll(',', '');
  } else if (/^\d{1,3}(\.\d{3})+,\d+$/.test(text)) {
    text = text.replaceAll('.', '').replace(',', '.');
  } else if (/^\d*,\d{1,2}$/.test(text)) {
    text = text.replace(',', '.');
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatPrice(value: unknown): string {
  return parseNumericPrice(value).toFixed(2);
}

export function formatCompareAtPrice(value: unknown, price: number | string): string {
  return Math.max(parseNumericPrice(value), parseNumericPrice(price)).toFixed(2);
}
