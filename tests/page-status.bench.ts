import { bench, describe, expect, vi } from 'vitest';
import {
  getPageStatus,
  isAllowedProductUrl,
  detectPlatformByUrl,
  detectPlatformByHtml,
  createDocumentPlatformReader,
} from '@/shared/platform';
import { DEFAULT_CONFIG } from '@/shared/schema';

vi.mock('@/shared/storage', () => ({ getConfig: async () => DEFAULT_CONFIG }));

// Real DOM serialization in jsdom; no storage IPC, tab messaging or network.
for (const rows of [50, 5000]) {
  const doc = document.implementation.createHTMLDocument();
  doc.head.innerHTML = '<script src="/cdn/shop/theme.js"></script>';
  doc.body.innerHTML =
    '<article><a href="/products/item">Product</a><span>19.99</span></article>'.repeat(rows);
  const html = () => doc.documentElement.outerHTML;
  for (const host of ['demo.myshopify.com', 'store.example']) {
    const url = 'https://' + host + '/products/test';
    const eager = () => getPageStatus(url, isAllowedProductUrl(url) ? html() : undefined);
    const guarded = () =>
      getPageStatus(
        url,
        isAllowedProductUrl(url) && !detectPlatformByUrl(url) ? html() : undefined
      );
    const lazy = () => getPageStatus(url, () => detectPlatformByHtml(html()));
    const read = createDocumentPlatformReader(doc);
    const cached = () => getPageStatus(url, read);
    describe(host + ', ' + rows + ' product cards', () => {
      const options = { time: 300, warmupTime: 100, iterations: 8 };
      bench(
        'serialize DOM',
        () => {
          void html();
        },
        options
      );
      bench(
        'original page status',
        async () => {
          await eager();
        },
        options
      );
      bench(
        'guard DOM at caller',
        async () => {
          await guarded();
        },
        options
      );
      bench(
        'lazy DOM in page status',
        async () => {
          await lazy();
        },
        options
      );
      bench(
        'cached fingerprint',
        async () => {
          await cached();
        },
        options
      );
      bench(
        'cached fingerprint after mutation',
        async () => {
          doc.body.toggleAttribute('hidden');
          await cached();
        },
        options
      );
    });
    const expected = await eager();
    expect(expected).toMatchObject({ platform: 'shopify', canExtract: true });
    expect(await guarded()).toEqual(expected);
    expect(await lazy()).toEqual(expected);
    expect(await cached()).toEqual(expected);
  }
}
