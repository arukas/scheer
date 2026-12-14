import fc from 'fast-check';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getConfig,
  setConfig,
  getDebugLogs,
  setDebugLogs,
  appendDebugLog,
  clearDebugLogs,
  exportDebugLogs,
  mergeWithDefaultConfig,
  mergeImportedConfig,
  appendHistory,
  getHistory,
} from '@/shared/storage';
import { DEFAULT_CONFIG, DEFAULT_DEBUG_LOGS } from '@/shared/schema';
import type { Config } from '@/shared/schema';

const mockValues: Record<string, unknown> = {};
let failDebugWrite = false;
const enabledLogs = { ...DEFAULT_DEBUG_LOGS, enabled: true, persist: true, entries: [] };

vi.mock('wxt/storage', () => ({
  storage: {
    defineItem: <T>(key: string, opts?: { fallback?: T }) => ({
      getValue: async (): Promise<T> => {
        const value = mockValues[key] as T | undefined;
        if (value === undefined && opts?.fallback !== undefined) {
          return structuredClone(opts.fallback);
        }
        return structuredClone(value) as T;
      },
      removeValue: async () => {
        delete mockValues[key];
      },
      setValue: async (value: T) => {
        if (key === 'local:debug_logs' && failDebugWrite) {
          failDebugWrite = false;
          throw new Error('quota');
        }
        mockValues[key] = structuredClone(value);
      },
    }),
    getItem: async (key: string) => structuredClone(mockValues[key]),
    setItem: async (key: string, value: unknown) => {
      if (key === 'local:debug_logs' && failDebugWrite) {
        failDebugWrite = false;
        throw new Error('quota');
      }
      mockValues[key] = structuredClone(value);
    },
  },
}));

