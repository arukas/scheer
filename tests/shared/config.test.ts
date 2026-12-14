import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  sanitizeImportedConfig,
  validateConfig,
  validateServerReady,
  parseImportedConfigText,
  mergeImportedConfig,
  mergeWithDefaultConfig,
} from '@/shared/config';
import type { Config } from '@/shared/schema';
import { DEFAULT_CONFIG, PLATFORM_KEYS } from '@/shared/schema';

const invalid = [
  { server: { base: 'http://public.example.test' } },
  { server: { current_user_endpoint: '//collector.example.test/me' } },
  { debug: { maxEntries: -1 } },
  { server: { timeout_ms: 0 } },
  { debug: { level: 'verbose' } },
  { server: { headers: { 'X-Private': 1 } } },
  { crawl: { product_mode: 'auto' } },
  { server: { secret_header: 'Bad Header' } },
];

function encodeBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
}

function encodeBase64Json(value: unknown): string {
  return encodeBase64(new TextEncoder().encode(JSON.stringify(value)));
}

describe('shared configuration validation', () => {
  it('accepts equivalent object, JSON text, and Unicode Base64 imports', () => {
    const input = { server: { secret: '密钥-🔐' }, debug: { persist: true } };
    const expected = sanitizeImportedConfig(input);

    expect(parseImportedConfigText(JSON.stringify(input))).toEqual(expected);
    expect(parseImportedConfigText(encodeBase64Json(input))).toEqual(expected);
    expect(sanitizeImportedConfig(encodeBase64Json(input))).toEqual(expected);
  });

  it('normalizes malformed text and rejects oversized imports', () => {
    expect(() => parseImportedConfigText('not-json-or-base64')).toThrow(ConfigError);
    expect(() => parseImportedConfigText('A'.repeat(65_537))).toThrow('65536');
  });

  it('rejects Base64 JSON containing invalid UTF-8', () => {
    const bytes = new TextEncoder().encode('{"server":{"secret":"x"}}');
    bytes[bytes.indexOf(120)] = 0xff;

    expect(() => parseImportedConfigText(encodeBase64(bytes))).toThrow(ConfigError);
  });

  it('merges partial platform labels and preserves empty-label resets', () => {
    const current = mergeWithDefaultConfig({
      ...DEFAULT_CONFIG,
      ui: { platform_labels: { shopify: '旧商城', amazon: '亚马逊' } },
    });
    const imported = sanitizeImportedConfig({
      ui: {
        platform_labels: {
          shopify: '  品牌商城  ',
          newshop: '',
          madeup: 'ignored',
        },
      },
    });

    expect(imported.ui?.platform_labels).toEqual({ shopify: '品牌商城', newshop: '' });
    expect(mergeImportedConfig(current, imported).ui.platform_labels).toEqual({
      shopify: '品牌商城',
      amazon: '亚马逊',
      newshop: '',
    });
  });

  it('adds default UI preferences to old stored configs', () => {
    const legacy: Partial<Config> = structuredClone(DEFAULT_CONFIG);
    delete legacy.ui;

    expect(mergeWithDefaultConfig(legacy as Config).ui).toEqual({
      platform_labels: {},
      language: 'auto',
      brand_name: '',
    });
  });

  it('adds the unlimited history-count default to old stored configs', () => {
    const legacy = {
      ...DEFAULT_CONFIG,
      storage: { keep_history_days: 30 },
    } as Config;

    expect(mergeWithDefaultConfig(legacy).storage).toEqual({
      keep_history_days: 30,
      max_history_items: 0,
    });
  });

  it('validates the optional history-count limit', () => {
    expect(sanitizeImportedConfig({ storage: { max_history_items: 250 } }).storage).toEqual({
      max_history_items: 250,
    });
    for (const max_history_items of [-1, 1.5, 10_001, '250']) {
      expect(() => sanitizeImportedConfig({ storage: { max_history_items } })).toThrow();
    }
  });

  it('merges language and brand preferences and supports their resets', () => {
    const imported = sanitizeImportedConfig({
      ui: { language: 'en', brand_name: '  我的工具  ' },
    });
    const current = {
      ...DEFAULT_CONFIG,
      ui: { ...DEFAULT_CONFIG.ui, language: 'es' as const, brand_name: '旧工具' },
    };

    expect(imported.ui).toMatchObject({ language: 'en', brand_name: '我的工具' });
    const reset = sanitizeImportedConfig({ ui: { language: 'auto', brand_name: '' } });
    expect(mergeImportedConfig(current, imported).ui).toMatchObject({
      language: 'en',
      brand_name: '我的工具',
    });
    expect(mergeImportedConfig(current, reset).ui).toMatchObject({
      language: 'auto',
      brand_name: '',
    });
  });

  it('rejects unsupported languages and invalid brand names', () => {
    expect(() => sanitizeImportedConfig({ ui: { language: 'fr' } })).toThrow();
    expect(() => sanitizeImportedConfig({ ui: { language: 'auto' } })).not.toThrow();
    expect(() => sanitizeImportedConfig({ ui: { brand_name: 42 } })).toThrow();
    expect(() => sanitizeImportedConfig({ ui: { brand_name: 'x'.repeat(41) } })).toThrow();
  });

  it('validates platform label values and section shape', () => {
    expect(() => sanitizeImportedConfig({ ui: [] })).toThrow();
    expect(() => sanitizeImportedConfig({ ui: { platform_labels: 'x' } })).toThrow();
    expect(() => sanitizeImportedConfig({ ui: { platform_labels: { shopify: 42 } } })).toThrow();
    expect(() =>
      sanitizeImportedConfig({ ui: { platform_labels: { shopify: 'x'.repeat(41) } } })
    ).toThrow();
  });

  it('preserves legacy partial platform switches on read and enables missing platforms', () => {
    const current = mergeWithDefaultConfig({
      ...DEFAULT_CONFIG,
      platforms: { shopify: false },
    } as Config);
    expect(current.platforms?.shopify).toBe(false);
    expect(current.platforms?.amazon).toBe(true);
    expect(() => sanitizeImportedConfig({ platforms: { shopify: false } })).toThrow();
    expect(validateConfig({ debug: { level: 'warn' } }, current).platforms).toEqual(
      current.platforms
    );
  });
  it('ignores retired fields on import, validation and read while retaining supported settings', () => {
    const legacy = {
      ...DEFAULT_CONFIG,
      server: { ...DEFAULT_CONFIG.server, secret: 'keep-secret' },
      crawl: { ...DEFAULT_CONFIG.crawl, confirm_before_submit: 'obsolete' },
      debug: { ...DEFAULT_CONFIG.debug, level: 'warn' },
      retry: 'obsolete',
      ui: null,
      storage: { keep_history_days: 0, product_dedup_key: false, review_dedup_key: 42 },
    };
    const supported = {
      server: expect.objectContaining({ secret: 'keep-secret' }),
      crawl: DEFAULT_CONFIG.crawl,
      debug: expect.objectContaining({ level: 'warn' }),
      storage: { keep_history_days: 0 },
    };
    expect(sanitizeImportedConfig({ ...legacy, server: { secret: 'keep-secret' } })).toMatchObject(
      supported
    );
    const validated = validateConfig(legacy);
    const read = mergeWithDefaultConfig(legacy as unknown as Config);
    for (const cfg of [validated, read]) {
      expect(cfg).toMatchObject(supported);
      expect(cfg).not.toHaveProperty('retry');
      expect(cfg).not.toHaveProperty('ui.notify_success');
      expect(cfg).not.toHaveProperty('ui.notify_failure');
      expect(cfg.crawl).not.toHaveProperty('confirm_before_submit');
      expect(cfg.storage).not.toHaveProperty('product_dedup_key');
      expect(cfg.storage).not.toHaveProperty('review_dedup_key');
    }
  });
  it.each(invalid)(
    'rejects the same invalid value at paste/import/save boundaries: %j',
    (value) => {
      expect(() => sanitizeImportedConfig(value)).toThrow();
      expect(() => parseImportedConfigText(JSON.stringify(value))).toThrow();
      expect(() => parseImportedConfigText(btoa(JSON.stringify(value)))).toThrow();
      expect(() => validateConfig(value)).toThrow();
    }
  );

  it('keeps local preferences usable before backend configuration', () => {
    expect(validateConfig(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG);
    const config = validateConfig({ debug: { enabled: true } });
    expect(config.debug).toEqual({ ...DEFAULT_CONFIG.debug, enabled: true });
    expect(() => validateServerReady(config.server)).toThrow();
  });

  it('merges partial imports with defaults and preserves an empty auth prefix', () => {
    const current = {
      ...DEFAULT_CONFIG,
      server: {
        ...DEFAULT_CONFIG.server,
        base: 'https://api.example.test',
        secret: 'placeholder',
        secret_prefix: '',
      },
    };
    const next = validateConfig(
      mergeImportedConfig(current, sanitizeImportedConfig({ debug: { persist: true } }))
    );
    expect(next.server).toEqual(current.server);
    expect(next.debug).toEqual({ ...DEFAULT_CONFIG.debug, persist: true });
  });

  it.each(['localhost', '127.0.0.1', '[::1]'])('allows HTTP development targets at %s', (host) => {
    const server = { ...DEFAULT_CONFIG.server, base: `http://${host}:3000`, secret: 'placeholder' };
    expect(validateServerReady(server)).toMatchObject(server);
  });

  it('rejects unresolved relative targets at request time', () => {
    expect(() =>
      validateServerReady({ ...DEFAULT_CONFIG.server, secret: 'placeholder' })
    ).toThrow();
  });

  it('validates both absolute endpoints regardless of base', () => {
    expect(() =>
      validateServerReady({
        ...DEFAULT_CONFIG.server,
        base: 'https://api.example.test',
        secret: 'placeholder',
        current_user_endpoint: 'http://public.example.test/me',
      })
    ).toThrow();
  });

  it('requires a complete replacement platform map', () => {
    expect(() => sanitizeImportedConfig({ platforms: { shopify: false } })).toThrow();
    const platforms = Object.fromEntries(PLATFORM_KEYS.map((key) => [key, true]));
    expect(sanitizeImportedConfig({ platforms })).toEqual({ platforms });
  });

  it('R01: moving either resolved endpoint requires explicit credentials', () => {
    const current = mergeWithDefaultConfig({
      ...DEFAULT_CONFIG,
      server: {
        ...DEFAULT_CONFIG.server,
        base: 'https://original.example',
        secret: 'old',
        headers: { 'X-Private': 'old-header' },
      },
    });
    fc.assert(
      fc.property(
        fc.constantFrom('base', 'create_product_endpoint', 'current_user_endpoint'),
        fc.nat(),
        (key, id) => {
          const target = 'https://shop-' + id + '.example/path';
          const imported = { server: { [key]: target } };
          expect(() => mergeImportedConfig(current, imported)).toThrow(/origin/);
          const explicit = mergeImportedConfig(current, {
            server: { ...imported.server, secret: 'new' },
          });
          expect(explicit.server.secret).toBe('new');
          expect(explicit.server.headers).toBeUndefined();
        }
      )
    );
  });

  it('R07: supported preferences survive all import encodings and a second merge', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('auto', 'en', 'zh-CN', 'es'),
        fc.string({ maxLength: 24 }),
        fc.integer({ min: 0, max: 10000 }),
        (language, brand, limit) => {
          const input = {
            ui: { language, brand_name: brand },
            storage: { max_history_items: limit },
          };
          const parsed = sanitizeImportedConfig(input);
          expect(parseImportedConfigText(JSON.stringify(input))).toEqual(parsed);
          expect(parseImportedConfigText(encodeBase64Json(input))).toEqual(parsed);
          const next = validateConfig(input, DEFAULT_CONFIG);
          expect(validateConfig(parsed, next)).toEqual(next);
          expect(next.ui.brand_name).toBe(brand.trim());
          expect(next.storage?.max_history_items).toBe(limit);
        }
      )
    );
  });

  it('R07/R13: wrapped UTF-8 Base64 patches preserve unrelated labels and ignore retired flags', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PLATFORM_KEYS),
        fc.string({ maxLength: 15 }),
        fc.integer({ min: 1, max: 24 }),
        fc.jsonValue(),
        (key, suffix, width, legacy) => {
          const label = '商店🌐' + suffix + '!';
          const current = validateConfig({
            ui: { platform_labels: { amazon: 'A', shopify: 'B' } },
          });
          const patch = {
            ui: {
              platform_labels: { [key]: ' ' + label + ' ', unknown: 'ignored' },
              notify_success: legacy,
              confirm_before_submit: legacy,
            },
            retry: legacy,
          };
          const encoded = encodeBase64Json(patch)
            .match(new RegExp('.{1,' + width + '}', 'g'))!
            .join(' \n');
          const parsed = parseImportedConfigText(encoded);
          expect(parsed).toEqual({ ui: { platform_labels: { [key]: label } } });
          const next = mergeImportedConfig(current, parsed);
          expect(next.ui.platform_labels).toEqual({ amazon: 'A', shopify: 'B', [key]: label });
          expect(next.server).toEqual(current.server);
        }
      )
    );
  });
});
