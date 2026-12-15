import { strict as assert } from 'node:assert';
export const groups = {
  decimal: [
    ['412,32USD', '412.32'],
    ['€ 0,5', '0.50'],
  ],
  european: [
    ['1.234,56 €', '1234.56'],
    ['1.234.567,89', '1234567.89'],
  ],
  grouping: [
    ['￥39,900', '39900.00'],
    ['$1,234,567.89', '1234567.89'],
  ],
  currency: [
    ['USD414.85', '414.85'],
    ['1\u202f234,50\u00a0EUR', '1234.50'],
  ],
  fallback: [
    [null, '0.00'],
    [undefined, '0.00'],
    [NaN, '0.00'],
    [Infinity, '0.00'],
    ['free', '0.00'],
    ['1.2.3', '0.00'],
  ],
  floor: [
    ['9,99', '19.90', '19,90'],
    ['1.234,56', '1234.56', '999,99'],
    [null, '12.00', 12],
  ],
  stress: [
    ['x'.repeat(100000) + '0,01', '0.01'],
    ['9'.repeat(5000), '0.00'],
    [',.'.repeat(10000), '0.00'],
  ],
  generated: Array.from({ length: 100 }, (_, i) => {
    const n = 1000 + i * 101.25;
    return [n.toLocaleString('de-DE', { minimumFractionDigits: 2 }), n.toFixed(2)];
  }),
};
export function probe(api, cases) {
  for (const [value, expected, ...floor] of cases) {
    assert.equal(
      floor.length ? api.formatCompareAtPrice(value, ...floor) : api.formatPrice(value),
      expected
    );
  }
}
