import type { ServerConfig } from './schema';

export function isAbsoluteUrl(url: string): boolean {
  return /^([a-z][a-z0-9+.-]*:)?\/\//i.test(url.trim());
}

/** 保留 base 的路径前缀；完整 endpoint 直接使用。 */
export function resolveEndpoint(base: string, endpoint: string): string {
  const path = endpoint.trim();
  if (!path) return '';
  if (isAbsoluteUrl(path)) return path;
  const prefix = base.trim().replace(/\/+$/g, '');
  if (!prefix) return path;
  return `${prefix}${path.startsWith('/') ? '' : '/'}${path}`;
}

export function getServerTargets(server: ServerConfig): [string, string] {
  return [
    resolveEndpoint(server.base, server.create_product_endpoint),
    resolveEndpoint(server.base, server.current_user_endpoint),
  ];
}

export function requestOriginsChanged(current: ServerConfig, next: ServerConfig): boolean {
  const origin = (target: string) => {
    try {
      return new URL(target).origin;
    } catch {
      return null;
    }
  };
  const previous = getServerTargets(current).map(origin);
  return getServerTargets(next).some((target, i) => origin(target) !== previous[i]);
}
