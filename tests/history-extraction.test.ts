import fc from 'fast-check';
import { afterEach, expect, it, vi } from 'vitest';
import { extractJsonLdProduct } from '@/shared/extractors/jsonld';
import { extractMyShopageProduct } from '@/shared/extractors/myshopage';
import { extractShoplazzaProduct } from '@/shared/extractors/shoplazza';
import { extractXshoppyProduct } from '@/shared/extractors/xshoppy';
import { normalizeSrc, parseJsonSafely, scanBalanced } from '@/shared/extractors/helpers';
import { fetchProductJson } from '@/shared/fetch';

vi.mock('@/shared/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));
vi.mock('@/shared/storage', () => ({ getConfig: async () => ({}) }));
const url = 'https://shop.example/products/Item';
const noise = fc.array(fc.constantFrom(null, false, 0, 'text', ['bad']), { maxLength: 6 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('R05: graph noise cannot change the single price or hide ambiguous offers', async () => {
  await fc.assert(
    fc.asyncProperty(noise, fc.nat(99999), async (junk, cents) => {
      const doc = document.implementation.createHTMLDocument();
      const script = doc.createElement('script');
      script.type = 'application/ld+json';
      doc.head.append(script);
      const quote = { '@type': 'Offer', price: cents / 100 };
      const read = (offers: unknown) => {
        script.textContent = JSON.stringify([
          ...junk,
          { '@graph': [...junk, { '@type': ['Thing', 'Product'], name: 'Item', offers }, ...junk] },
        ]);
        return extractJsonLdProduct(url, 'wordpress', doc);
      };
      expect((await read([quote])).product.variants.map((v) => v.price)).toEqual([
        (cents / 100).toFixed(2),
      ]);
      for (const invalid of [
        [null],
        [quote, null],
        { '@type': 'AggregateOffer', lowPrice: quote.price, highPrice: quote.price + 1 },
      ]) {
        await expect(read(invalid)).rejects.toThrow(/JSON-LD/);
      }
    }),
    { numRuns: 32 }
  );
});

it('R14: balanced JSON and signed image URLs survive shared helper normalization', () => {
  fc.assert(
    fc.property(fc.jsonValue(), fc.string(), (data, token) => {
      const src = '//cdn.example/p.jpg?sig=' + encodeURIComponent(token) + '&size=0#image';
      const literal = JSON.stringify([data, { src, label: '\\"}]' }]);
      const scanned = scanBalanced('x=' + literal + ';next=[]', 2);
      expect(scanned).toBe(literal);
      expect(parseJsonSafely(scanned!)).toEqual(JSON.parse(literal));
      expect(parseJsonSafely(literal.slice(0, -1))).toBeUndefined();
      expect(normalizeSrc(src)).toBe('https:' + src);
      expect(normalizeSrc(normalizeSrc(src))).toBe('https:' + src);
    })
  );
});

it('MyShopage: literal and shorthand Nuxt payloads agree despite malformed siblings', () => {
  fc.assert(
    fc.property(noise, fc.uuid(), fc.string(), fc.nat(99999), (junk, id, part, cents) => {
      const title = 'Item } ] ' + part + ' \\" end';
      const fields = {
        price: cents / 100,
        combines: [
          ...junk,
          { combineId: 'disabled', status: 'INACTIVE', price: 99 },
          { combineId: id, status: 'ACTIVE', price: cents / 100 },
        ],
        tags: junk,
        imgCollection: { items: junk },
      };
      const plain = JSON.stringify({
        data: [...junk, { info: { productId: id, name: title, ...fields } }],
      });
      const shorthand =
        '(function(productId,name){return {data:[{info:{productId,name,' +
        JSON.stringify(fields).slice(1) +
        '}]}}(' +
        JSON.stringify(id) +
        ',' +
        JSON.stringify(title) +
        '));';
      const read = (code: string) => {
        const doc = document.implementation.createHTMLDocument();
        const script = doc.createElement('script');
        script.textContent = 'window.__NUXT__=' + code;
        doc.body.append(script);
        return extractMyShopageProduct(url, doc);
      };
      const actual = read(shorthand);
      expect(actual).toEqual(read(plain));
      expect(actual).toMatchObject({
        platform: 'myshopage',
        source_product_id: id,
        product: { title, variants: [{ source_variant_id: id, price: (cents / 100).toFixed(2) }] },
      });
    }),
    { numRuns: 40 }
  );
});

it('Shoplazza: exact identity beats unnamed rows and ambiguous legacy rows fail', async () => {
  await fc.assert(
    fc.asyncProperty(fc.uuid(), noise, fc.boolean(), async (id, junk, direct) => {
      const doc = document.implementation.createHTMLDocument();
      doc.head.innerHTML = '<script id="product-json" data-id="' + id + '"></script>';
      const read = (items: unknown[]) => {
        const data = direct
          ? items
          : { products: [...junk], list: items, badges: [{ id, title: 'badge' }] };
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => new Response(JSON.stringify({ data })))
        );
        return extractShoplazzaProduct(url, doc);
      };
      const legacy = { title: 'Legacy' };
      expect(await read([...junk, legacy, { id, title: 'Match' }])).toMatchObject({
        platform: 'shoplazza',
        source_product_id: id,
        product: { title: 'Match' },
      });
      expect((await read([...junk, legacy])).source_product_id).toBe(id);
      await expect(read([legacy, ...junk, { title: 'Other' }])).rejects.toThrow(/未返回商品数据/);
    }),
    { numRuns: 24 }
  );
});

it('XShopPy: non-object data fails after a single same-origin POST for the DOM ID', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.nat(),
      fc.oneof(fc.string(), fc.integer(), fc.boolean(), noise, fc.constant(null)),
      async (n, data) => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML =
          '<div class="PageContainer J-PageContainer"><input class="product-id" value="' +
          n +
          '"></div>';
        const network = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data })));
        vi.stubGlobal('fetch', network);
        await expect(extractXshoppyProduct(url, doc)).rejects.toThrow(/格式异常/);
        expect(network).toHaveBeenCalledOnce();
        expect(network.mock.calls[0][1]).toMatchObject({
          method: 'POST',
          credentials: 'same-origin',
          body: JSON.stringify({ product_id: String(n) }),
        });
      }
    ),
    { numRuns: 32 }
  );
});

