import fc from 'fast-check';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import {
  extractHandle,
  detectPlatformByUrl,
  detectPlatformByHtml,
  createDocumentPlatformReader,
  detectPlatform,
  getPageStatus,
  checkCanExtract,
  isAllowedProductUrl,
  extractAmazonAsinFromUrl,
} from '@/shared/platform';
import { getConfig } from '@/shared/storage';
import { DEFAULT_CONFIG, PLATFORM_KEYS } from '@/shared/schema';

vi.mock('@/shared/storage', () => ({
  getConfig: vi.fn(async () => DEFAULT_CONFIG),
  getDebugLogs: () =>
    Promise.resolve({
      enabled: false,
      persist: false,
      maxEntries: 500,
      level: 'info',
      entries: [],
    }),
  appendDebugLog: () => Promise.resolve(),
}));

it.each(PLATFORM_KEYS)('reports explicitly disabled %s as unavailable', async (platform) => {
  vi.mocked(getConfig).mockResolvedValueOnce({
    ...DEFAULT_CONFIG,
    platforms: Object.fromEntries(PLATFORM_KEYS.map((key) => [key, false])) as Record<
      typeof platform,
      boolean
    >,
  });
  expect(await checkCanExtract(platform)).toMatchObject({
    canExtract: false,
    reason: 'platformDisabled',
  });
});

it('applies the platform switch to page status', async () => {
  vi.mocked(getConfig).mockResolvedValueOnce({
    ...DEFAULT_CONFIG,
    platforms: Object.fromEntries(PLATFORM_KEYS.map((key) => [key, false])) as Record<
      (typeof PLATFORM_KEYS)[number],
      boolean
    >,
  });
  expect(await getPageStatus('https://demo.myshopify.com/products/test')).toMatchObject({
    platform: 'shopify',
    canExtract: false,
    reason: 'platformDisabled',
  });
});

describe('extractHandle', () => {
  it('extracts handle from /products/<handle>', () => {
    const result = extractHandle('https://example.com/products/sample-product');
    expect(result.host).toBe('example.com');
    expect(result.handle).toBe('sample-product');
  });

  it('extracts handle from /product/<handle>', () => {
    const result = extractHandle('https://example.com/product/sample-product');
    expect(result.handle).toBe('sample-product');
  });

  it('does not extract handle from /p/<handle>', () => {
    const result = extractHandle('https://example.com/p/sample-product');
    expect(result.handle).toBeNull();
  });

  it('returns null handle for non-product URLs', () => {
    const result = extractHandle('https://example.com/collections/all');
    expect(result.handle).toBeNull();
  });
});

describe('isAllowedProductUrl', () => {
  it('allows https product pages', () => {
    expect(isAllowedProductUrl('https://example.com/products/sample')).toBe(true);
    expect(isAllowedProductUrl('https://example.com/product/sample')).toBe(true);
  });

  it('rejects non-https pages', () => {
    expect(isAllowedProductUrl('http://example.com/products/sample')).toBe(false);
  });

  it('rejects pages without product path', () => {
    expect(isAllowedProductUrl('https://example.com/collections/all')).toBe(false);
    expect(isAllowedProductUrl('https://example.com/p/sample')).toBe(false);
  });

  it('exempts tiktok hosts from product path check', () => {
    expect(isAllowedProductUrl('https://shop.tiktok.com/view/product/123')).toBe(true);
    expect(isAllowedProductUrl('https://www.tiktok.com/tiktok-shop/something')).toBe(true);
    expect(isAllowedProductUrl('https://item.tk/123')).toBe(true);
  });

  it('allows amazon product pages with ASIN in path', () => {
    expect(isAllowedProductUrl('https://www.amazon.com/dp/B0GRK1N94H')).toBe(true);
    expect(
      isAllowedProductUrl('https://www.amazon.com/Oura-Ring-Smallest/dp/B0GRK1N94H?th=1')
    ).toBe(true);
    expect(isAllowedProductUrl('https://www.amazon.co.uk/gp/product/B0GRK1N94H')).toBe(true);
    expect(isAllowedProductUrl('https://amazon.de/dp/0735211299')).toBe(true);
  });

  it('rejects amazon non-product pages and lookalike hosts', () => {
    expect(isAllowedProductUrl('https://www.amazon.com/s?k=smart+ring')).toBe(false);
    expect(isAllowedProductUrl('https://www.amazon.com/gp/help/customer')).toBe(false);
    expect(isAllowedProductUrl('https://amazon.evil.com/dp/B0GRK1N94H')).toBe(false);
    expect(isAllowedProductUrl('https://notamazon.com/dp/B0GRK1N94H')).toBe(false);
  });

  it('allows 1688 offer pages with numeric offerId', () => {
    expect(isAllowedProductUrl('https://detail.1688.com/offer/987833987148.html')).toBe(true);
    expect(
      isAllowedProductUrl('https://detail.1688.com/offer/987833987148.html?spm=a26352.13672862')
    ).toBe(true);
  });

  it('rejects 1688 non-offer pages and lookalike hosts', () => {
    expect(isAllowedProductUrl('https://detail.1688.com/offer/abc.html')).toBe(false);
    expect(isAllowedProductUrl('https://www.1688.com/')).toBe(false);
    expect(isAllowedProductUrl('https://1688.com.evil.com/offer/123.html')).toBe(false);
  });
});

