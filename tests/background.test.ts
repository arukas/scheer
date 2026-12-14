import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, PLATFORM_KEYS } from '@/shared/schema';
import type { Config } from '@/shared/schema';
import type { ScheerMessage } from '@/shared/messaging';
import { webcrypto } from 'node:crypto';

const values = vi.hoisted(() => ({}) as Record<string, unknown>);
const fail = vi.hoisted(() => ({ history: false, configRead: false, pendingWrite: false }));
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
        if (key === 'session:pendingExternalConfigImport' && fail.pendingWrite) {
          fail.pendingWrite = false;
          throw new Error('session quota');
        }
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

let listener: (
  input: unknown,
  sender: chrome.runtime.MessageSender,
  reply: (response: unknown) => void
) => boolean | void;
let windowRemoved: (windowId: number) => void;
const pendingKey = 'session:pendingExternalConfigImport';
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
  message: unknown,
  url = 'chrome-extension://test/options.html',
  context: Partial<chrome.runtime.MessageSender> = {}
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (listener(message, { id: 'test', url, ...context }, resolve) === false)
      reject(new Error('Unhandled request'));
  });
}

function propose(
  config: unknown = { server: { secret: 'imported-secret' } },
  requestId = 'same-id'
) {
  return request(
    {
      type: 'REQUEST_CONFIG_IMPORT',
      payload: {
        sourceOrigin: 'https://admin.example.test',
        request: {
          protocol: 'scheer-config-import',
          version: 1,
          type: 'REQUEST_CONFIG_IMPORT',
          requestId,
          timestamp: Date.now(),
          config,
        },
      },
    },
    'chrome-extension://test/bridge.html',
    { frameId: 1, tab: { id: 1 } as chrome.tabs.Tab }
  );
}

function importAction(type: string, generation: string, extra = {}, windowId = 42) {
  return request(
    { type, payload: { generation, ...extra } },
    `chrome-extension://test/import.html?generation=${generation}`,
    { tab: { windowId } as chrome.tabs.Tab }
  );
}

function generation() {
  return (values[pendingKey] as { generation: string }).generation;
}

