import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { submitCreateProduct } from '../src/shared/api';
import { extractProduct } from '../src/shared/extract';
import { getPageStatus } from '../src/shared/platform';
import { DEFAULT_CONFIG, PLATFORM_KEYS, type PlatformKey } from '../src/shared/schema';
import { getConfig } from '../src/shared/storage';

vi.mock('../src/shared/storage', () => ({ getConfig: vi.fn() }));
vi.mock('../src/shared/logger', async (load) => ({
  ...(await load<typeof import('../src/shared/logger')>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const read = (path: string) => readFileSync(path, 'utf8');
const url = 'https://store.example/products/hat?ref=ad';

it('isolates platform extractors and forbids dynamic code in parsers', () => {
  const root = 'src/shared/extractors';
  const files = readdirSync(root).filter((file) => file.endsWith('.ts'));
  const adapters = PLATFORM_KEYS.map((key) => `${key === 'wordpress' ? 'jsonld' : key}.ts`);
  expect(files.sort()).toEqual([...adapters, 'helpers.ts'].sort());
  for (const file of files) {
    const tree = ts.createSourceFile(file, read(`${root}/${file}`), ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier;
        if (spec && ts.isStringLiteral(spec)) {
          const target = spec.text
            .split('/')
            .pop()!
            .replace(/\.[jt]s$/, '');
          expect(adapters, `${file} imports ${spec.text}`).not.toContain(`${target}.ts`);
          expect(spec.text, file).not.toMatch(/^(https?:|.*\/extract$)/);
        }
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const callee = node.expression;
        expect(callee.kind, file).not.toBe(ts.SyntaxKind.ImportKeyword);
        expect(callee.getText(tree), file).not.toMatch(/(^|\.)(eval|Function|require)$/);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
});

it('orders competing fingerprints without network probes', async () => {
  vi.mocked(getConfig).mockResolvedValue(DEFAULT_CONFIG);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const marks: [PlatformKey, string][] = [
    ['shopline', 'myshopline.com'],
    ['newshop', 'techcloudclub.com'],
    ['shopify', 'cdn.shopify.com'],
    ['wordpress', 'wp-content'],
    ['shadowshop', 'storedfilezone.com'],
    ['shoplazza', 'staticdj.com'],
    ['shopbase', 'thesitebase.net'],
    ['xshoppy', 'assets.example/liquid/buyer/'],
    ['myshopage', 'cdn.myshopage.com'],
    ['amazon', 'm.media-amazon.com'],
  ];
  let html = '';
  expect(await getPageStatus(url, '<head></head>')).toMatchObject({
    canExtract: false,
    platform: null,
  });
  for (const [platform, hint] of marks.reverse()) {
    html +=
      platform === 'wordpress'
        ? `<link href="/${hint}/a.css">`
        : `<script src="https://${hint}/a.js"></script>`;
    expect(await getPageStatus(url, `<head>${html}</head>`)).toMatchObject({
      platform,
      canExtract: true,
    });
  }
  const fingerprint = vi.fn(() => 'shopline' as const);
  expect((await getPageStatus('https://a.myshopify.com/products/hat', fingerprint)).platform).toBe(
    'shopify'
  );
  expect(
    (await getPageStatus('https://store.example/collections/all', fingerprint)).canExtract
  ).toBe(false);
  expect(fingerprint).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(PLATFORM_KEYS)('blocks disabled %s before DOM or network access', async (platform) => {
  const platforms = Object.fromEntries(
    PLATFORM_KEYS.map((key) => [key, key !== platform])
  ) as Record<PlatformKey, boolean>;
  vi.mocked(getConfig).mockResolvedValue({ ...DEFAULT_CONFIG, platforms });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const doc = document.implementation.createHTMLDocument();
  const query = vi.spyOn(doc, 'querySelector');
  const queryAll = vi.spyOn(doc, 'querySelectorAll');
  const status = await getPageStatus(url, () => platform);
  expect(status.canExtract).toBe(false);
  expect(status.reason).toBeTruthy();
  await expect(extractProduct(url, platform, doc)).rejects.toThrow(status.reason);
  expect(query).not.toHaveBeenCalled();
  expect(queryAll).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps JSON-LD fallback scoped and preserves platform identity', async () => {
  vi.mocked(getConfig).mockResolvedValue(DEFAULT_CONFIG);
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const doc = new DOMParser().parseFromString(
    '<script type="application/ld+json">{"@type":"Product","name":"Hat","offers":{"price":12}}</script>',
    'text/html'
  );
  for (const platform of ['wordpress', 'shopline'] as const) {
    expect(await extractProduct(url, platform, doc)).toMatchObject({
      platform,
      product: { title: 'Hat' },
    });
    expect(fetch).toHaveBeenCalledTimes(platform === 'wordpress' ? 0 : 1);
  }
  expect(fetch).toHaveBeenCalledWith(
    'https://store.example/api/product/products.json?handle=hat',
    expect.objectContaining({ credentials: 'same-origin' })
  );
  await expect(extractProduct(url, 'shopify', doc)).rejects.toThrow('offline');
});

it('sends one nested create with source IDs and no server fields', async () => {
  vi.mocked(getConfig).mockResolvedValue(DEFAULT_CONFIG);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        product: {
          id: 7,
          title: 'Hat',
          store_id: 12,
          user_id: 8,
          label: 'internal',
          status: 'draft',
          options: [{ id: 9, product_id: 7, name: 'Color', values: ['Red'] }],
          images: [{ id: 5, product_id: 7, attachment_id: 77, src: '//cdn.example/red.jpg' }],
          variants: [
            {
              id: 4,
              product_id: 7,
              image_id: 5,
              inventory_policy: 'deny',
              title: 'Red',
              option1: 'Red',
              price: 12,
            },
          ],
        },
      })
    )
    .mockResolvedValueOnce(Response.json({ product_id: 'new', log_id: 'log' }));
  vi.stubGlobal('fetch', fetch);
  const payload = await extractProduct(url, 'shopify', document);
  expect(fetch).toHaveBeenCalledWith(
    'https://store.example/products/hat.json',
    expect.objectContaining({ credentials: 'same-origin' })
  );
  await submitCreateProduct(payload, {
    ...DEFAULT_CONFIG.server,
    base: 'https://backend.example',
    secret: 'private',
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  const [endpoint, init] = fetch.mock.calls[1];
  expect(endpoint).toBe('https://backend.example/scheer/products');
  expect(init.method).toBe('POST');
  const headers = new Headers(init.headers);
  expect(headers.get('Authorization')).toBe('Bearer private');
  expect(headers.get('Content-Type')).toBe('application/json');
  expect(JSON.parse(init.body)).toEqual({
    platform: 'shopify',
    source_url: url,
    source_product_id: '7',
    product: {
      title: 'Hat',
      options: [{ name: 'Color', position: 1, values: ['Red'] }],
      images: [
        { source_image_id: '5', position: 1, src: 'https://cdn.example/red.jpg', type: 'image' },
      ],
      variants: [
        {
          source_variant_id: '4',
          source_image_id: '5',
          title: 'Red',
          position: 1,
          options: [{ name: 'Color', value: 'Red' }],
          price: '12.00',
          compare_at_price: '12.00',
          grams: 0,
          weight: null,
        },
      ],
    },
  });
});

it('resolves shared UI tokens and keeps extension spacing on the four-pixel grid', () => {
  const variables = read('src/shared/styles/variables.css');
  const page = read('src/shared/styles/page.css');
  expect(page).toContain("@import './variables.css'");
  const definitions = new Map(
    [...variables.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value])
  );
  expect(definitions.get('--color-warning')).toBe('#f4b400');
  expect(definitions.get('--color-success')).toBe('#0fa336');
  for (const view of ['popup', 'options', 'import']) {
    const css = read(`entrypoints/${view}/style.css`);
    expect(css).toContain("@import '../../src/shared/styles/page.css'");
    const refs = [...(page + css).matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]);
    expect(refs).toContain('--color-canvas');
    expect(refs).toContain('--font-sans');
    expect(refs).toContain('--space-md');
    for (const key of refs) {
      const value = definitions.get(key);
      expect(value, `${view} uses undefined ${key}`).toBeTruthy();
      if (key.startsWith('--space-')) {
        expect(value).toMatch(/^[1-9]\d*px$/);
        expect(Number.parseInt(value!, 10) % 4).toBe(0);
      }
    }
  }
});