it('R11: overlapping product requests share no abort state and keep one deadline across headers and body', async () => {
  vi.useFakeTimers();
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 9999 }),
      fc.integer({ min: -1, max: 1 }),
      async (headers, delta) => {
        const signals: AbortSignal[] = [];
        const network = vi.fn<typeof fetch>(async (input, init) => {
          const signal = init!.signal!;
          signals.push(signal);
          const delay = (ms: number) =>
            new Promise<void>((resolve, reject) => {
              const timer = setTimeout(resolve, ms);
              signal.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  reject(new Error('deadline'));
                },
                { once: true }
              );
            });
          await delay(headers);
          return {
            ok: true,
            headers: new Headers(),
            text: async () => {
              await delay(input === url ? 10000 - headers + delta : 10001 - headers);
              return JSON.stringify({ ok: true });
            },
          } as Response;
        });
        vi.stubGlobal('fetch', network);
        const pending = Promise.allSettled([fetchProductJson(url), fetchProductJson(url + '2')]);
        await vi.advanceTimersByTimeAsync(10000);
        expect(signals[0]).not.toBe(signals[1]);
        expect(signals.map((s) => s.aborted)).toEqual([delta >= 0, true]);
        const timeout = {
          status: 'rejected',
          reason: expect.objectContaining({ message: 'deadline' }),
        };
        expect(await pending).toEqual([
          delta < 0 ? { status: 'fulfilled', value: { ok: true } } : timeout,
          timeout,
        ]);
        expect(vi.getTimerCount()).toBe(0);
      }
    ),
    {
      numRuns: 30,
      examples: [
        [1, -1],
        [9999, 0],
        [5000, 1],
      ],
    }
  );
});
