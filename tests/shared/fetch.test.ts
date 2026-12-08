import { afterEach, expect, it, vi } from 'vitest';
import { fetchProductJson } from '@/shared/fetch';

vi.mock('@/shared/logger', () => ({ createLogger: () => ({ debug: vi.fn() }) }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps the product request deadline active until the body is read', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async (_url, opts) =>
        ({
          ok: true,
          headers: new Headers(),
          text: () =>
            new Promise<string>((_resolve, reject) =>
              opts?.signal?.addEventListener('abort', () => reject(new Error('abort')))
            ),
        }) as Response
    )
  );
  const pending = expect(fetchProductJson('https://store.example/product.json')).rejects.toThrow(
    'abort'
  );
  await vi.advanceTimersByTimeAsync(10000);
  await pending;
  expect(vi.getTimerCount()).toBe(0);
});

it('releases the deadline on both a valid response and a parse error', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValueOnce(new Response('{}')).mockResolvedValueOnce(new Response('bad'))
  );
  expect(await fetchProductJson('https://store.example/product.json')).toEqual({});
  expect(vi.getTimerCount()).toBe(0);
  await expect(fetchProductJson('https://store.example/product.json')).rejects.toThrow(/JSON/);
  expect(vi.getTimerCount()).toBe(0);
});