describe('detectPlatformByUrl', () => {
  it('detects tiktok shop', () => {
    expect(detectPlatformByUrl('https://shop.tiktok.com/view/product/123')).toBe('tiktok');
  });

  it('detects myshopify.com as shopify', () => {
    expect(detectPlatformByUrl('https://example.myshopify.com/products/test')).toBe('shopify');
  });

  it('detects amazon product pages including international sites', () => {
    expect(detectPlatformByUrl('https://www.amazon.com/dp/B0GRK1N94H')).toBe('amazon');
    expect(detectPlatformByUrl('https://www.amazon.co.uk/gp/product/B0GRK1N94H')).toBe('amazon');
    expect(detectPlatformByUrl('https://smile.amazon.com/Oura-Ring/dp/B0GRK1N94H')).toBe('amazon');
  });

  it('returns null for amazon non-product pages', () => {
    expect(detectPlatformByUrl('https://www.amazon.com/s?k=ring')).toBeNull();
  });

  it('detects 1688 offer pages with query params', () => {
    expect(detectPlatformByUrl('https://detail.1688.com/offer/987833987148.html')).toBe(
      'alibaba1688'
    );
    expect(detectPlatformByUrl('https://detail.1688.com/offer/123.html?spm=a26352&foo=bar')).toBe(
      'alibaba1688'
    );
    expect(detectPlatformByUrl('https://detail.1688.com/')).toBeNull();
  });

  it('returns null for unknown custom domain', () => {
    expect(detectPlatformByUrl('https://example.com/products/test')).toBeNull();
  });
});

describe('detectPlatformByHtml', () => {
  it('detects ShopLine by myshopline.com script host', () => {
    const html =
      '<html><head><script src="https://img-va.myshopline.com/image/store/1747279131125/foo.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('shopline');
  });

  it('detects NewShop by techcloudclub.com script host', () => {
    const html =
      '<html><head><script src="https://cdn.techcloudclub.com/static/app.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('newshop');
  });

  it('detects NewShop by cloudfastin.top script host', () => {
    const html =
      '<html><head><script src="https://cdn.cloudfastin.top/static/app.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('newshop');
  });

  it('detects NewShop by newfastcdn.com script host', () => {
    const html =
      '<html><head><script src="https://cdn.newfastcdn.com/static/app.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('newshop');
  });

  it('detects Shopify by cdn/shopifycloud script path', () => {
    const html =
      '<html><head><script src="https://example.com/cdn/shopifycloud/bar.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('shopify');
  });

  it('detects Shopify by cdn.shopify.com script host', () => {
    const html =
      '<html><head><script src="https://cdn.shopify.com/s/files/1/0000/0000/0000/files/foo.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('shopify');
  });

  it('detects Shopify by /cdn/shop/ script path on custom domain', () => {
    const html =
      '<html><head><script src="https://noomoriey.com/cdn/shop/t/4/assets/secondary.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('shopify');
  });

  it('detects WordPress by wp-content in head link href', () => {
    const html =
      '<html><head><link rel="stylesheet" href="/wp-content/plugins/elementor/assets/css/frontend.css"/></head></html>';
    expect(detectPlatformByHtml(html)).toBe('wordpress');
  });

  it('detects ShadowShop by storedfilezone.com script host', () => {
    const html =
      '<html><head><script src="https://cdn.storedfilezone.com/static/app.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('shadowshop');
  });

  it('detects ShadowShop by plfaib.com script host', () => {
    const html =
      '<html><head><script src="https://cdn.plfaib.com/static/app.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('shadowshop');
  });

  it('detects ShopBase by thesitebase.net script host', () => {
    const html =
      '<html><head><script src="https://cdn.thesitebase.net/static/app.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('shopbase');
  });

  it('detects ShopLazza by staticdj.com script host', () => {
    const html =
      '<html><head><script src="https://static.staticdj.com/static/app.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('shoplazza');
  });

  it('detects XShopPy by self-hosted /liquid/buyer/ script path', () => {
    const html =
      '<html><head><script src="https://www.berrky.com/liquid/buyer/public/js/plug/vendor.min.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('xshoppy');
  });

  it('detects MyShopage by cdn.myshopage.com asset host', () => {
    const html =
      '<html><body><img src="https://cdn.myshopage.com/01da30cf-4fa0-484d-6f7c-414b1615bb00.jpg"></body></html>';
    expect(detectPlatformByHtml(html)).toBe('myshopage');
  });

  it('detects MyShopage by file.myshopage.com gateway script', () => {
    const html =
      '<html><head><script>window.__NUXT__={config:{PAYMENT_GATEWAY_SCRIPT_URL:"https:\\u002F\\u002Ffile.myshopage.com\\u002Fjs\\u002Fmygateway.js"}};</script></head></html>';
    expect(detectPlatformByHtml(html)).toBe('myshopage');
  });

  it('does not detect MyShopage by /_nuxt/ assets alone', () => {
    const html = '<html><head><script src="/_nuxt/6b14604.modern.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBeNull();
  });

  it('does not detect ShopLazza by C_SETTINGS alone', () => {
    const html = '<html><head><script>window.C_SETTINGS = {};</script></head></html>';
    expect(detectPlatformByHtml(html)).toBeNull();
  });

  it('returns null when no known script marker', () => {
    const html = '<html><head><script src="https://example.com/app.js"></script></head></html>';
    expect(detectPlatformByHtml(html)).toBeNull();
  });

  it('detects Amazon by CDN resource markers', () => {
    const html =
      '<html><head><link rel="stylesheet" href="https://images-na.ssl-images-amazon.com/images/G/01/AUIClients/AmazonUI-xxx.css"></head></html>';
    expect(detectPlatformByHtml(html)).toBe('amazon');
    const imgHtml =
      '<html><body><img src="https://m.media-amazon.com/images/I/abc.jpg"></body></html>';
    expect(detectPlatformByHtml(imgHtml)).toBe('amazon');
  });
});

