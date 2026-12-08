import { createFetchResponse } from './fetch-response';
import fc from 'fast-check';
import { describe, it, expect, vi, type Mock, beforeEach } from 'vitest';
import { extractShoplazzaProduct } from '@/shared/extractors/shoplazza';

vi.mock('@/shared/storage', () => import('./storage.mock'));

const PRODUCT_ID = 'f8259edf-b3c2-420c-b445-377bfccc8b23';

const sampleResponse = {
  data: {
    products: [
      {
        id: PRODUCT_ID,
        title: 'Lachry Sneakers',
        handle: 'lachry',
        description: '<p>Comfortable sneakers.</p>',
        vendor: 'Romanticed',
        product_type: 'Shoes',
        tags: ['new', 'sneakers'],
        images: [
          {
            id: 'img-1',
            src: '//img.staticdj.com/abc123.jpg',
            alt: 'Front',
          },
        ],
        options: [
          {
            name: 'Size',
            values: ['US 8', 'US 9'],
          },
        ],
        variants: [
          {
            id: 'var-1',
            title: 'US 8',
            option1: 'US 8',
            sku: 'LACHRY-08',
            price: 59.99,
            compare_at_price: 79.99,
            weight: 0.5,
            weight_unit: 'kg',
          },
        ],
      },
    ],
  },
};

function createDocWithProductJson(productId: string): Document {
  const doc = document.implementation.createHTMLDocument('ShopLazza Product');
  const script = doc.createElement('script');
  script.id = 'product-json';
  script.setAttribute('data-id', productId);
  script.setAttribute('type', 'application/json');
  doc.head.appendChild(script);
  return doc;
}

describe('extractShoplazzaProduct', () => {
  let fetchMock: Mock;

  beforeEach(() => {
    fetchMock = vi.fn();
    global.fetch = fetchMock;
  });

  it('reads product id from <script id="product-json" data-id="..."> and fetches product', async () => {
    const doc = createDocWithProductJson(PRODUCT_ID);
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({
        ok: true,
        text: JSON.stringify(sampleResponse),
        contentType: 'application/json',
      })
    );

    const payload = await extractShoplazzaProduct('https://example.com/products/lachry', doc);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain('/api/product/list');
    expect(calledUrl).toContain(`ids%5B%5D=${PRODUCT_ID}`);
    expect(calledUrl).toContain('limit=1');
    expect(calledUrl).toContain('page=1');

    expect(payload.platform).toBe('shoplazza');
    expect(payload.source_product_id).toBe(PRODUCT_ID);
    expect(payload.product.title).toBe('Lachry Sneakers');
    expect(payload.product.handle).toBe('lachry');
    expect(payload.product.vendor).toBe('Romanticed');
    expect(payload.product.product_type).toBe('Shoes');
    expect(payload.product.tags).toEqual(['new', 'sneakers']);
    expect(payload.product.images[0].src).toBe('https://img.staticdj.com/abc123.jpg');
    expect(payload.product.variants).toHaveLength(1);
    expect(payload.product.variants[0].price).toBe('59.99');
    expect(payload.product.variants[0].compare_at_price).toBe('79.99');
    expect(payload.product.variants[0].options).toEqual([{ name: 'Size', value: 'US 8' }]);
  });

  it('throws when <script id="product-json"> is missing', async () => {
    const doc = document.implementation.createHTMLDocument('Empty');
    await expect(
      extractShoplazzaProduct('https://example.com/products/lachry', doc)
    ).rejects.toThrow('页面未找到 <script id="product-json">');
  });

  it('throws when data-id is missing', async () => {
    const doc = document.implementation.createHTMLDocument('ShopLazza Product');
    const script = doc.createElement('script');
    script.id = 'product-json';
    script.setAttribute('type', 'application/json');
    doc.head.appendChild(script);

    await expect(
      extractShoplazzaProduct('https://example.com/products/lachry', doc)
    ).rejects.toThrow('<script id="product-json"> 缺少 data-id 属性');
  });

  it('throws when doc is not provided', async () => {
    await expect(extractShoplazzaProduct('https://example.com/products/lachry')).rejects.toThrow(
      '页面未找到 <script id="product-json">'
    );
  });

  it('throws when API returns empty list', async () => {
    const doc = createDocWithProductJson(PRODUCT_ID);
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({
        ok: true,
        text: JSON.stringify({ data: { products: [] } }),
        contentType: 'application/json',
      })
    );
    await expect(
      extractShoplazzaProduct('https://example.com/products/lachry', doc)
    ).rejects.toThrow('未返回商品数据');
  });

  it('uses the named product list independently of sibling array order', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('products', 'list'),
        fc.boolean(),
        fc.string(),
        async (key, first, label) => {
          const products = { [key]: sampleResponse.data.products };
          const meta = { badges: [{ label }] };
          const data = first ? { ...meta, ...products } : { ...products, ...meta };
          fetchMock.mockResolvedValueOnce(
            createFetchResponse({ ok: true, text: JSON.stringify({ data }) })
          );
          const { product } = await extractShoplazzaProduct(
            'https://shop.example/products/lachry',
            createDocWithProductJson(PRODUCT_ID)
          );
          expect(product.title).toBe(sampleResponse.data.products[0].title);
        }
      ),
      { numRuns: 24 }
    );
  });

  it('selects the requested ID across response wrappers and rejects unrelated products', async () => {
    const doc = createDocWithProductJson(PRODUCT_ID);
    const url = 'https://shop.example/products/lachry';
    await fc.assert(
      fc.asyncProperty(
        fc.nat(),
        fc.constantFrom('products', 'list', 'items'),
        fc.boolean(),
        async (otherId, key, before) => {
          const other = { id: otherId, title: 'Other' };
          const match = sampleResponse.data.products[0];
          for (const include of [true, false]) {
            const items = include ? (before ? [other, match] : [match, other]) : [other];
            const data = { badges: [{ label: 'new' }], [key]: items };
            fetchMock.mockResolvedValueOnce(
              createFetchResponse({ ok: true, text: JSON.stringify({ data }) })
            );
            const pending = extractShoplazzaProduct(url, doc);
            if (include) expect((await pending).source_product_id).toBe(PRODUCT_ID);
            else await expect(pending).rejects.toThrow(/未返回商品数据/);
          }
        }
      ),
      { numRuns: 24 }
    );
  });
});
