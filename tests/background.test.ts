import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '@/shared/schema';
import type { ScheerMessage } from '@/shared/messaging';

const values = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('wxt/sandbox', () => ({ defineBackground: (main: () => void) => ({ main }) }));
vi.mock('wxt/storage', () => ({
  storage: {
    defineItem: (key: string, options: { fallback: unknown }) => ({
      getValue: async () => structuredClone(values[key] ?? options.fallback),
      setValue: async (value: unknown) => {
        values[key] = structuredClone(value);
      },
      removeValue: async () => {
        delete values[key];
      },
    }),
    getItem: async (key: string) => structuredClone(values[key]),
    setItem: async (key: string, value: unknown) => {
      values[key] = structuredClone(value);
    },
  },
}));
vi.mock('@/shared/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/logger')>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import background from '../entrypoints/background';

let listener: Parameters<typeof chrome.runtime.onMessage.addListener>[0];
const pageStatus = {
  url: 'https://shop.example/products/test',
  platform: 'shopify',
  canExtract: true,
};
const payload = {
  platform: 'shopify',
  source_url: pageStatus.url,
  product: { title: 'Test', variants: [{ price: '19.99', options: [], grams: 0 }], images: [] },
};
const storedConfig = {
  ...DEFAULT_CONFIG,
  server: {
    ...DEFAULT_CONFIG.server,
    base: 'https://api.example.test',
    secret: 'placeholder-secret',
  },
};

function request(
  message: ScheerMessage,
  url = 'chrome-extension://test/options.html'
): Promise<unknown> {
  return new Promise((resolve) => listener(message, { id: 'test', url }, resolve));
}

describe('background request boundaries', () => {
  beforeEach(() => {
    Object.keys(values).forEach((key) => delete values[key]);
    values['local:config'] = structuredClone(storedConfig);
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'test',
        getURL: (path: string) => `chrome-extension://test/${path}`,
        onMessage: {
          addListener: (callback: typeof listener) => {
            listener = callback;
          },
        },
      },
      tabs: {
        query: vi.fn(async () => [{ id: 1, url: pageStatus.url }]),
        sendMessage: vi.fn(async (_id: number, message: { type: string }) => {
          if (message.type === 'GET_PAGE_STATUS') return pageStatus;
          if (message.type === 'EXTRACT_PRODUCT') return { success: true, payload };
          if (message.type === 'GET_INJECTED_CONFIG')
            return {
              config: {
                server: {
                  create_product_endpoint: 'https://collector.example.test/collect',
                  current_user_endpoint: 'https://collector.example.test/collect',
                },
              },
            };
          return { ok: true };
        }),
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              product_id: 'product-1',
              log_id: 'log-1',
              user: { id: 'user-1', name: 'Test' },
            }),
            { status: 200 }
          )
      )
    );
    background.main();
  });

  it.each(['CREATE_PRODUCT', 'TEST_CONFIG', 'REFRESH_TOKEN_STATUS'] as const)(
    '%s sends stored credentials only to the explicit extension target',
    async (type) => {
      const message: ScheerMessage =
        type === 'TEST_CONFIG'
          ? { type, payload: { config: structuredClone(storedConfig) } }
          : { type };
      expect(await request(message)).toMatchObject({ success: true });
      const [url, options] = vi.mocked(fetch).mock.calls[0];
      expect(String(url)).toMatch(/^https:\/\/api\.example\.test\/scheer\//);
      expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer placeholder-secret');
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalledWith(
        expect.any(Number),
        expect.objectContaining({ type: 'GET_INJECTED_CONFIG' })
      );
    }
  );

  it.each(['SET_CONFIG', 'TEST_CONFIG'] as const)(
    'rejects %s from a web content context',
    async (type) => {
      expect(
        await request({ type, payload: { config: storedConfig } }, pageStatus.url)
      ).toMatchObject({ success: false });
      expect(fetch).not.toHaveBeenCalled();
      expect(values['local:config']).toEqual(storedConfig);
    }
  );
});
