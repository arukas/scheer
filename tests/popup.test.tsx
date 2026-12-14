import fc from 'fast-check';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Popup } from '../entrypoints/popup/popup';
import { localizeDocument, setLanguage } from '@/shared/i18n';
import { DEFAULT_CONFIG, PLATFORM_KEYS } from '@/shared/schema';

vi.mock('@/shared/i18n', () => ({
  t: (key: string, value?: unknown) => (value === undefined ? key : `${key}:${String(value)}`),
  localizeDocument: vi.fn(),
  setLanguage: vi.fn(),
}));

let updated: (tabId: number, changes: chrome.tabs.TabChangeInfo) => void;
let activated: (info: chrome.tabs.TabActiveInfo) => void;
let changed: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
let root: Root;
let container: HTMLDivElement;
let cfg = structuredClone(DEFAULT_CONFIG);
let tab = { id: 1, windowId: 10, url: 'https://shop.example.test/a', status: 'complete' };
const token = { expires_at: null, checked_at: '2026-10-13T00:00:00Z' };
const page = (reason: string) => ({ url: tab.url, platform: 'shopify', canExtract: true, reason });
const send = vi.fn<(message: { type: string }) => Promise<unknown>>();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const count = (type: string) => send.mock.calls.filter(([message]) => message.type === type).length;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  cfg = {
    ...structuredClone(DEFAULT_CONFIG),
    server: { ...DEFAULT_CONFIG.server, base: 'https://api.example.test', secret: 'placeholder' },
  };
  tab = { id: 1, windowId: 10, url: 'https://shop.example.test/a', status: 'complete' };
  send.mockReset();
  send.mockImplementation(async ({ type }) => {
    if (type === 'GET_CONFIG') return structuredClone(cfg);
    if (type === 'GET_PAGE_STATUS') return page('current');
    if (type === 'GET_TOKEN_STATUS') return null;
    if (type === 'REFRESH_TOKEN_STATUS') return { success: true, data: token };
    if (type === 'CREATE_PRODUCT')
      return { success: true, data: { product_id: 'product-1', log_id: 'log-1' } };
    throw new Error(`Unhandled ${type}`);
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: send },
    permissions: { contains: vi.fn(async () => true), request: vi.fn(async () => true) },
    tabs: {
      query: vi.fn(async () => [tab]),
      onUpdated: {
        addListener: (callback: typeof updated) => {
          updated = callback;
        },
        removeListener: vi.fn(),
      },
      onActivated: {
        addListener: (callback: typeof activated) => {
          activated = callback;
        },
        removeListener: vi.fn(),
      },
    },
    storage: {
      onChanged: {
        addListener: (callback: typeof changed) => {
          changed = callback;
        },
        removeListener: vi.fn(),
      },
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<Popup />);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('R12: streams of unrelated tab updates preserve page, token and submission', async () => {
  const create = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === 'createProduct'
  )!;
  await act(async () => {
    create.click();
  });
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.tuple(
          fc.integer({ min: 2, max: 20 }),
          fc.constantFrom('loading', 'complete'),
          fc.string()
        ),
        { minLength: 1, maxLength: 20 }
      ),
      async (events) => {
        await act(async () => {
          for (const [id, status, title] of events) {
            updated(id, { status });
            updated(1, { title });
          }
        });
        expect(count('GET_PAGE_STATUS')).toBe(1);
        expect(count('REFRESH_TOKEN_STATUS')).toBe(1);
        expect(container.textContent).toContain('product-1');
      }
    ),
    { numRuns: 24 }
  );
});

it('ignores unrelated tab, title and icon events without clearing a creation result', async () => {
  const create = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === 'createProduct'
  )!;
  await act(async () => {
    create.click();
  });
  expect(container.textContent).toContain('product-1');
  await act(async () => {
    updated(2, { status: 'loading', url: 'https://other.test' });
    updated(1, { title: 'New title' });
    updated(1, { favIconUrl: 'https://icon.test/a' });
    activated({ tabId: 2, windowId: 20 });
  });
  expect(count('GET_PAGE_STATUS')).toBe(1);
  expect(count('REFRESH_TOKEN_STATUS')).toBe(1);
  expect(container.textContent).toContain('product-1');
});

it('refreshes a current navigation without querying the backend again', async () => {
  await act(async () => {
    tab = { ...tab, url: 'https://shop.example.test/b', status: 'loading' };
    updated(1, { url: tab.url, status: 'loading' });
  });
  expect(count('GET_PAGE_STATUS')).toBe(2);
  expect(count('REFRESH_TOKEN_STATUS')).toBe(1);
});

