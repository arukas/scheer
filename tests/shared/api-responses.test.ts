import { afterEach, describe, expect, it, vi } from 'vitest';
import { submitCreateProduct, testBackendConnection } from '@/shared/api';
import { DEFAULT_CONFIG, type CreateProductPayload } from '@/shared/schema';

vi.mock('@/shared/storage', () => ({ getDebugLogs: async () => ({ enabled: false }) }));
const server = {
  ...DEFAULT_CONFIG.server,
  base: 'https://api.example.test',
  secret: 'test-credential',
};
const payload: CreateProductPayload = {
  platform: 'shopify',
  source_url: 'https://example.test/products/item',
  product: { title: 'Item', variants: [], images: [] },
};
const create = () => submitCreateProduct(payload, server);
const connect = () => testBackendConnection(server);

function respond(body: string, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status }))
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  { request: create, prefix: '请求失败' },
  { request: connect, prefix: '连接失败' },
])('$prefix', ({ request, prefix }) => {
  it.each([
    [400, ' bad test-credential ', `${prefix}：400（bad <redacted>）`],
    [403, '{"message":"denied"}', 'denied'],
    [500, '{}', `${prefix}：500`],
    [200, '  ', '后端返回空响应体'],
    [200, ' broken ', '后端返回不是合法 JSON：broken'],
  ] as const)('handles %i %s', async (status, body, message) => {
    respond(body, status);
    await expect(request()).rejects.toThrow(new Error(message));
  });
});

it('accepts arbitrary user JSON but requires both product identifiers', async () => {
  respond('{"product_id":"p"}');
  await expect(connect()).resolves.toEqual({ product_id: 'p' });
  await expect(create()).rejects.toThrow('后端返回格式异常');
});

it('preserves product defaults and sends the original payload', async () => {
  respond('{"product_id":"p","log_id":"l","ignored":true}');
  await expect(create()).resolves.toStrictEqual({
    product_id: 'p',
    log_id: 'l',
    user: { id: '', name: '' },
    message: undefined,
  });
  expect(fetch).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ method: 'POST', body: JSON.stringify(payload) })
  );
});
