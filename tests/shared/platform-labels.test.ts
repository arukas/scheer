import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, PLATFORM_KEYS } from '@/shared/schema';
import { getPlatformDisplayName } from '@/shared/platform-labels';

const defaultLabels = {
  shopify: 'Shopify',
  newshop: 'NewShop',
  shopbase: 'ShopBase',
  shopline: 'ShopLine',
  xshoppy: 'XShopPy',
  shoplazza: 'ShopLazza',
  tiktok: 'TikTok Shop',
  wordpress: 'WordPress',
  shadowshop: 'ShadowShop',
  amazon: 'Amazon',
  alibaba1688: '1688',
  myshopage: 'MyShopage',
};

describe('platform display labels', () => {
  it.each(PLATFORM_KEYS)('uses the built-in label for %s', (platform) => {
    expect(getPlatformDisplayName(platform, DEFAULT_CONFIG)).toBe(defaultLabels[platform]);
  });

  it('prefers custom labels and falls back when a label is empty', () => {
    const config = {
      ...DEFAULT_CONFIG,
      ui: { platform_labels: { shopify: '品牌商城', amazon: '' } },
    };

    expect(getPlatformDisplayName('shopify', config)).toBe('品牌商城');
    expect(getPlatformDisplayName('amazon', config)).toBe('Amazon');
    expect(getPlatformDisplayName('newshop', config)).toBe('NewShop');
  });
});