it('ignores a page response from an earlier active tab', async () => {
  const old = deferred<unknown>();
  send.mockImplementation(async ({ type }) => (type === 'GET_PAGE_STATUS' ? old.promise : null));
  await act(async () => {
    tab = { ...tab, id: 2 };
    activated({ tabId: 2, windowId: 10 });
  });
  send.mockImplementation(async ({ type }) =>
    type === 'GET_PAGE_STATUS' ? page('latest-tab') : null
  );
  await act(async () => {
    tab = { ...tab, id: 3 };
    activated({ tabId: 3, windowId: 10 });
  });
  await act(async () => {
    old.resolve(page('old-tab'));
  });
  expect(container.textContent).toContain('latest-tab');
  expect(container.textContent).not.toContain('old-tab');
});

it('invalidates an old token response as soon as formal config changes', async () => {
  const old = deferred<unknown>();
  send.mockImplementation(async ({ type }) => {
    if (type === 'GET_CONFIG') return structuredClone(cfg);
    if (type === 'GET_TOKEN_STATUS') return null;
    if (type === 'REFRESH_TOKEN_STATUS')
      return cfg.server.secret === 'second'
        ? old.promise
        : {
            success: true,
            data: { expires_at: '2000-01-01T00:00:00Z', checked_at: token.checked_at },
          };
    return page('current');
  });
  await act(async () => {
    cfg.server.secret = 'second';
    changed({ config: { newValue: cfg } }, 'local');
  });
  await act(async () => {
    cfg.server.secret = 'third';
    changed({ config: { newValue: cfg } }, 'local');
  });
  expect(container.textContent).toContain('tokenExpiredOn');
  await act(async () => {
    old.resolve({ success: true, data: token });
  });
  expect(container.textContent).toContain('tokenExpiredOn');
  expect(container.textContent).not.toContain('tokenPermanent');
});

it('shows unknown after a live query fails even if a permanent cache exists', async () => {
  send.mockImplementation(async ({ type }) => {
    if (type === 'GET_CONFIG') return structuredClone(cfg);
    if (type === 'GET_TOKEN_STATUS') return token;
    if (type === 'REFRESH_TOKEN_STATUS') throw new Error('network failed');
    return page('current');
  });
  await act(async () => {
    changed({ config: { newValue: cfg } }, 'local');
  });
  expect(container.textContent).not.toContain('tokenPermanent');
  expect(container.textContent).toContain('unknown');
});

it('allows explicit refresh and coalesces clicks while the same token request is running', async () => {
  const pending = deferred<unknown>();
  send.mockImplementation(async ({ type }) =>
    type === 'GET_TOKEN_STATUS' ? token : pending.promise
  );
  const refresh = container.querySelector<HTMLButtonElement>('button[title="refreshTokenStatus"]')!;
  expect(refresh).not.toBeNull();
  await act(async () => {
    refresh.click();
    refresh.click();
  });
  expect(count('REFRESH_TOKEN_STATUS')).toBe(2);
  await act(async () => {
    pending.resolve({ success: true, data: token });
  });
});

it('keeps a creation response through loading completion on the same page', async () => {
  await act(async () => {
    tab = { ...tab, status: 'loading' };
    updated(1, { status: 'loading' });
  });
  const pending = deferred<unknown>();
  send.mockImplementation(async ({ type }) =>
    type === 'CREATE_PRODUCT' ? pending.promise : page('current')
  );
  const create = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === 'createProduct'
  )!;
  await act(async () => {
    create.click();
  });
  await act(async () => {
    tab = { ...tab, status: 'complete' };
    updated(1, { status: 'complete' });
  });
  await act(async () => {
    pending.resolve({ success: true, data: { product_id: 'kept-product', log_id: 'log-1' } });
  });
  expect(container.textContent).toContain('kept-product');
});

it('does not show a creation response on a different page', async () => {
  const pending = deferred<unknown>();
  send.mockImplementation(async ({ type }) =>
    type === 'CREATE_PRODUCT' ? pending.promise : page('current')
  );
  const create = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === 'createProduct'
  )!;
  await act(async () => {
    create.click();
  });
  await act(async () => {
    tab = { ...tab, id: 2 };
    activated({ tabId: 2, windowId: 10 });
  });
  await act(async () => {
    pending.resolve({ success: true, data: { product_id: 'previous-product', log_id: 'log-1' } });
  });
  expect(container.textContent).not.toContain('previous-product');
});

