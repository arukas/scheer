import type { Config, PlatformKey } from './schema';

const DEFAULT_PLATFORM_LABELS: Record<PlatformKey, string> = {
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

export function getPlatformDisplayName(platform: PlatformKey, config?: Config): string {
  const custom = config?.ui?.platform_labels?.[platform]?.trim();
  return custom || DEFAULT_PLATFORM_LABELS[platform];
}