describe('background request boundaries', () => {
  beforeEach(() => {
    Object.keys(values).forEach((key) => delete values[key]);
    fail.history = false;
    fail.configRead = false;
    fail.pendingWrite = false;
    vi.stubGlobal('crypto', webcrypto);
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
      windows: {
        create: vi.fn(async () => ({ id: 42 })),
        get: vi.fn(async (id: number) => ({ id })),
        remove: vi.fn(async () => {}),
        onRemoved: {
          addListener: (callback: typeof windowRemoved) => {
            windowRemoved = callback;
          },
        },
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

  it('accepts Base64 configuration through the bridge import flow', async () => {
    const encoded = btoa(
      JSON.stringify({
        server: { base: 'https://api.example.test', secret: 'base64-secret' },
      })
    );

    expect(await propose(encoded)).toEqual({ success: true });
    expect(values[pendingKey]).toMatchObject({
      config: { server: { base: 'https://api.example.test', secret: 'base64-secret' } },
    });
  });

  it('serializes concurrent imports and stores pending before opening the sole window', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(chrome.windows.create).mockImplementationOnce(async (options) => {
      expect(values[pendingKey]).toMatchObject({ requestId: 'A', generation: expect.any(String) });
      expect(options?.url).toBe(`chrome-extension://test/import.html?generation=${generation()}`);
      await gate;
      return { id: 42 } as chrome.windows.Window;
    });
    const a = propose(undefined, 'A');
    await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledTimes(1));
    const b = propose(undefined, 'B');
    expect(await b).toMatchObject({ success: false, code: 'IMPORT_BUSY' });
    release();
    expect(await a).toEqual({ success: true });
    expect(chrome.windows.create).toHaveBeenCalledTimes(1);
  });

  it('rolls back an opening failure and accepts the next request', async () => {
    vi.mocked(chrome.windows.create).mockRejectedValueOnce(new Error('window failed'));
    expect(await propose()).toMatchObject({ success: false, error: 'window failed' });
    expect(values[pendingKey]).toBeUndefined();
    expect(await propose()).toEqual({ success: true });
  });

  it('opens no window if initial pending storage fails', async () => {
    fail.pendingWrite = true;
    expect(await propose()).toMatchObject({ success: false, error: 'session quota' });
    expect(chrome.windows.create).not.toHaveBeenCalled();
  });

  it('closes only its window if the window-id update fails', async () => {
    vi.mocked(chrome.windows.create).mockImplementationOnce(async () => {
      fail.pendingWrite = true;
      return { id: 42 } as chrome.windows.Window;
    });
    expect(await propose()).toMatchObject({ success: false, error: 'session quota' });
    expect(chrome.windows.remove).toHaveBeenCalledWith(42);
    expect(values[pendingKey]).toBeUndefined();
  });

  it('binds cancellation and confirmation to extension generations, even with repeated requestId', async () => {
    await propose();
    const old = generation();
    expect(await importAction('CANCEL_CONFIG_IMPORT', old)).toEqual({ success: true });
    await propose();
    const latest = generation();
    expect(latest).not.toBe(old);
    expect(await importAction('CANCEL_CONFIG_IMPORT', old)).toMatchObject({ success: false });
    expect(
      await importAction('CONFIRM_CONFIG_IMPORT', old, { fingerprint: '0'.repeat(64) })
    ).toMatchObject({ success: false });
    expect(generation()).toBe(latest);
    expect(values['local:config']).toEqual(storedConfig);
  });

  it('rejects a confirmation page in another window', async () => {
    await propose();
    expect(await importAction('GET_IMPORT_PREVIEW', generation(), {}, 43)).toMatchObject({
      success: false,
    });
    expect(values[pendingKey]).toBeDefined();
  });

  it('preserves unrelated settings saved after the preview', async () => {
    await propose();
    const gen = generation();
    const preview = (await importAction('GET_IMPORT_PREVIEW', gen)) as { fingerprint: string };
    await request({
      type: 'SET_CONFIG',
      payload: { config: { ...storedConfig, debug: { ...storedConfig.debug, maxEntries: 777 } } },
    });
    expect(
      await importAction('CONFIRM_CONFIG_IMPORT', gen, { fingerprint: preview.fingerprint })
    ).toEqual({ status: 'saved' });
    expect(values['local:config']).toMatchObject({
      server: { secret: 'imported-secret' },
      debug: { maxEntries: 777 },
    });
    expect(values[pendingKey]).toBeUndefined();
  });

  it('refreshes a changed sensitive preview and requires another confirmation', async () => {
    await propose();
    const gen = generation();
    const preview = (await importAction('GET_IMPORT_PREVIEW', gen)) as { fingerprint: string };
    await request({
      type: 'SET_CONFIG',
      payload: {
        config: {
          ...storedConfig,
          server: { ...storedConfig.server, base: 'https://latest.example.test' },
        },
      },
    });
    const changed = (await importAction('CONFIRM_CONFIG_IMPORT', gen, {
      fingerprint: preview.fingerprint,
    })) as { status: string; preview: { fingerprint: string } };
    expect(changed.status).toBe('preview_changed');
    expect(values['local:config']).toMatchObject({ server: { secret: 'placeholder-secret' } });
    expect(
      await importAction('CONFIRM_CONFIG_IMPORT', gen, { fingerprint: changed.preview.fingerprint })
    ).toEqual({ status: 'saved' });
    expect(values['local:config']).toMatchObject({
      server: { base: 'https://latest.example.test', secret: 'imported-secret' },
    });
  });

  it('expires matching pending and does not let an old expired page clear the next request', async () => {
    await propose();
    const old = generation();
    (values[pendingKey] as { expiresAt: number }).expiresAt = Date.now() - 1;
    expect(await importAction('GET_IMPORT_PREVIEW', old)).toBeNull();
    expect(values[pendingKey]).toBeUndefined();
    await propose();
    expect(await importAction('GET_IMPORT_PREVIEW', old)).toBeNull();
    expect(values[pendingKey]).toBeDefined();
  });

  it('cleans up closed windows without clearing a later request', async () => {
    await propose();
    windowRemoved(42);
    await vi.waitFor(() => expect(values[pendingKey]).toBeUndefined());
    vi.mocked(chrome.windows.create).mockImplementationOnce(
      async () => ({ id: 43 }) as chrome.windows.Window
    );
    await propose();
    windowRemoved(42);
    await request({ type: 'GET_CONFIG' });
    expect(values[pendingKey]).toMatchObject({ windowId: 43 });
  });

  it.each([{}, { server: { base: 'http://public.example.test' } }])(
    'revalidates bridge config at the background boundary: %j',
    async (config) => {
      expect(await propose(config)).toMatchObject({ success: false });
      expect(chrome.windows.create).not.toHaveBeenCalled();
    }
  );

  it('rejects an imported request-origin change without an explicit secret before opening', async () => {
    expect(
      await propose({ server: { current_user_endpoint: 'https://other.example.test/me' } })
    ).toMatchObject({ success: false });
    expect(chrome.windows.create).not.toHaveBeenCalled();
    expect(values['local:config']).toEqual(storedConfig);
  });

  it('rejects import requests from other extension contexts and private reads from bridge', async () => {
    expect(
      await request({
        type: 'REQUEST_CONFIG_IMPORT',
        payload: { sourceOrigin: 'https://admin.example.test', request: {} },
      })
    ).toMatchObject({ success: false });
    expect(
      await request({ type: 'GET_CONFIG' }, 'chrome-extension://test/bridge.html')
    ).toMatchObject({ success: false });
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

  it('reinjects a missing content script and retries the page status request', async () => {
    const executeScript = vi.fn().mockResolvedValue([]);
    Object.assign(chrome, { scripting: { executeScript } });
    vi.mocked(chrome.tabs.sendMessage)
      .mockRejectedValueOnce(new Error('Receiving end does not exist'))
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce(pageStatus);

    expect(await request({ type: 'GET_PAGE_STATUS' })).toMatchObject(pageStatus);
    expect(executeScript).toHaveBeenCalledWith({
      target: { tabId: 1 },
      files: ['content-scripts/content.js'],
    });
    expect(chrome.tabs.sendMessage).toHaveBeenNthCalledWith(2, 1, { type: 'PING' });
    expect(chrome.tabs.sendMessage).toHaveBeenNthCalledWith(3, 1, {
      type: 'GET_PAGE_STATUS',
    });
  });

  it('uses HTML fingerprint detection for product pages when content messaging fails', async () => {
    const executeScript = vi.fn().mockResolvedValue([
      {
        result: '<html><head><link href="https://example.com/wp-content/theme.css"></head></html>',
      },
    ]);
    Object.assign(chrome, { scripting: { executeScript } });
    vi.mocked(chrome.tabs.sendMessage).mockRejectedValue(new Error('content unavailable'));

    expect(await request({ type: 'GET_PAGE_STATUS' })).toMatchObject({
      url: pageStatus.url,
      platform: 'wordpress',
      canExtract: true,
    });
    expect(executeScript).toHaveBeenCalledOnce();
  });

  it('skips the HTML fallback for non-product pages when content messaging fails', async () => {
    const executeScript = vi.fn().mockRejectedValue(new Error('scripting unavailable'));
    Object.assign(chrome, { scripting: { executeScript } });
    vi.mocked(chrome.tabs.query).mockResolvedValue([
      { id: 1, url: 'https://example.com/' } as chrome.tabs.Tab,
    ]);
    vi.mocked(chrome.tabs.sendMessage).mockRejectedValue(new Error('content unavailable'));

    expect(await request({ type: 'GET_PAGE_STATUS' })).toMatchObject({
      url: 'https://example.com/',
      platform: null,
      canExtract: false,
    });
    expect(executeScript).not.toHaveBeenCalled();
  });

  it('blocks status and creation when a stale content script reports a disabled platform as available', async () => {
    values['local:config'] = {
      ...storedConfig,
      platforms: Object.fromEntries(PLATFORM_KEYS.map((key) => [key, key !== 'shopify'])),
    };
    expect(await request({ type: 'GET_PAGE_STATUS' })).toMatchObject({
      platform: 'shopify',
      canExtract: false,
      reason: 'platformDisabled',
    });
    expect(await request({ type: 'CREATE_PRODUCT' })).toMatchObject({
      success: false,
      error: 'platformDisabled',
    });
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({ type: 'EXTRACT_PRODUCT' })
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rechecks the platform before submitting if it was disabled during extraction', async () => {
    vi.mocked(chrome.tabs.sendMessage).mockImplementation(async (_tabId, message) => {
      if ((message as { type: string }).type === 'EXTRACT_PRODUCT') {
        values['local:config'] = {
          ...storedConfig,
          platforms: Object.fromEntries(PLATFORM_KEYS.map((key) => [key, key !== 'shopify'])),
        };
        return { success: true, payload };
      }
      return pageStatus;
    });
    expect(await request({ type: 'CREATE_PRODUCT' })).toMatchObject({
      success: false,
      error: 'platformDisabled',
    });
    expect(fetch).not.toHaveBeenCalled();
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

  it('never submits a different product after navigation between status and extraction', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uuid(), async (id) => {
        vi.mocked(chrome.tabs.sendMessage)
          .mockResolvedValueOnce(pageStatus)
          .mockResolvedValueOnce({
            success: true,
            payload: { ...payload, source_url: 'https://shop.example/products/' + id },
          });
        expect(await request({ type: 'CREATE_PRODUCT' })).toMatchObject({ success: false });
        expect(fetch).not.toHaveBeenCalled();
      }),
      { numRuns: 20 }
    );
  });

  it('R03: local history outcomes never change the single remote create outcome', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.boolean(),
        fc.boolean(),
        async (id, success, brokenHistory) => {
          fail.history = brokenHistory;
          vi.mocked(fetch)
            .mockClear()
            .mockResolvedValueOnce(
              new Response(
                JSON.stringify(success ? { product_id: id, log_id: 'log-' + id } : { message: id }),
                { status: success ? 200 : 409 }
              )
            );
          const reply = await request({ type: 'CREATE_PRODUCT' });
          expect(reply).toMatchObject(
            success
              ? { success: true, data: { product_id: id, log_id: 'log-' + id } }
              : { success: false, error: expect.stringContaining(id) }
          );
          expect(fetch).toHaveBeenCalledOnce();
        }
      ),
      { numRuns: 32 }
    );
  });

  it('R09: a burst of import requests owns one window until its generation is cancelled', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 2, maxLength: 12 }),
        async (ids) => {
          vi.mocked(chrome.windows.create).mockClear();
          const results = await Promise.all(ids.map((id) => propose(undefined, 'request-' + id)));
          expect(results[0]).toEqual({ success: true });
          for (const busy of results.slice(1))
            expect(busy).toMatchObject({ success: false, code: 'IMPORT_BUSY' });
          expect(chrome.windows.create).toHaveBeenCalledOnce();
          const gen = generation();
          expect(await importAction('CANCEL_CONFIG_IMPORT', 'old-' + gen)).toMatchObject({
            success: false,
          });
          expect(generation()).toBe(gen);
          expect(await importAction('CANCEL_CONFIG_IMPORT', gen)).toMatchObject({ success: true });
        }
      ),
      { numRuns: 24 }
    );
  });

  it('R07: late token responses cannot repopulate the cache after switching away and back', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uuid(), async (suffix) => {
        const current = structuredClone(storedConfig);
        values['local:config'] = current;
        let release!: (value: Response) => void;
        let started!: () => void;
        const waiting = new Promise<void>((done) => {
          started = done;
        });
        vi.mocked(fetch).mockImplementationOnce(
          () =>
            new Promise<Response>((done) => {
              release = done;
              started();
            })
        );
        const pending = request({ type: 'REFRESH_TOKEN_STATUS' });
        await waiting;
        for (const secret of [suffix, current.server.secret]) {
          expect(
            await request({ type: 'SET_CONFIG', payload: { config: { server: { secret } } } })
          ).toMatchObject({ success: true });
        }
        release(new Response(JSON.stringify({ token_expires_at: '2030-01-01T00:00:00Z' })));
        await pending;
        expect(values['local:token_status']).toBeUndefined();
      }),
      { numRuns: 24 }
    );
  });

  it('uses the URL fallback for known stores without extracting the DOM', async () => {
    const executeScript = vi.fn();
    Object.assign(chrome, { scripting: { executeScript } });
    vi.mocked(chrome.tabs.query).mockResolvedValue([
      { id: 1, url: 'https://demo.myshopify.com/products/test' } as chrome.tabs.Tab,
    ]);
    vi.mocked(chrome.tabs.sendMessage).mockRejectedValue(new Error('content unavailable'));
    expect(await request({ type: 'GET_PAGE_STATUS' })).toMatchObject({
      platform: 'shopify',
      canExtract: true,
    });
    expect(executeScript).not.toHaveBeenCalled();
  });

  it('R09: only the first terminal action consumes a preview, even with stale replays', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.array(fc.boolean(), { minLength: 2, maxLength: 9 }),
        async (secret, confirmations) => {
          values['local:config'] = structuredClone(storedConfig);
          expect(await propose({ server: { secret } })).toEqual({ success: true });
          const gen = generation();
          const { fingerprint } = (await importAction('GET_IMPORT_PREVIEW', gen)) as {
            fingerprint: string;
          };
          const actions = confirmations.map((confirm) =>
            importAction(
              confirm ? 'CONFIRM_CONFIG_IMPORT' : 'CANCEL_CONFIG_IMPORT',
              gen,
              confirm ? { fingerprint } : {}
            )
          );
          const [winner, ...rest] = await Promise.all(actions);
          expect(winner).toEqual(confirmations[0] ? { status: 'saved' } : { success: true });
          for (const reply of rest)
            expect(reply).toMatchObject({ success: false, code: 'REQUEST_EXPIRED' });
          expect(values[pendingKey]).toBeUndefined();
          expect(values['local:config']).toMatchObject({
            server: { secret: confirmations[0] ? secret : storedConfig.server.secret },
          });
          await propose();
          const next = generation();
          expect(next).not.toBe(gen);
          const replay = await Promise.all([
            importAction('CONFIRM_CONFIG_IMPORT', gen, { fingerprint }),
            importAction('CANCEL_CONFIG_IMPORT', gen),
          ]);
          for (const reply of replay) expect(reply).toMatchObject({ success: false });
          expect(generation()).toBe(next);
          await importAction('CANCEL_CONFIG_IMPORT', next);
        }
      ),
      { numRuns: 24 }
    );
  });

  it('R03/R08: scheduled remote completions preserve IDs, warnings and history cardinality', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(fc.boolean(), { minLength: 2, maxLength: 7 }),
        fc.boolean(),
        async (scheduler, outcomes, broken) => {
          values['local:history'] = [];
          fail.history = broken;
          const network = vi.mocked(fetch).mockClear();
          let ready!: () => void;
          const started = new Promise<void>((resolve) => {
            ready = resolve;
          });
          outcomes.forEach((ok, i) =>
            network.mockImplementationOnce(() => {
              const id = 'item-' + i;
              const response = scheduler.schedule(
                Promise.resolve(
                  new Response(
                    JSON.stringify(ok ? { product_id: id, log_id: 'log-' + i } : { message: id }),
                    { status: ok ? 200 : 409 }
                  )
                ),
                id
              );
              if (i === outcomes.length - 1) ready();
              return response;
            })
          );
          const replies = Promise.all(outcomes.map(() => request({ type: 'CREATE_PRODUCT' })));
          await started;
          await scheduler.waitAll();
          const results = await replies;
          expect(network).toHaveBeenCalledTimes(outcomes.length);
          outcomes.forEach((ok, i) => {
            const id = 'item-' + i;
            expect(results[i]).toMatchObject(
              ok
                ? { success: true, data: { product_id: id, log_id: 'log-' + i } }
                : { success: false, error: expect.stringContaining(id) }
            );
            expect(Boolean((results[i] as { warning?: string }).warning)).toBe(ok && broken);
          });
          const history = values['local:history'] as { status: string; product_id?: string }[];
          expect(history).toHaveLength(broken ? 0 : outcomes.length);
          expect(
            history
              .filter((h) => h.status === 'success')
              .map((h) => h.product_id)
              .sort()
          ).toEqual(broken ? [] : outcomes.flatMap((ok, i) => (ok ? ['item-' + i] : [])));
        }
      ),
      { numRuns: 24 }
    );
  });

  it('R07: only the current refresh commits across scheduled A-B-A completions', async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), fc.uuid(), async (scheduler, id) => {
        const requests: Promise<unknown>[] = [];
        for (const [index, secret] of [
          storedConfig.server.secret,
          id,
          storedConfig.server.secret,
        ].entries()) {
          const save = await request({
            type: 'SET_CONFIG',
            payload: { config: { server: { secret } } },
          });
          expect(save).toMatchObject({ success: true });
          let started!: () => void;
          const ready = new Promise<void>((resolve) => {
            started = resolve;
          });
          vi.mocked(fetch).mockImplementationOnce(() => {
            const token_expires_at = '203' + index + '-01-01T00:00:00Z';
            const response = scheduler.schedule(
              Promise.resolve(new Response(JSON.stringify({ token_expires_at }))),
              String(index)
            );
            started();
            return response;
          });
          requests.push(request({ type: 'REFRESH_TOKEN_STATUS' }));
          await ready;
        }
        expect(
          await request({ type: 'SET_CONFIG', payload: { config: { ui: { brand_name: id } } } })
        ).toMatchObject({ success: true });
        await scheduler.waitAll();
        const replies = await Promise.all(requests);
        expect(replies).toMatchObject([{ success: false }, { success: false }, { success: true }]);
        expect(values['local:token_status']).toEqual((replies[2] as { data: unknown }).data);
        expect(values['local:token_status']).toMatchObject({
          expires_at: expect.stringContaining('2032-01-01'),
        });
      }),
      { numRuns: 24 }
    );
  });

  it('R01/R07: web messages cannot race a refresh into using page configuration', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uuid(), fc.boolean(), async (id, first) => {
        const base = 'https://shop-' + id + '.example';
        const config = { ...storedConfig, server: { ...storedConfig.server, base, secret: id } };
        vi.mocked(fetch).mockClear();
        const writes = ['SET_CONFIG', 'TEST_CONFIG'].map(
          (type) => () => request({ type, payload: { config } }, base + '/products/item')
        );
        const refresh = () => request({ type: 'REFRESH_TOKEN_STATUS' });
        const results = await Promise.all(
          (first ? [refresh, ...writes] : [...writes, refresh]).map((run) => run())
        );
        expect(results.filter((r) => (r as { success: boolean }).success)).toHaveLength(1);
        expect(values['local:config']).toEqual(storedConfig);
        expect(fetch).toHaveBeenCalledOnce();
        const [target, init] = vi.mocked(fetch).mock.calls[0];
        expect(new URL(String(target)).origin).toBe(storedConfig.server.base);
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer ' + storedConfig.server.secret
        );
      }),
      { numRuns: 24 }
    );
  });
});