it('does not apply a configuration read that arrives after a newer one', async () => {
  const old = deferred<unknown>();
  let reads = 0;
  send.mockImplementation(async ({ type }) => {
    if (type === 'GET_CONFIG') return ++reads === 1 ? old.promise : structuredClone(cfg);
    if (type === 'GET_TOKEN_STATUS') return null;
    if (type === 'REFRESH_TOKEN_STATUS') return { success: true, data: token };
    return page('current');
  });
  await act(async () => {
    changed({ config: { newValue: cfg } }, 'local');
  });
  await act(async () => {
    changed({ config: { newValue: cfg } }, 'local');
  });
  await act(async () => {
    old.resolve(structuredClone(DEFAULT_CONFIG));
  });
  expect(container.querySelector('.popup-badge')?.className).toContain('ready');
  expect(container.querySelector('.popup-badge')?.textContent).toBe('configured');
});

it('applies saved brand and language preferences', async () => {
  await act(async () => {
    cfg.ui = { ...cfg.ui, brand_name: 'Acme', language: 'en' };
    changed({ config: { newValue: cfg } }, 'local');
  });

  expect(container.querySelector('.popup-title')?.textContent).toBe('Acme');
  expect(setLanguage).toHaveBeenCalledWith('en');
  expect(localizeDocument).toHaveBeenCalledWith('popupDocumentTitle', 'Acme');
});

it('shows custom platform labels without changing the canonical platform status', async () => {
  const status = page('current');
  const originalSend = send.getMockImplementation()!;
  send.mockImplementation(async (message) =>
    message.type === 'GET_PAGE_STATUS' ? status : originalSend(message)
  );

  await act(async () => {
    cfg.ui.platform_labels = { shopify: '品牌商城' };
    cfg.platforms = Object.fromEntries(PLATFORM_KEYS.map((key) => [key, false])) as NonNullable<
      typeof cfg.platforms
    >;
    changed({ config: { newValue: cfg } }, 'local');
  });

  const platformRow = Array.from(container.querySelectorAll('.popup-row')).find(
    (row) => row.querySelector('.popup-label')?.textContent === 'platform'
  )!;
  expect(platformRow.querySelector('.popup-value')?.textContent).toBe('品牌商城');
  expect(container.textContent).toContain('platformDisabled:品牌商城');
  expect(status.platform).toBe('shopify');
});

it('updates the displayed status and button when the platform is disabled and enabled', async () => {
  const create = () =>
    Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'createProduct'
    )!;
  await act(async () => {
    cfg.platforms = Object.fromEntries(PLATFORM_KEYS.map((key) => [key, false])) as NonNullable<
      typeof cfg.platforms
    >;
    changed({ config: { newValue: cfg } }, 'local');
  });
  expect(container.textContent).toContain('platformDisabled');
  expect(create().disabled).toBe(true);
  await act(async () => {
    delete cfg.platforms;
    changed({ config: { newValue: cfg } }, 'local');
  });
  expect(create().disabled).toBe(false);
});
it('R12: only the latest activation can publish status across completion permutations', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4 }),
      fc.uuid(),
      async (order, run) => {
        const pending = order.map(() => deferred<unknown>());
        const snapshots: ReturnType<typeof page>[] = [];
        const initial = count('REFRESH_TOKEN_STATUS');
        for (const [i, gate] of pending.entries()) {
          send.mockImplementationOnce(async ({ type }) => {
            expect(type).toBe('GET_PAGE_STATUS');
            return gate.promise;
          });
          tab = {
            ...tab,
            id: tab.id + 1,
            url: 'https://shop.example.test/products/' + run + '/' + i,
          };
          snapshots.push(page(run + '-' + i));
          await act(async () => activated({ tabId: tab.id, windowId: tab.windowId }));
        }
        let latest = false;
        for (const i of order) {
          await act(async () => pending[i].resolve(snapshots[i]));
          latest ||= i === 3;
          for (let j = 0; j < 3; j++) expect(container.textContent).not.toContain(run + '-' + j);
          if (latest) expect(container.textContent).toContain(run + '-3');
        }
        expect(count('REFRESH_TOKEN_STATUS')).toBe(initial);
      }
    ),
    { numRuns: 18 }
  );
});
