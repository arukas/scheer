import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '@/shared/schema';
import type { Config } from '@/shared/schema';
import type { ScheerMessage } from '@/shared/messaging';

const values = vi.hoisted(() => ({}) as Record<string, unknown>);
const fail = vi.hoisted(() => ({ history: false, configRead: false }));
vi.mock('wxt/sandbox', () => ({ defineBackground: (main: () => void) => ({ main }) }));
vi.mock('wxt/storage', () => ({
  storage: {
    defineItem: (key: string, options: { fallback: unknown }) => ({
      getValue: async () => {
        if (key === 'local:config' && fail.configRead)
          throw new Error('config storage unavailable');
        return structuredClone(values[key] ?? options.fallback);
      },
      setValue: async (value: unknown) => {
        if (key === 'local:history' && fail.history) throw new Error('storage quota exceeded');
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
    fail.history = false;
    fail.configRead = false;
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
  it('preserves server success and IDs when local history fails', async () => {
    fail.history = true;
    expect(await request({ type: 'CREATE_PRODUCT' })).toMatchObject({
      success: true,
      data: { product_id: 'product-1', log_id: 'log-1' },
      warning: expect.any(String),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('replies when a config storage read rejects', async () => {
    fail.configRead = true;
    expect(await request({ type: 'GET_CONFIG' })).toEqual({
      success: false,
      error: 'config storage unavailable',
    });
  });

  it('accepts sanitized content logs but rejects privileged writes from content', async () => {
    await request({
      type: 'SET_CONFIG',
      payload: {
        config: {
          ...storedConfig,
          debug: { ...DEFAULT_CONFIG.debug, enabled: true, persist: true },
        },
      },
    });
    expect(
      await request(
        {
          type: 'APPEND_DEBUG_LOG',
          payload: {
            entry: {
              timestamp: new Date().toISOString(),
              context: 'content',
              level: 'info',
              message: 'hello',
              payload: { secret: 'private' },
            },
          },
        },
        pageStatus.url
      )
    ).toEqual({ success: true });
    expect(values['local:debug_logs']).toMatchObject({
      entries: [{ message: 'hello', payload: { secret: '<redacted>' } }],
    });
    expect(await request({ type: 'CLEAR_DEBUG_LOGS' }, pageStatus.url)).toMatchObject({
      success: false,
    });
    expect(values['local:debug_logs']).toMatchObject({ entries: [{ message: 'hello' }] });
  });

  it('returns extraction errors without submitting a product', async () => {
    vi.mocked(chrome.tabs.sendMessage).mockResolvedValueOnce(pageStatus).mockResolvedValueOnce({
      success: false,
      error: 'JSON-LD 范围报价暂不支持',
    });
    expect(await request({ type: 'CREATE_PRODUCT' })).toMatchObject({
      success: false,
      error: 'JSON-LD 范围报价暂不支持',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not query an unresolved backend target', async () => {
    values['local:config'] = structuredClone(DEFAULT_CONFIG);
    expect(await request({ type: 'REFRESH_TOKEN_STATUS' })).toMatchObject({ success: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { server: { base: 'http://public.example.test' } },
    { server: { current_user_endpoint: '//collector.example.test/me' } },
    { debug: { maxEntries: -1 } },
    { server: { timeout_ms: 0 } },
    { server: { headers: { 'X-Private': 1 } } },
  ])('rejects invalid formal writes without changing stored config: %j', async (input) => {
    expect(
      await request({ type: 'SET_CONFIG', payload: { config: input as unknown as Config } })
    ).toMatchObject({ success: false });
    expect(values['local:config']).toEqual(storedConfig);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('invalidates token cache and ignores an old in-flight refresh after config changes', async () => {
    values['local:token_status'] = { expires_at: null, checked_at: 'old' };
    let release!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const refresh = request({ type: 'REFRESH_TOKEN_STATUS' });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await request({
      type: 'SET_CONFIG',
      payload: {
        config: {
          ...storedConfig,
          server: { ...storedConfig.server, secret: 'new-placeholder-secret' },
        },
      },
    });
    const cacheAfterSave = values['local:token_status'];
    release(new Response(JSON.stringify({ token_expires_at: '2030-01-01T00:00:00Z' })));
    await refresh;
    expect(cacheAfterSave).toBeUndefined();
    expect(values['local:token_status']).toBeUndefined();
  });

  it.each([
    { current_user_endpoint: '/new/me' },
    { create_product_endpoint: '/new/products' },
    { secret_header: 'X-Credential' },
    { secret_prefix: '' },
    { headers: { 'X-Private': 'new-value' } },
  ])('invalidates token cache when request/auth configuration changes: %j', async (server) => {
    values['local:token_status'] = { expires_at: null, checked_at: 'old' };
    expect(
      await request({
        type: 'SET_CONFIG',
        payload: {
          config: {
            ...storedConfig,
            server: { ...storedConfig.server, ...server },
          },
        },
      })
    ).toMatchObject({ success: true });
    expect(values['local:token_status']).toBeUndefined();
  });

  it('keeps a valid cache and existing credentials when saving only local preferences', async () => {
    const cached = { expires_at: null, checked_at: 'old' };
    values['local:token_status'] = cached;
    expect(
      await request({
        type: 'SET_CONFIG',
        payload: {
          config: {
            debug: { enabled: true },
          } as Config,
        },
      })
    ).toMatchObject({ success: true });
    expect(values['local:token_status']).toEqual(cached);
    expect(values['local:config']).toMatchObject({
      server: storedConfig.server,
      debug: { enabled: true },
    });
  });

  it('preserves the primary error when failure history also fails', async () => {
    fail.history = true;
    vi.mocked(fetch).mockRejectedValueOnce(new Error('primary request failed'));
    expect(await request({ type: 'CREATE_PRODUCT' })).toEqual({
      success: false,
      error: 'primary request failed',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([200, 500])(
    'keeps the starting page for history after tab switching (%s)',
    async (status) => {
      vi.mocked(fetch).mockImplementationOnce(async () => {
        vi.mocked(chrome.tabs.query).mockResolvedValue([
          { id: 2, url: 'https://other.example/products/next' } as chrome.tabs.Tab,
        ]);
        vi.mocked(chrome.tabs.sendMessage).mockResolvedValue({
          ...pageStatus,
          url: 'https://other.example/products/next',
        });
        return new Response(
          JSON.stringify({ product_id: 'product-1', log_id: 'log-1', message: 'failed' }),
          { status }
        );
      });
      await request({ type: 'CREATE_PRODUCT' });
      expect(values['local:history']).toMatchObject([
        {
          source_url: pageStatus.url,
          platform: 'shopify',
          status: status === 200 ? 'success' : 'failed',
        },
      ]);
      expect(chrome.tabs.query).toHaveBeenCalledTimes(1);
    }
  );
});
