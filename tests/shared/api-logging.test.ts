import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { submitCreateProduct, testBackendConnection } from '@/shared/api';
import { exportDebugLogs, getDebugLogs, setDebugLogs, appendDebugLog } from '@/shared/storage';
import { setLogWriter } from '@/shared/logger';
import { DEFAULT_CONFIG, DEFAULT_DEBUG_LOGS } from '@/shared/schema';
import type { CreateProductPayload } from '@/shared/schema';

const values = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('wxt/storage', () => ({
  storage: {
    defineItem: (key: string, options: { fallback: unknown }) => ({
      getValue: async () => structuredClone(values[key] ?? options.fallback),
      setValue: async (value: unknown) => {
        values[key] = structuredClone(value);
      },
    }),
  },
}));

const secret = 'placeholder-private-credential';
const privateHeader = 'placeholder-other-credential';
const payload: CreateProductPayload = {
  platform: 'shopify',
  source_url: 'https://shop.example.test/products/test',
  product: { title: 'Test', variants: [], images: [] },
};

describe('API log credential boundaries', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  beforeEach(async () => {
    setLogWriter(appendDebugLog);
    Object.keys(values).forEach((key) => delete values[key]);
    await setDebugLogs({
      ...DEFAULT_DEBUG_LOGS,
      enabled: true,
      persist: true,
      level: 'debug',
      entries: [],
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it.each([
    ['Authorization', 'Bearer'],
    ['aUtHoRiZaTiOn', ''],
    ['X-Credential', ''],
    ['x-CrEdEnTiAl', 'Custom'],
  ])('keeps %s (%s) on requests and out of console/storage/NDJSON', async (header, prefix) => {
    const server = {
      ...DEFAULT_CONFIG.server,
      base: 'https://api.example.test',
      secret,
      secret_header: header,
      secret_prefix: prefix,
      headers: { 'X-Private': privateHeader },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              product_id: 'product-1',
              log_id: 'log-1',
              user: { id: 'user-1', name: 'Test' },
            })
          )
      )
    );
    await testBackendConnection(server);
    await submitCreateProduct(payload, server);
    for (const [, options] of vi.mocked(fetch).mock.calls) {
      expect(new Headers(options?.headers).get(header)).toBe(
        prefix ? `${prefix} ${secret}` : secret
      );
    }
    const output =
      JSON.stringify([vi.mocked(console.log).mock.calls, vi.mocked(console.error).mock.calls]) +
      exportDebugLogs(await getDebugLogs());
    expect(output).not.toContain(secret);
    expect(output).not.toContain(privateHeader);
    expect(output).toContain('<redacted>');
  });

  it.each([
    testBackendConnection,
    (server: typeof DEFAULT_CONFIG.server) => submitCreateProduct(payload, server),
  ])('removes echoed credentials from errors and response previews', async (operation) => {
    const server = {
      ...DEFAULT_CONFIG.server,
      base: 'https://api.example.test',
      secret,
      secret_header: 'X-Credential',
      secret_prefix: '',
      headers: { 'X-Private': privateHeader },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: `invalid ${secret} and ${privateHeader}`,
            }),
            { status: 401 }
          )
      )
    );
    await expect(operation(server)).rejects.toThrow('invalid <redacted> and <redacted>');
    const output =
      JSON.stringify(vi.mocked(console.error).mock.calls) + exportDebugLogs(await getDebugLogs());
    expect(output).not.toContain(secret);
    expect(output).not.toContain(privateHeader);
  });

  it.each(['invalid JSON', 'network error'])(
    'cleans %s errors before returning or exporting',
    async (mode) => {
      const server = { ...DEFAULT_CONFIG.server, base: 'https://api.example.test', secret };
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          if (mode === 'network error') throw new Error(`echo ${secret}`);
          return new Response(`echo ${secret}`);
        })
      );
      await expect(testBackendConnection(server)).rejects.toThrow('<redacted>');
      expect(exportDebugLogs(await getDebugLogs())).not.toContain(secret);
      expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(secret);
    }
  );
});
