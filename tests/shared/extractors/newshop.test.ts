import { createFetchResponse } from './fetch-response';
import fc from 'fast-check';
import { describe, it, expect, vi, type Mock, beforeEach } from 'vitest';
import { extractNewshopProduct } from '@/shared/extractors/newshop';

vi.mock('@/shared/storage', () => import('./storage.mock'));

const sampleResponse = {
  ID: 20014772,
  title: 'Sample NewShop Product',
  slug: 'sample-newshop-product',
  post_content: '<p>Product description.</p>',
  supplier: 'Test Supplier',
  categories: ['new', 'summer'],
  variant_attrs: [
    {
      name: 'Color',
      value: ['Black', 'White'],
      position: 0,
      uuid: 'uuid-1',
    },
  ],
  feature_image: {
    ID: 20044198,
    url: 'https://cdn.example.com/feature.jpg',
    alt: 'Feature',
    media_content_type: 'image',
  },
  gallery: [
    {
      ID: 20044199,
      url: 'https://cdn.example.com/gallery.jpg',
      alt: 'Gallery',
      media_content_type: 'image',
    },
  ],
  variants: [
    {
      ID: 20014773,
      title: 'Sample NewShop Product - Black',
      sku: 'SKU-BLK',
      price: 22.97,
      regular_price: 44.99,
      weight_local: '0.000',
      weight_unit: 'kg',
      attrs: [{ name: 'Color', value: 'Black' }],
    },
  ],
};

describe('extractNewshopProduct', () => {
  let fetchMock: Mock;

  beforeEach(() => {
    fetchMock = vi.fn();
    global.fetch = fetchMock;
  });

  it('converts NewShop API response to CreateProductPayload', async () => {
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({
        ok: true,
        text: JSON.stringify(sampleResponse),
        contentType: 'application/json',
      })
    );

    const payload = await extractNewshopProduct(
      'https://example.com/products/sample-newshop-product'
    );

    expect(payload.platform).toBe('newshop');
    expect(payload.source_url).toBe('https://example.com/products/sample-newshop-product');
    expect(payload.source_product_id).toBe('20014772');
    expect(payload.product.title).toBe('Sample NewShop Product');
    expect(payload.product.handle).toBe('sample-newshop-product');
    expect(payload.product.description_html).toBe('<p>Product description.</p>');
    expect(payload.product.vendor).toBe('Test Supplier');
    expect(payload.product.tags).toEqual(['new', 'summer']);
    expect(payload.product.options).toEqual([
      { name: 'Color', position: 1, values: ['Black', 'White'] },
    ]);
    expect(payload.product.images).toHaveLength(2);
    expect(payload.product.images[0].type).toBe('image');
    expect(payload.product.variants).toHaveLength(1);
    expect(payload.product.variants[0].price).toBe('22.97');
    expect(payload.product.variants[0].compare_at_price).toBe('44.99');
    expect(payload.product.variants[0].options).toEqual([{ name: 'Color', value: 'Black' }]);
  });

  it('falls back to default variant when variants are empty', async () => {
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({
        ok: true,
        text: JSON.stringify({
          ID: 1,
          title: 'Simple Product',
          slug: 'simple-product',
          price: 9.99,
          regular_price: 19.99,
          weight_local: '0.100',
          weight_unit: 'kg',
          feature_image: {
            ID: 1,
            url: 'https://cdn.example.com/img.jpg',
            media_content_type: 'image',
          },
          gallery: [],
          variants: [],
        }),
        contentType: 'application/json',
      })
    );

    const payload = await extractNewshopProduct('https://example.com/products/simple-product');

    expect(payload.product.variants).toHaveLength(1);
    expect(payload.product.variants[0].price).toBe('9.99');
    expect(payload.product.variants[0].options).toEqual([
      { name: 'Title', value: 'Default Title' },
    ]);
  });

  it('throws when API returns non-200', async () => {
    fetchMock.mockResolvedValueOnce(createFetchResponse({ ok: false, status: 404, text: '' }));
    await expect(extractNewshopProduct('https://example.com/products/missing')).rejects.toThrow();
  });

  it.each([
    { positions: [0, 1], order: [0, 1] },
    { positions: [1, 2], order: [0, 1] },
    { positions: [undefined, undefined], order: [0, 1] },
    { positions: [2, 0, 1], order: [1, 2, 0] },
    { positions: [1, 1, 0], order: [2, 0, 1] },
    { positions: ['1', '0'], order: [1, 0] },
    {
      positions: [undefined, 2, 'bad', 0, null, -1, '', false, 1.5],
      order: [3, 1, 0, 2, 4, 5, 6, 7, 8],
    },
  ])(
    'sorts and renumbers options while preserving variant alignment: $positions',
    async ({ positions, order }) => {
      const attrs = positions.map((position, i) => ({
        name: `Option${i}`,
        value: [`Value${i}`],
        position,
      }));
      fetchMock.mockResolvedValueOnce(
        createFetchResponse({
          ok: true,
          contentType: 'application/json',
          text: JSON.stringify({
            ...sampleResponse,
            variant_attrs: attrs,
            variants: [
              {
                ...sampleResponse.variants[0],
                attrs: attrs.map((attr) => ({ name: attr.name, value: attr.value[0] })).reverse(),
              },
            ],
          }),
        })
      );
      const { product } = await extractNewshopProduct('https://example.com/products/test');
      expect(product.options).toEqual(
        order.map((index, position) => ({
          name: `Option${index}`,
          position: position + 1,
          values: [`Value${index}`],
        }))
      );
      expect(product.variants[0].options).toEqual(
        order.map((index) => ({ name: `Option${index}`, value: `Value${index}` }))
      );
    }
  );

  it('R06: position ties keep source order and variant values stay attached to their dimension', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.integer({ min: 0, max: 4 }),
            fc.constantFrom('0', ' 1 ', '2', null, '', false, -1, 0.5, 'bad')
          ),
          { minLength: 1, maxLength: 8 }
        ),
        async (positions) => {
          const attrs = positions.map((position, i) => ({
            name: 'Axis' + i,
            position,
            value: ['Value' + i],
          }));
          fetchMock.mockResolvedValueOnce(
            createFetchResponse({
              ok: true,
              text: JSON.stringify({
                ...sampleResponse,
                variant_attrs: attrs,
                variants: [
                  {
                    ...sampleResponse.variants[0],
                    attrs: [...attrs].reverse().map((a) => ({ name: a.name, value: a.value[0] })),
                  },
                ],
              }),
            })
          );
          const { product } = await extractNewshopProduct('https://shop.example/products/test');
          const buckets: unknown[][] = [
            [0, '0'],
            [1, ' 1 '],
            [2, '2'],
            [3],
            [4],
            [null, '', false, -1, 0.5, 'bad'],
          ];
          const expected = buckets.flatMap((group) =>
            attrs.filter((a) => group.includes(a.position))
          );
          expect(product.options?.map((o) => [o.position, o.name])).toEqual(
            expected.map((a, i) => [i + 1, a.name])
          );
          expect(product.variants[0].options).toEqual(
            expected.map((a) => ({ name: a.name, value: a.value[0] }))
          );
        }
      ),
      { examples: [[[0, 0]], [[0, 1]], [[' 1 ', null, '0', -1]]] }
    );
  });
});
