import fc from 'fast-check';
import { expect, it } from 'vitest';
import { scanBalanced, toNumberOrUndefined } from '@/shared/extractors/helpers';

it('takes exactly one balanced literal including nested delimiters and escaped quotes', () => {
  fc.assert(
    fc.property(fc.jsonValue(), fc.string(), (value, suffix) => {
      const literal = JSON.stringify({ value, quotes: '"\\{}[]' });
      expect(scanBalanced('x' + literal + suffix, 1)).toBe(literal);
      expect(scanBalanced(literal.slice(0, -1) + ']', 0)).toBeNull();
    })
  );
  expect(scanBalanced('{key:`[}]`} rest', 0)).toBe('{key:`[}]`}');
});

it('rejects both numeric and text overflow while preserving finite values', () => {
  fc.assert(
    fc.property(fc.integer({ min: 309, max: 999 }), (e) => {
      const text = '1e' + e;
      expect(toNumberOrUndefined(JSON.parse(text))).toBeUndefined();
      expect(toNumberOrUndefined(text)).toBeUndefined();
    })
  );
  fc.assert(
    fc.property(fc.integer(), (n) => {
      expect(toNumberOrUndefined(String(n))).toBe(n);
    })
  );
});
