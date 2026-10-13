import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let receive: (event: MessageEvent) => Promise<void>;
const request = () => ({
  protocol: 'scheer-config-import',
  version: 1,
  type: 'REQUEST_CONFIG_IMPORT',
  requestId: 'r1',
  timestamp: Date.now(),
  config: { server: { secret: 'placeholder' } },
});

beforeEach(async () => {
  vi.resetModules();
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'message' && typeof listener === 'function')
      receive = async (event) => {
        await listener(event);
      };
  });
  vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'test',
      sendMessage: vi.fn(async () => ({ success: true })),
      getManifest: () => ({ version: '0.3.0' }),
    },
  });
  await import('../entrypoints/bridge/bridge');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('ignores messages from another window', async () => {
  await receive({
    source: {},
    origin: 'https://admin.example.test',
    data: request(),
  } as MessageEvent);
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  expect(window.postMessage).not.toHaveBeenCalled();
});

it('ignores a non-HTTP origin', async () => {
  await receive({ source: window.parent, origin: 'null', data: request() } as MessageEvent);
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
});

it('submits a restricted request and acknowledges only background acceptance', async () => {
  const data = request();
  await receive({
    source: window.parent,
    origin: 'https://admin.example.test',
    data,
  } as MessageEvent);
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
    type: 'REQUEST_CONFIG_IMPORT',
    payload: { request: data, sourceOrigin: 'https://admin.example.test' },
  });
  expect(window.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'IMPORT_REQUEST_ACCEPTED', requestId: 'r1' }),
    'https://admin.example.test'
  );
});

it('passes the background protocol error code back to the requesting origin', async () => {
  vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce(async () => ({
    success: false,
    error: 'IMPORT_BUSY',
    code: 'IMPORT_BUSY',
  }));
  await receive({
    source: window.parent,
    origin: 'https://admin.example.test',
    data: request(),
  } as MessageEvent);
  expect(window.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'ERROR', code: 'IMPORT_BUSY', requestId: 'r1' }),
    'https://admin.example.test'
  );
});