describe('extractAmazonAsinFromUrl', () => {
  it('extracts ASIN from /dp/ and /gp/product/ paths', () => {
    expect(extractAmazonAsinFromUrl('https://www.amazon.com/dp/B0GRK1N94H')).toBe('B0GRK1N94H');
    expect(extractAmazonAsinFromUrl('https://www.amazon.com/Oura-Ring/dp/B0GRK1N94H?th=1')).toBe(
      'B0GRK1N94H'
    );
    expect(extractAmazonAsinFromUrl('https://www.amazon.de/gp/product/0735211299')).toBe(
      '0735211299'
    );
  });

  it('returns null for invalid or missing ASIN', () => {
    expect(extractAmazonAsinFromUrl('https://www.amazon.com/dp/SHORT')).toBeNull();
    expect(extractAmazonAsinFromUrl('https://www.amazon.com/s?k=ring')).toBeNull();
    expect(extractAmazonAsinFromUrl('not a url')).toBeNull();
  });
});

describe('detectPlatform', () => {
  let fetchMock: Mock;

  beforeEach(() => {
    fetchMock = vi.fn();
    global.fetch = fetchMock;
  });

  it('uses URL detection first', async () => {
    const result = await detectPlatform('https://example.myshopify.com/products/test');
    expect(result).toBe('shopify');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not call API for custom domains without HTML markers', async () => {
    const result = await detectPlatform('https://example.com/products/test');
    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('getPageStatus', () => {
  let fetchMock: Mock;

  beforeEach(() => {
    fetchMock = vi.fn();
    global.fetch = fetchMock;
  });

  it('returns platform and canExtract true for Shopify by script marker', async () => {
    const html =
      '<html><head><script src="https://cdn.shopify.com/s/files/1/0000/0000/0000/files/foo.js"></script></head></html>';

    const status = await getPageStatus('https://example.com/products/test', html);
    expect(status.platform).toBe('shopify');
    expect(status.canExtract).toBe(true);
  });

  it('returns unknown for unsupported URLs', async () => {
    const status = await getPageStatus('https://example.com/about');
    expect(status.platform).toBeNull();
    expect(status.canExtract).toBe(false);
  });

  it('preserves the case of the handle for any capitalization of the product segment', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('product', 'products'),
        fc.nat(127),
        fc.uuid(),
        (segment, bits, id) => {
          const mixed = [...segment]
            .map((c, i) => (bits & (1 << i) ? c.toUpperCase() : c))
            .join('');
          const handle = 'SKU-' + id;
          const url = 'https://store.example/' + mixed + '/' + handle;
          expect(isAllowedProductUrl(url)).toBe(true);
          expect(extractHandle(url).handle).toBe(handle);
        }
      )
    );
  });

  it('requires a domain label boundary for URL-only recognition', () => {
    fc.assert(
      fc.property(fc.nat(), (n) => {
        expect(detectPlatformByUrl('https://store' + n + 'myshopify.com/products/a')).toBeNull();
        expect(
          detectPlatformByUrl('https://shop.tiktok.com.store' + n + '.example/view/product/a')
        ).toBeNull();
        expect(isAllowedProductUrl('https://shop.tiktok.com.store' + n + '.example/about')).toBe(
          false
        );
      })
    );
  });

  it('R13: only the selected platform switch controls eligibility', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.boolean(), {
          minLength: PLATFORM_KEYS.length,
          maxLength: PLATFORM_KEYS.length,
        }),
        async (flags) => {
          const platforms = Object.fromEntries(
            PLATFORM_KEYS.map((key, i) => [key, flags[i]])
          ) as Record<(typeof PLATFORM_KEYS)[number], boolean>;
          vi.mocked(getConfig).mockResolvedValue({ ...DEFAULT_CONFIG, platforms });
          try {
            for (const key of PLATFORM_KEYS)
              expect((await checkCanExtract(key)).canExtract).toBe(platforms[key]);
          } finally {
            vi.mocked(getConfig).mockResolvedValue(DEFAULT_CONFIG);
          }
        }
      ),
      { numRuns: 24 }
    );
  });

  it('R14: unknown storefronts stay local and inspect their fingerprint only once', async () => {
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    try {
      await fc.assert(
        fc.asyncProperty(fc.uuid(), async (id) => {
          const html = vi.fn(() => detectPlatformByHtml('<article>' + id + '</article>'));
          expect(
            (await getPageStatus('https://store.example/products/' + id, html)).platform
          ).toBeNull();
          expect(html).toHaveBeenCalledOnce();
          expect(network).not.toHaveBeenCalled();
        })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('reuses a fingerprint only while it still agrees with the serialized DOM', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.tuple(
          fc.constantFrom('attribute', 'script', 'template', 'replace', 'text', 'same'),
          fc.boolean()
        ),
        { minLength: 2, maxLength: 24 }
      ),
      async (changes) => {
        const doc = document.implementation.createHTMLDocument();
        const read = createDocumentPlatformReader(doc);
        for (const [change, yieldToObserver] of changes) {
          if (change === 'attribute') doc.body.setAttribute('data-image', 'cdn.myshopage.com');
          if (change === 'text') {
            if (!doc.body.firstChild || doc.body.firstChild.nodeType !== Node.TEXT_NODE)
              doc.body.prepend(doc.createTextNode(''));
            (doc.body.firstChild as Text).data = 'AmazonUI';
          }
          if (change === 'replace') doc.head.replaceChildren();
          if (change === 'script') {
            const script = doc.createElement('script');
            script.src = 'https://static.myshopline.com/app.js';
            doc.head.append(script);
          }
          if (change === 'template') {
            const template = doc.head.querySelector('template') ?? doc.createElement('template');
            if (!template.parentNode) doc.head.append(template);
            read();
            template.innerHTML = template.innerHTML ? '' : '<link href="/wp-content/app.css">';
          }
          if (yieldToObserver) await Promise.resolve();
          expect(read()).toBe(detectPlatformByHtml(doc.documentElement.outerHTML));
        }
      }
    ),
    { numRuns: 48 }
  );
});

