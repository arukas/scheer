import fc from 'fast-check';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { onMessage, sendMessage } from '@/shared/messaging';
import { DEFAULT_CONFIG } from '@/shared/schema';
import type { Config } from '@/shared/schema';

let listeners: Parameters<typeof chrome.runtime.onMessage.addListener>[0][];
beforeEach(() => {
  listeners = [];
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage: {
        addListener: (listener: (typeof listeners)[number]) => listeners.push(listener),
      },
      sendMessage: vi.fn(async () => DEFAULT_CONFIG),
    },
  });
});

describe('message request/response contract', () => {
  it('preserves a legitimate null token cache response', async () => {
    onMessage({ GET_TOKEN_STATUS: () => null });
    const response = vi.fn();
    listeners[0]({ type: 'GET_TOKEN_STATUS' }, {}, response);
    await vi.waitFor(() => expect(response).toHaveBeenCalledOnce());
    expect(response).toHaveBeenCalledWith(null);
  });
  it('infers the response from the request and throws business failures', async () => {
    // eslint-disable-next-line no-constant-condition -- 此块只参与请求/响应类型检查。
    if (false) {
      // @ts-expect-error 请求决定响应，调用方不能选择 Config 泛型。
      void sendMessage<Config>({ type: 'GET_CONFIG' });
      // @ts-expect-error PING handler 不能返回 Config。
      onMessage({ PING: () => DEFAULT_CONFIG });
    }
    const config = sendMessage({ type: 'GET_CONFIG' });
    expectTypeOf(config).toEqualTypeOf<Promise<Config>>();
    expect(await config).toEqual(DEFAULT_CONFIG);
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({
      success: false,
      error: 'storage failed',
    });
    await expect(sendMessage({ type: 'GET_CONFIG' })).rejects.toThrow('storage failed');
  });

  it.each(['sync throw', 'async reject', 'async success'])(
    'replies exactly once for %s',
    async (mode) => {
      onMessage({
        PING: () => {
          if (mode === 'sync throw') throw new Error('sync failed');
          if (mode === 'async reject') return Promise.reject(new Error('async failed'));
          return Promise.resolve({ ok: true as const });
        },
      });
      const response = vi.fn();
      expect(listeners[0]({ type: 'PING' }, {}, response)).toBe(true);
      await vi.waitFor(() => expect(response).toHaveBeenCalledOnce());
      expect(response.mock.calls[0][0]).toEqual(
        mode === 'async success'
          ? { ok: true }
          : { success: false, error: mode === 'sync throw' ? 'sync failed' : 'async failed' }
      );
    }
  );

  it.each([null, {}, { type: 'UNKNOWN' }, { type: 'GET_CONFIG' }])(
    'leaves unhandled messages alone: %j',
    (message) => {
      onMessage({ PING: () => ({ ok: true }) });
      const response = vi.fn();
      expect(listeners[0](message, {}, response)).toBe(false);
      expect(response).not.toHaveBeenCalled();
    }
  );

  it('replies to an accepted message with invalid payload without invoking its handler', () => {
    const handler = vi.fn(() => ({ success: true as const }));
    onMessage({ SET_CONFIG: handler });
    const response = vi.fn();
    expect(listeners[0]({ type: 'SET_CONFIG', payload: null }, {}, response)).toBe(true);
    expect(response).toHaveBeenCalledWith({ success: false, error: expect.any(String) });
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not let a listener claim a type owned by another listener', async () => {
    onMessage({ PING: () => ({ ok: true }) });
    onMessage({ GET_CONFIG: () => DEFAULT_CONFIG });
    const response = vi.fn();
    expect(listeners[0]({ type: 'GET_CONFIG' }, {}, response)).toBe(false);
    expect(listeners[1]({ type: 'GET_CONFIG' }, {}, response)).toBe(true);
    await vi.waitFor(() => expect(response).toHaveBeenCalledOnce());
    expect(response).toHaveBeenCalledWith(DEFAULT_CONFIG);
  });

  it('does not retry after the response channel closes', async () => {
    const handler = vi.fn(() => ({ ok: true as const }));
    onMessage({ PING: handler });
    const response = vi.fn(() => {
      throw new Error('channel closed');
    });
    listeners[0]({ type: 'PING' }, {}, response);
    await vi.waitFor(() => expect(response).toHaveBeenCalledOnce());
    expect(handler).toHaveBeenCalledOnce();
  });

  it('R10: sync and async failures produce one reply with the original error', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), fc.boolean(), async (message, asynchronous) => {
        listeners = [];
        const failure = Object.assign(new Error(message), { code: 'TEST' });
        const handler = vi.fn(() => {
          if (asynchronous) return Promise.reject(failure);
          throw failure;
        });
        onMessage({ PING: handler });
        const reply = vi.fn();
        expect(listeners[0]({ type: 'PING' }, {}, reply)).toBe(true);
        await Promise.resolve();
        expect(reply.mock.calls).toEqual([[{ success: false, error: message, code: 'TEST' }]]);
        expect(handler).toHaveBeenCalledOnce();
      })
    );
  });

  it('R10: reordered successes and failures settle only their own response channel', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(fc.boolean(), { minLength: 2, maxLength: 10 }),
        async (scheduler, success) => {
          listeners = [];
          let next = 0;
          onMessage({
            PING: () => {
              const index = next++;
              return scheduler.schedule(Promise.resolve(index)).then((i) => {
                if (!success[i]) throw new Error('failure-' + i);
                return { ok: true as const };
              });
            },
          });
          const callbacks = success.map(() => vi.fn());
          for (const reply of callbacks)
            expect(listeners[0]({ type: 'PING' }, {}, reply)).toBe(true);
          await scheduler.waitAll();
          expect(next).toBe(success.length);
          callbacks.forEach((reply, i) => {
            expect(reply).toHaveBeenCalledOnce();
            expect(reply).toHaveBeenCalledWith(
              success[i] ? { ok: true } : { success: false, error: 'failure-' + i }
            );
          });
        }
      ),
      { numRuns: 32 }
    );
  });
});
