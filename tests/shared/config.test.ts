import { describe, expect, it } from 'vitest';
import {
  sanitizeImportedConfig,
  validateConfig,
  validateServerReady,
  parseImportedConfigText,
  mergeImportedConfig,
} from '@/shared/config';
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

describe('shared configuration validation', () => {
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
});
