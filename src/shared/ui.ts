import type { Config } from './schema';

export const DEFAULT_BRAND_NAME = 'Scheer';

export function getBrandName(config?: Config): string {
  return config?.ui?.brand_name?.trim() || DEFAULT_BRAND_NAME;
}
