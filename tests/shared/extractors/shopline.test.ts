import { createFetchResponse } from './fetch-response';
import fc from 'fast-check';
import { describe, it, expect, vi, type Mock, beforeEach } from 'vitest';
import { extractShoplineProduct } from '@/shared/extractors/shopline';

vi.mock('@/shared/storage', () => import('./storage.mock'));

const sampleResponse = {
  products: [
    {
      id: '16054505410172913613383867',
      title: 'Loose high waist sequined wide-leg pants',
      handle: 'loose-high-waist-sequined-wide-leg-pants-2',
      description: 'product description',
      brand: 'Test Brand',
      tags: ['pants', 'sequin'],
      images: ['https://img.myshopline.com/image/official/e46e6189dd5641a3b179444cacdcdd2a.png'],
      options: [
        { name: 'Color', values: ['Silver', 'White'] },
        { name: 'Size', values: ['S', 'M', 'L'] },
      ],
      variants: [
        {
          id: '18054505410177275688963867',
          barcode: 'barcode-1',
          title: 'Silver · S',
          option1: 'Silver',
          option2: 'S',
          sku: '80353SilverS-96',
          price: 1379400,
          compare_at_price: 3298,
          weight: 0.2,
          weight_unit: 'kg',
        },
      ],
    },
  ],
};

describe('extractShoplineProduct', () => {
  let fetchMock: Mock;

  beforeEach(() => {
    fetchMock = vi.fn();
    global.fetch = fetchMock;
  });

  it.each([
    [1999, 3999, '39.99'],
    ['1999', '3999', '39.99'],
    [1999, undefined, '19.99'],
    [1999, null, '19.99'],
    [1999, 999, '19.99'],
  ])('converts price=%s and compare=%s from cents', async (price, compare, expected) => {
    const sample = structuredClone(sampleResponse);
    const variant = sample.products[0].variants[0] as Record<string, unknown>;
    variant.price = price;
    variant.compare_at_price = compare;
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({ ok: true, text: JSON.stringify(sample) })
    );
    const result = await extractShoplineProduct(
      'https://shoplinedemo.myshopline.com/products/test'
    );
    expect(result.product.variants[0].price).toBe('19.99');
    expect(result.product.variants[0].compare_at_price).toBe(expected);
  });

  it('converts storefront API response to CreateProductPayload', async () => {
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({
        ok: true,
        text: JSON.stringify(sampleResponse),
        contentType: 'application/json',
      })
    );

    const payload = await extractShoplineProduct(
      'https://shoplinedemo.myshopline.com/products/loose-high-waist-sequined-wide-leg-pants-2'
    );

    expect(payload.platform).toBe('shopline');
    expect(payload.source_product_id).toBe('16054505410172913613383867');
    expect(payload.product.title).toBe('Loose high waist sequined wide-leg pants');
    expect(payload.product.variants).toHaveLength(1);
    expect(payload.product.variants[0].price).toBe('13794.00');
    // compare_at_price 原始值 32.98 小于 price，应回退为 price
    expect(payload.product.variants[0].compare_at_price).toBe('13794.00');
    expect(payload.product.variants[0].grams).toBe(200);
    expect(payload.product.variants[0].options).toEqual([
      { name: 'Color', value: 'Silver' },
      { name: 'Size', value: 'S' },
    ]);
    expect(payload.product.images).toHaveLength(1);
    expect(payload.product.options).toHaveLength(2);
  });

  it('throws when API returns message without products', async () => {
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({
        ok: true,
        text: JSON.stringify({ message: 'Not found' }),
        contentType: 'application/json',
      })
    );

    await expect(
      extractShoplineProduct('https://shoplinedemo.myshopline.com/products/missing')
    ).rejects.toThrow('Not found');
  });

  it('throws when fetch fails', async () => {
    fetchMock.mockResolvedValueOnce(createFetchResponse({ ok: false, status: 500, text: '' }));

    await expect(
      extractShoplineProduct('https://shoplinedemo.myshopline.com/products/test')
    ).rejects.toThrow('500');
  });

  it('R04: both prices use cents and comparison price is at least sale price', async () => {
    const cents = fc.nat(99999999);
    const decimal = (n: number) => Math.floor(n / 100) + '.' + String(n % 100).padStart(2, '0');
    await fc.assert(
      fc.asyncProperty(
        cents,
        fc.option(cents, { nil: undefined }),
        fc.boolean(),
        async (sale, compare, asText) => {
          const sample = structuredClone(sampleResponse);
          Object.assign(sample.products[0].variants[0], {
            price: asText ? String(sale) : sale,
            compare_at_price: asText && compare !== undefined ? String(compare) : compare,
          });
          fetchMock.mockResolvedValueOnce(
            createFetchResponse({ ok: true, text: JSON.stringify(sample) })
          );
          const { product } = await extractShoplineProduct('https://shop.example/products/test');
          expect(product.variants[0]).toMatchObject({
            price: decimal(sale),
            compare_at_price: decimal(Math.max(sale, compare ?? sale)),
          });
        }
      ),
      {
        examples: [
          [1999, undefined, false],
          [1999, 999, true],
          [0, 1, false],
          [1, 0, true],
          [1, 1, false],
        ],
      }
    );
  });
});
