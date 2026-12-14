import { expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { imageIdLookup } from '@/shared/extractors/helpers';

it('keeps image membership identical before and after indexing', () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 8 })),
      fc.array(fc.oneof(fc.integer({ min: 0, max: 9 }), fc.string(), fc.constant(null)), {
        minLength: 12,
      }),
      (values, queries) => {
        const images = values.map((id, i) => ({
          position: i + 1,
          source_image_id: String(id),
          src: `https://example.test/${i}`,
        }));
        const lookup = imageIdLookup(images);
        const ids = [0, '0', null, '', 1, 2, 3, 4, 5, ...queries];
        expect(ids.map(lookup)).toEqual(
          ids.map((id) => images.find((img) => img.source_image_id === String(id))?.source_image_id)
        );
      }
    )
  );
});
import { extractShopbaseProduct } from '@/shared/extractors/shopbase';
import { extractShadowshopProduct } from '@/shared/extractors/shadowshop';
import { extractAlibaba1688Product } from '@/shared/extractors/alibaba1688';

vi.mock('@/shared/storage', () => import('./storage.mock'));

function page(text: string) {
  const doc = document.implementation.createHTMLDocument();
  const script = doc.createElement('script');
  script.id = '__INITIAL_STATE__';
  script.textContent = text;
  doc.head.append(script);
  return doc;
}

const url = 'https://example.org/products/shirt';

it.each([1, 8])(
  'preserves first strict match and platform fallbacks for %i variants',
  async (count) => {
    const values = [
      null,
      { id: '1', name: 'string' },
      { id: 1 },
      { id: 1, name: 'duplicate' },
      { id: 0, name: 'zero' },
      { id: 2, name: '' },
      { id: 3, name: 'blue' },
    ];
    const variants = [1, '3', 0, 2, 3, 4, null, -1]
      .slice(0, count)
      .map((option1) => ({ option1, name: 'fallback', price: 10 }));
    const product = { id: 1, options: [{ name: 'color', values }], variants };
    const base = extractShopbaseProduct(url, page(JSON.stringify({ product: { product } })));
    expect(base.product.variants.map((v) => v.options[0].value)).toEqual(
      ['', 'blue', '', '', 'blue', '', '', ''].slice(0, count)
    );
    const current = {
      id: 1,
      configurable_children: variants,
      configurable_options: [
        {
          attribute_code: 'option1',
          values: values.map((v) => v && { value_index: v.id, label: v.name }),
        },
      ],
    };
    const shadow = await extractShadowshopProduct(
      url,
      page('window.__INITIAL_STATE__=' + JSON.stringify({ product: { current } }))
    );
    expect(shadow.product.variants.map((v) => v.options[0].value)).toEqual(
      ['fallback', 'fallback', 'zero', '', 'blue', 'fallback', 'fallback', 'fallback'].slice(
        0,
        count
      )
    );
  }
);

it('deduplicates normalized fallback images and keeps the last successful swatch match', async () => {
  const offerDetail = {
    subject: 'shirt',
    imageList: [{}],
    mainImageList: ['//cdn/a', 'https://cdn/a', '//cdn/b'].map((fullPathImageURI) => ({
      fullPathImageURI,
    })),
    skuProps: [
      {
        prop: 'color',
        value: [
          { name: 'red', imageUrl: '//cdn/a' },
          { name: 'red', imageUrl: 'https://cdn/b' },
          { name: 'red', imageUrl: '//cdn/missing' },
          { name: 'blue', imageUrl: '//cdn/a' },
          { name: 'green', imageUrl: '//cdn/missing' },
        ],
      },
    ],
  };
  const skuInfoMap = Object.fromEntries(
    ['red', 'blue', 'green'].map((specAttrs) => [specAttrs, { specAttrs, price: 1 }])
  );
  const result = {
    global: { globalData: { model: { offerDetail } } },
    data: { Root: { fields: { dataJson: { skuModel: { skuInfoMap } } } } },
  };
  const { product } = await extractAlibaba1688Product(
    'https://detail.1688.com/offer/123.html',
    page(`window.context=fn(contextPath,${JSON.stringify({ result })});`)
  );
  expect(product.images.map((i) => [i.src, i.position, i.source_image_id])).toEqual([
    ['https://cdn/a', 1, '1'],
    ['https://cdn/b', 2, '2'],
  ]);
  expect(product.variants.map((v) => v.source_image_id)).toEqual(['2', '1', undefined]);
});
