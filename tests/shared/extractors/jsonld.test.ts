import fc from 'fast-check';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { extractJsonLdProduct } from '@/shared/extractors/jsonld';
import { extractProduct } from '@/shared/extract';

vi.mock('@/shared/logger', () => ({ createLogger: () => ({ warn: vi.fn() }) }));
vi.mock('@/shared/storage', () => ({ getConfig: async () => ({}) }));

function docFor(value: unknown): Document {
  const doc = document.implementation.createHTMLDocument();
  const script = doc.createElement('script');
  script.type = 'application/ld+json';
  script.textContent = JSON.stringify(value);
  doc.body.append(script);
  return doc;
}
const url = 'https://shop.example.test/products/test';
const product = { '@type': 'Product', name: 'Test', sku: 'sku-1' };
const extract = (offers: unknown) =>
  extractJsonLdProduct(url, 'wordpress', docFor({ ...product, offers }));

describe('JSON-LD single-price boundary', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([19.99, '19.99', 0, '0'])('accepts an explicit price %s', async (price) => {
    const result = await extract({ '@type': 'Offer', price });
    expect(result.product.variants).toHaveLength(1);
    expect(result.product.variants[0].price).toBe(Number(price).toFixed(2));
    expect(result.product.variants[0].source_variant_id).toBeUndefined();
  });

  it.each([undefined, null, '', ' ', 'abc', -1, '-1', true, {}, 'Infinity', '0x10'])(
    'rejects missing/invalid price %s',
    async (price) => {
      await expect(extract({ '@type': 'Offer', price })).rejects.toThrow(/有效单价/);
    }
  );

  it.each([undefined, null, [], 'none'])('rejects missing offers %s', async (offers) => {
    await expect(extract(offers)).rejects.toThrow(/报价/);
  });

  it('rejects a range quote instead of creating a zero-price variant', async () => {
    await expect(
      extract({ '@type': 'AggregateOffer', lowPrice: 19.99, highPrice: 29.99 })
    ).rejects.toThrow(/范围报价/);
  });

  it('does not turn multiple merchant offers into fabricated variants', async () => {
    await expect(
      extract([
        { '@type': 'Offer', price: 10 },
        { '@type': 'Offer', price: 20 },
      ])
    ).rejects.toThrow(/多个报价/);
  });

  it('ignores null/primitive/unrelated graph nodes and accepts a singleton offer array', async () => {
    const result = await extractJsonLdProduct(
      url,
      'wordpress',
      docFor([
        null,
        1,
        'text',
        {
          '@graph': [
            null,
            'x',
            { '@type': 'WebPage' },
            {
              ...product,
              '@type': ['Thing', 'Product'],
              offers: [{ '@type': 'Offer', price: '19.99', sku: 'offer-sku' }],
            },
          ],
        },
      ])
    );
    expect(result.product.variants[0]).toMatchObject({
      price: '19.99',
      sku: 'offer-sku',
      source_variant_id: 'offer-sku',
    });
  });

  it.each([null, 'text', [null, 1], { '@graph': [null, { '@type': 'WebPage' }] }])(
    'returns a deterministic error for unrelated JSON %j',
    async (value) => {
      await expect(extractJsonLdProduct(url, 'wordpress', docFor(value))).rejects.toThrow(/未找到/);
    }
  );

  it.each(['wordpress', 'shopline'] as const)(
    'propagates price errors through %s dispatch',
    async (platform) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('', { status: 500 }))
      );
      await expect(
        extractProduct(
          url,
          platform,
          docFor({ ...product, offers: { '@type': 'AggregateOffer', lowPrice: 10, highPrice: 20 } })
        )
      ).rejects.toThrow(/范围报价/);
    }
  );

  it('R05: only one explicit non-negative price becomes a sellable variant', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat(99999999),
        fc.boolean(),
        fc.boolean(),
        async (cents, wrapped, asText) => {
          const price = cents / 100;
          const quote = { '@type': 'Offer', price: asText ? String(price) : price };
          const valid = await extract(wrapped ? [quote] : quote);
          expect(valid.product.variants.map((v) => v.price)).toEqual([price.toFixed(2)]);
          for (const invalid of [
            [quote, quote],
            { '@type': 'AggregateOffer', lowPrice: price, highPrice: price + 1 },
            { price: -1 - price },
            {},
          ]) {
            await expect(extract(invalid)).rejects.toThrow(/JSON-LD/);
          }
        }
      ),
      { numRuns: 36, examples: [[0, false, false]] }
    );
  });
});