it('rechecks a document that gains its first root after status is requested', () => {
  const doc = document.implementation.createHTMLDocument();
  const root = doc.documentElement;
  root.remove();
  const read = createDocumentPlatformReader(doc);
  expect(read()).toBeNull();
  root.innerHTML = '<head><script src="/cdn/shop/theme.js"></script></head>';
  doc.append(root);
  expect(read()).toBe('shopify');
});

it('R13/R14: cached fingerprints never freeze SPA eligibility or trigger unnecessary DOM reads', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.tuple(fc.boolean(), fc.boolean()), { minLength: 2, maxLength: 12 }),
      async (steps) => {
        const doc = document.implementation.createHTMLDocument();
        doc.head.innerHTML = '<script src="https://cdn.myshopage.com/app.js"></script>';
        const read = vi.fn(createDocumentPlatformReader(doc));
        for (const [enabled, known] of steps) {
          read.mockClear();
          const platforms = Object.fromEntries(
            PLATFORM_KEYS.map((key) => [key, enabled])
          ) as Record<(typeof PLATFORM_KEYS)[number], boolean>;
          vi.mocked(getConfig).mockResolvedValueOnce({ ...DEFAULT_CONFIG, platforms });
          expect(await getPageStatus('https://shop.example/about', read)).toMatchObject({
            canExtract: false,
            platform: null,
          });
          expect(read).not.toHaveBeenCalled();
          const url = known
            ? 'https://demo.myshopify.com/products/Item'
            : 'https://shop.example/products/Item';
          expect(await getPageStatus(url, read)).toMatchObject({
            url,
            platform: known ? 'shopify' : 'myshopage',
            canExtract: enabled,
          });
          expect(read).toHaveBeenCalledTimes(known ? 0 : 1);
        }
      }
    ),
    { numRuns: 28 }
  );
});