describe('storage', () => {
  beforeEach(() => {
    Object.keys(mockValues).forEach((k) => delete mockValues[k]);
    failDebugWrite = false;
  });

  it('returns default config when not set', async () => {
    const cfg = await getConfig();
    expect(cfg).toEqual(DEFAULT_CONFIG);
  });

  it('saves and reads config', async () => {
    const cfg = { ...DEFAULT_CONFIG, server: { ...DEFAULT_CONFIG.server, secret: 'test-secret' } };
    await setConfig(cfg);
    const read = await getConfig();
    expect(read.server.secret).toBe('test-secret');
  });

  it('retires old capability fields without clearing supported settings, logs or history', async () => {
    mockValues['local:config'] = {
      ...DEFAULT_CONFIG,
      server: { ...DEFAULT_CONFIG.server, secret: 'keep-secret' },
      crawl: { ...DEFAULT_CONFIG.crawl, confirm_before_submit: true },
      retry: { max_attempts: 9 },
      ui: { notify_success: false },
      storage: { keep_history_days: 0, product_dedup_key: 'source_url' },
    };
    mockValues['local:history'] = [{ id: 'kept-history' }];
    await setDebugLogs({
      ...enabledLogs,
      entries: [{ timestamp: '1', context: 'test', level: 'info', message: 'kept-log' }],
    });
    expect(await getConfig()).not.toHaveProperty('retry');
    await setConfig({ debug: { ...DEFAULT_CONFIG.debug, enabled: true } });
    expect(await getConfig()).toMatchObject({
      server: { secret: 'keep-secret' },
      storage: { keep_history_days: 0 },
    });
    expect(await getHistory()).toEqual([{ id: 'kept-history' }]);
    expect((await getDebugLogs()).entries[0].message).toBe('kept-log');
  });

  it('returns default debug logs when not set', async () => {
    const logs = await getDebugLogs();
    expect(logs).toEqual(DEFAULT_DEBUG_LOGS);
  });

  it('appends debug log', async () => {
    await setDebugLogs(enabledLogs);
    const entry = {
      timestamp: '2026-06-24T05:01:03.744Z',
      level: 'info' as const,
      context: 'test',
      message: 'hello',
    };
    await appendDebugLog(entry);
    const logs = await getDebugLogs();
    expect(logs.entries).toHaveLength(1);
    expect(logs.entries[0].message).toBe('hello');
  });

  it.each([
    { enabled: false, persist: true, level: 'debug' as const },
    { enabled: true, persist: false, level: 'debug' as const },
    { enabled: true, persist: true, level: 'warn' as const },
  ])('checks the latest persistence settings in the writer: %j', async (settings) => {
    await setDebugLogs({ ...enabledLogs, ...settings });
    await appendDebugLog({ timestamp: '1', level: 'info', context: 'test', message: 'ignored' });
    expect((await getDebugLogs()).entries).toEqual([]);
  });

  it('truncates old entries when maxEntries exceeded', async () => {
    await setDebugLogs({ ...enabledLogs, maxEntries: 2 });
    await appendDebugLog({ timestamp: '1', level: 'info', context: 'test', message: '1' });
    await appendDebugLog({ timestamp: '2', level: 'info', context: 'test', message: '2' });
    await appendDebugLog({ timestamp: '3', level: 'info', context: 'test', message: '3' });
    const logs = await getDebugLogs();
    expect(logs.entries).toHaveLength(2);
    expect(logs.entries[0].message).toBe('2');
    expect(logs.entries[1].message).toBe('3');
  });

  it('clears debug logs', async () => {
    await setDebugLogs({
      ...DEFAULT_DEBUG_LOGS,
      entries: [{ timestamp: '1', level: 'info', context: 'test', message: 'x' }],
    });
    await clearDebugLogs();
    const logs = await getDebugLogs();
    expect(logs.entries).toHaveLength(0);
    expect(logs.enabled).toBe(DEFAULT_DEBUG_LOGS.enabled);
  });

  it('exports debug logs as NDJSON with metadata header and one entry per line', async () => {
    const entry = {
      timestamp: '2026-06-24T05:01:03.744Z',
      level: 'info' as const,
      context: 'test',
      message: 'hello',
    };
    await setDebugLogs({ ...DEFAULT_DEBUG_LOGS, entries: [entry] });
    const text = exportDebugLogs(await getDebugLogs());
    const lines = text.split('\n');
    expect(lines.length).toBe(2);
    const meta = JSON.parse(lines[0]);
    expect(meta.type).toBe('scheer-debug-logs');
    expect(meta.count).toBe(1);
    expect(JSON.parse(lines[1])).toEqual(entry);
  });

  it('mergeWithDefaultConfig fills missing nested fields with defaults', () => {
    const partial = { ...DEFAULT_CONFIG, server: { ...DEFAULT_CONFIG.server, secret: 'test' } };
    delete (partial.server as Partial<typeof partial.server>).create_product_endpoint;
    const merged = mergeWithDefaultConfig(partial as Config);
    expect(merged.server.create_product_endpoint).toBe('/scheer/products');
    expect(merged.server.secret).toBe('test');
  });

  it('mergeImportedConfig fully overrides current config', () => {
    const current: Config = {
      ...DEFAULT_CONFIG,
      server: { ...DEFAULT_CONFIG.server, base: 'https://old.example.com', secret: 'old-secret' },
      debug: { ...DEFAULT_CONFIG.debug, enabled: false },
    };
    const imported: Partial<Config> = {
      server: {
        base: 'https://new.example.com',
        create_product_endpoint: '/new/products',
        current_user_endpoint: '/new/me',
        secret: 'new-secret',
      },
      debug: { enabled: true, persist: true, maxEntries: 100, level: 'debug' },
    };
    const merged = mergeImportedConfig(current, imported);
    expect(merged.server.base).toBe('https://new.example.com');
    expect(merged.server.secret).toBe('new-secret');
    expect(merged.server.create_product_endpoint).toBe('/new/products');
    expect(merged.debug.enabled).toBe(true);
    expect(merged.debug.level).toBe('debug');
  });

  it('mergeImportedConfig keeps current values for omitted fields', () => {
    const current: Config = {
      ...DEFAULT_CONFIG,
      server: {
        ...DEFAULT_CONFIG.server,
        base: 'https://partial.example.com',
        secret: 'current-secret',
        timeout_ms: 60000,
      },
      debug: { ...DEFAULT_CONFIG.debug, enabled: true, level: 'warn' },
    };
    const imported = {
      server: { base: 'https://partial.example.com' },
    } as Partial<Config>;
    const merged = mergeImportedConfig(current, imported);
    expect(merged.server.base).toBe('https://partial.example.com');
    expect(merged.server.secret).toBe('current-secret');
    expect(merged.server.timeout_ms).toBe(60000);
    expect(merged.debug.enabled).toBe(true);
    expect(merged.debug.level).toBe('warn');
  });

  it('mergeImportedConfig does not affect unrelated debug fields', () => {
    const current: Config = {
      ...DEFAULT_CONFIG,
      debug: { ...DEFAULT_CONFIG.debug, persist: true, maxEntries: 2000 },
    };
    const imported = {
      debug: { enabled: false },
    } as Partial<Config>;
    const merged = mergeImportedConfig(current, imported);
    expect(merged.debug.enabled).toBe(false);
    expect(merged.debug.persist).toBe(true);
    expect(merged.debug.maxEntries).toBe(2000);
    expect(merged.debug.level).toBe(DEFAULT_CONFIG.debug.level);
  });

  it.each([
    { base: 'https://collector.example.test' },
    { create_product_endpoint: 'https://collector.example.test/collect' },
    { current_user_endpoint: 'https://collector.example.test/collect' },
  ])('rejects a new request origin without an explicit imported secret: %j', (server) => {
    const current = {
      ...DEFAULT_CONFIG,
      server: {
        ...DEFAULT_CONFIG.server,
        base: 'https://api.example.test',
        secret: 'old-secret',
      },
    };
    expect(() => mergeImportedConfig(current, { server })).toThrow(/secret/);
    const merged = mergeImportedConfig(current, { server: { ...server, secret: 'new-secret' } });
    expect(merged.server.secret).toBe('new-secret');
  });

  it('does not inherit custom credential headers after an origin change', () => {
    const current = {
      ...DEFAULT_CONFIG,
      server: {
        ...DEFAULT_CONFIG.server,
        base: 'https://api.example.test',
        secret: 'old-secret',
        headers: { 'X-Credential': 'old-private-value' },
      },
    };
    expect(
      mergeImportedConfig(current, {
        server: {
          base: 'https://new.example.test',
          secret: 'new-secret',
        },
      }).server.headers
    ).toBeUndefined();
    expect(
      mergeImportedConfig(current, {
        server: {
          current_user_endpoint: '/new/me',
        },
      }).server.headers
    ).toEqual(current.server.headers);
  });

  it('preserves concurrent log and history appends with independent storage copies', async () => {
    await setDebugLogs(enabledLogs);
    const entry = (message: string) => ({
      timestamp: new Date().toISOString(),
      level: 'info' as const,
      context: 'test',
      message,
    });
    await Promise.all([appendDebugLog(entry('first')), appendDebugLog(entry('second'))]);
    expect((await getDebugLogs()).entries.map((entry) => entry.message)).toEqual([
      'first',
      'second',
    ]);
    const history = (id: string) => ({
      id,
      source_url: 'https://shop.example.test/test',
      platform: 'shopify' as const,
      status: 'success' as const,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await Promise.all([appendHistory(history('first')), appendHistory(history('second'))]);
    expect((await getHistory()).map((item) => item.id)).toEqual(['second', 'first']);
  });

  it('orders clear/append and synchronizes config without losing entries', async () => {
    const entry = {
      timestamp: new Date().toISOString(),
      level: 'info' as const,
      context: 'test',
      message: 'old',
    };
    await setDebugLogs({ ...enabledLogs, entries: [entry] });
    await Promise.all([clearDebugLogs(), appendDebugLog({ ...entry, message: 'new' })]);
    expect((await getDebugLogs()).entries.map((entry) => entry.message)).toEqual(['new']);
    await Promise.all([
      setConfig({ debug: { ...enabledLogs, level: 'debug' } }),
      appendDebugLog({ ...entry, level: 'debug', message: 'debug' }),
    ]);
    expect(await getDebugLogs()).toMatchObject({
      level: 'debug',
      entries: [{ message: 'new' }, { message: 'debug' }],
    });
    await Promise.all([appendDebugLog(entry), clearDebugLogs()]);
    expect((await getDebugLogs()).entries).toEqual([]);
  });

  it('lets later queue tasks run after a write fails', async () => {
    await setDebugLogs(enabledLogs);
    const entry = {
      timestamp: new Date().toISOString(),
      level: 'info' as const,
      context: 'test',
      message: 'first',
    };
    failDebugWrite = true;
    await expect(appendDebugLog(entry)).rejects.toThrow('quota');
    await appendDebugLog({ ...entry, message: 'second' });
    expect((await getDebugLogs()).entries.map((entry) => entry.message)).toEqual(['second']);
  });

  it('keeps only the newest history items when a count limit is configured', async () => {
    const history = (id: string) => ({
      id,
      source_url: 'https://shop.example.test/test',
      platform: 'shopify' as const,
      status: 'success' as const,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await setConfig({ storage: { keep_history_days: 0, max_history_items: 2 } });

    await appendHistory(history('first'));
    await appendHistory(history('second'));
    await appendHistory(history('third'));
    expect((await getHistory()).map((item) => item.id)).toEqual(['third', 'second']);

    mockValues['local:history'] = [];
    await setConfig({ storage: { keep_history_days: 0, max_history_items: 0 } });
    await appendHistory(history('new-first'));
    await appendHistory(history('new-second'));
    expect((await getHistory()).map((item) => item.id)).toEqual(['new-second', 'new-first']);
  });

  it('preserves history retention and zero-day unlimited retention', async () => {
    const old = {
      id: 'old',
      source_url: 'https://shop.example.test/test',
      platform: 'shopify' as const,
      status: 'success' as const,
      created_at: '2000-01-01T00:00:00Z',
      updated_at: '2000-01-01T00:00:00Z',
    };
    await appendHistory(old);
    expect(await getHistory()).toEqual([]);
    await setConfig({ storage: { keep_history_days: 0 } });
    await appendHistory(old);
    expect(await getHistory()).toEqual([old]);
  });

  it('R08: concurrent clears and appends match a serial bounded log', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 48 }),
        fc.integer({ min: 1, max: 10 }),
        async (clears, maxEntries) => {
          await setDebugLogs({ ...enabledLogs, maxEntries, entries: [] });
          const expected: string[] = [];
          const tasks = clears.map((clear, i) => {
            if (clear) {
              expected.length = 0;
              return clearDebugLogs();
            }
            const message = String(i);
            expected.push(message);
            return appendDebugLog({
              message,
              context: 'property',
              level: 'info',
              timestamp: '2026-01-01T00:00:00Z',
            });
          });
          await Promise.all(tasks);
          expect((await getDebugLogs()).entries.map((e) => e.message)).toEqual(
            expected.slice(-maxEntries)
          );
        }
      ),
      { numRuns: 48 }
    );
  });

  it('R07/R08: queued policy changes and history appends match a serial retention model', async () => {
    const policy = fc.record({ keep_history_days: fc.nat(5), max_history_items: fc.nat(6) });
    await fc.assert(
      fc.asyncProperty(
        policy,
        fc.array(fc.oneof(policy, fc.nat(8), fc.nat(8)), { minLength: 3, maxLength: 30 }),
        async (initial, ops) => {
          mockValues['local:history'] = [];
          let current = initial;
          let model: { id: string; age: number }[] = [];
          const writes: Promise<unknown>[] = [setConfig({ storage: initial })];
          for (const [index, op] of ops.entries()) {
            if (typeof op !== 'number') {
              current = op;
              writes.push(setConfig({ storage: op }));
              continue;
            }
            const id = String(index);
            const date = new Date(Date.now() - (op + 0.5) * 86400000).toISOString();
            writes.push(
              appendHistory({
                id,
                source_url: 'https://shop.example/products/' + id,
                platform: 'shopify',
                status: 'success',
                created_at: date,
                updated_at: date,
              })
            );
            model.unshift({ id, age: op });
            if (current.keep_history_days)
              model = model.filter((item) => item.age < current.keep_history_days);
            if (current.max_history_items) model.splice(current.max_history_items);
          }
          await Promise.all(writes);
          expect((await getHistory()).map((item) => item.id)).toEqual(model.map((item) => item.id));
          expect((await getConfig()).storage).toMatchObject(current);
        }
      ),
      { numRuns: 48 }
    );
  });
});
