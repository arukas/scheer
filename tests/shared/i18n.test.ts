import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBrandName } from '@/shared/ui';
import { localizeDocument, setLanguage, t } from '@/shared/i18n';
import { DEFAULT_CONFIG } from '@/shared/schema';
import zhCn from '../../public/_locales/zh_CN/messages.json';
import en from '../../public/_locales/en/messages.json';
import es from '../../public/_locales/es/messages.json';

describe('i18n messages', () => {
  it('keeps every locale in sync', () => {
    const expected = Object.keys(zhCn).sort();

    expect(Object.keys(en).sort()).toEqual(expected);
    expect(Object.keys(es).sort()).toEqual(expected);
    expect([zhCn, en, es].flatMap(Object.values).every(({ message }) => message.trim())).toBe(true);
  });
});

describe('language and brand preferences', () => {
  afterEach(() => {
    setLanguage('auto');
    vi.unstubAllGlobals();
  });

  it('uses explicit locales with Chrome-style substitutions', () => {
    setLanguage('en');
    expect(t('platform')).toBe('Platform');
    expect(t('tokenExpiresInDays', ['2027-01-01', '3'])).toBe('2027-01-01 (3 days left)');
    setLanguage('zh-CN');
    expect(t('platform')).toBe('平台');
  });

  it('supports escaped dollar signs in explicit locales', () => {
    const original = en.platform.message;
    try {
      en.platform.message = 'Value $$1: $1';
      setLanguage('en');
      expect(t('platform', 'product')).toBe('Value $1: product');
    } finally {
      en.platform.message = original;
    }
  });

  it('uses the browser locale in auto mode', () => {
    const getMessage = vi.fn(() => 'Browser platform');
    vi.stubGlobal('chrome', {
      i18n: { getMessage, getUILanguage: () => 'es-MX' },
    });

    setLanguage('auto');
    expect(t('platform')).toBe('Browser platform');
    expect(getMessage).toHaveBeenCalledWith('platform', undefined);
  });

  it('localizes the document language and branded title', () => {
    setLanguage('es');
    localizeDocument('optionsDocumentTitle', 'MiMarca');

    expect(document.documentElement.lang).toBe('es');
    expect(document.title).toBe('Configuración de MiMarca');
  });

  it('uses Scheer as the default brand and accepts a custom brand', () => {
    expect(getBrandName(DEFAULT_CONFIG)).toBe('Scheer');
    expect(
      getBrandName({
        ...DEFAULT_CONFIG,
        ui: { ...DEFAULT_CONFIG.ui, brand_name: 'Acme' },
      })
    ).toBe('Acme');
    expect(
      getBrandName({
        ...DEFAULT_CONFIG,
        ui: { ...DEFAULT_CONFIG.ui, brand_name: '' },
      })
    ).toBe('Scheer');
  });
});
