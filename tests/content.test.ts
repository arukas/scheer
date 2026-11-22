import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, PLATFORM_KEYS } from '@/shared/schema';

const config = vi.hoisted(() => vi.fn());
vi.mock('wxt/sandbox', () => ({ defineContentScript: (options: unknown) => options }));
vi.mock('@/shared/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/shared/storage', () => ({ getConfig: config }));
import content from '../entrypoints/content';

let listener: Parameters<typeof chrome.runtime.onMessage.addListener>[0];
const request = (platform: string) =>
  new Promise((resolve) =>
    listener({ type: 'EXTRACT_PRODUCT', payload: { platform } }, { id: 'test' }, resolve)
  );

beforeEach(async () => {
  delete (window as unknown as Record<string, unknown>).__SCHEER_CONTENT_INITIALIZED__;
  document.head.innerHTML = '';
  window.history.replaceState(null, '', '/');
  config.mockResolvedValue(structuredClone(DEFAULT_CONFIG));
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage: {
        addListener: (callback: typeof listener) => {
          listener = callback;
        },
      },
    },
  });
  vi.stubGlobal('fetch', vi.fn());
  await content.main({} as NonNullable<Parameters<typeof content.main>[0]>);
});

it('does not serialize the DOM for pages outside product scope', async () => {
  const readOuterHtml = vi.fn(() => '<html><body>ignored</body></html>');
  Object.defineProperty(document.documentElement, 'outerHTML', {
    configurable: true,
    get: readOuterHtml,
  });

  try {
    const response = await new Promise((resolve) =>
      listener({ type: 'GET_PAGE_STATUS' }, { id: 'test' }, resolve)
    );
    expect(response).toMatchObject({ canExtract: false, platform: null });
    expect(readOuterHtml).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document.documentElement, 'outerHTML');
  }
});

it.each(PLATFORM_KEYS)(
  'rejects direct extraction messages for disabled %s before any adapter runs',
  async (platform) => {
    config.mockResolvedValue({
      ...DEFAULT_CONFIG,
      platforms: Object.fromEntries(PLATFORM_KEYS.map((key) => [key, key !== platform])),
    });
    expect(await request(platform)).toMatchObject({
      success: false,
      error: 'platformDisabled',
    });
    expect(fetch).not.toHaveBeenCalled();
  }
);

it('keeps all platforms available for old configs without a platform map', async () => {
  const script = document.createElement('script');
  script.type = 'application/ld+json';
  script.textContent = JSON.stringify({
    '@type': 'Product',
    name: 'Default',
    offers: { '@type': 'Offer', price: 19.99 },
  });
  document.head.append(script);
  expect(await request('wordpress')).toMatchObject({
    success: true,
    payload: { product: { title: 'Default' } },
  });
});
