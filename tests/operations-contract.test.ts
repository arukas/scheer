import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createLogger, setLogWriter } from '../src/shared/logger';
import { getDebugLogs } from '../src/shared/storage';
import { DEFAULT_CONFIG, DEFAULT_DEBUG_LOGS } from '../src/shared/schema';
import { validateImportRequest, sanitizeImportedConfig } from '../src/shared/integration';
// @ts-expect-error The standalone SDK ships as JavaScript without TypeScript declarations.
import { requestExtensionConfigImport } from '../sdk/extension-import.js';

vi.mock('../src/shared/storage', () => ({ getDebugLogs: vi.fn() }));

// Only evaluate the manifest factory. WXT's build engine needs a Node environment.
vi.mock('wxt', () => ({ defineConfig: (config: unknown) => config }));
vi.mock('vite-tsconfig-paths', () => ({ default: vi.fn() }));
vi.mock('../scripts/env', () => ({ loadBuildEnv: vi.fn() }));

const originalHead = document.head.innerHTML;
const originalUrl = location.href;

afterEach(() => {
  setLogWriter(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  history.replaceState(null, '', originalUrl);
  document.head.innerHTML = originalHead;
  document.body.replaceChildren();
  document.documentElement.removeAttribute('lang');
});

const extensionId = 'llgkpplbkghofbpkldbnckmljcmfiajg';
const origin = `chrome-extension://${extensionId}`;
const config = { server: { base: 'https://api.example.com', secret: 'test-secret' } };

function startImport() {
  vi.useFakeTimers();
  const result = requestExtensionConfigImport({ extensionId, config });
  const frame = document.querySelector('iframe')!;
  const source = frame.contentWindow!;
  const post = vi.spyOn(source, 'postMessage').mockImplementation(() => {});
  function reply(data: Record<string, unknown>, overrides: MessageEventInit = {}) {
    window.dispatchEvent(
      new MessageEvent('message', {
        source,
        origin,
        data: { protocol: 'scheer-config-import', version: 1, type: 'BRIDGE_READY', ...data },
        ...overrides,
      })
    );
  }
  return { result, frame, post, reply };
}

it('SDK handshake binds one request to the exact bridge and correlates acceptance', async () => {
  const { result, frame, post, reply } = startImport();
  expect(frame.src).toBe(`${origin}/bridge.html`);
  expect(frame.hidden).toBe(true);
  expect(frame.getAttribute('aria-hidden')).toBe('true');
  frame.dispatchEvent(new Event('load'));
  reply({}, { source: window });
  reply({}, { origin: 'https://example.org' });
  reply({ version: 2 });
  reply({ protocol: 'extension-config-import' });
  expect(post).not.toHaveBeenCalled();
  reply({});
  reply({});
  expect(post).toHaveBeenCalledOnce();
  const [message, target] = post.mock.calls[0];
  expect(target).toBe(origin);
  const request = validateImportRequest(message);
  expect(request.timestamp).toBe(Date.now());
  expect(request.requestId).toMatch(/^[a-f0-9-]{36}$/i);
  expect(sanitizeImportedConfig(request.config)).toEqual(config);
  const type = 'IMPORT_REQUEST_ACCEPTED';
  reply({ type, requestId: 'other' });
  reply({ type, requestId: request.requestId }, { origin: 'https://example.org' });
  expect(frame.isConnected).toBe(true);
  reply({ type, requestId: request.requestId });
  await expect(result).resolves.toEqual({ requestId: request.requestId, accepted: true });
  expect(frame.isConnected).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('SDK timeout removes the unanswered frame and listener at two seconds', async () => {
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  const { result, frame } = startImport();
  const listener = add.mock.calls.find(([type]) => type === 'message')![1];
  frame.dispatchEvent(new Event('load'));
  vi.advanceTimersByTime(1999);
  expect(frame.isConnected).toBe(true);
  vi.advanceTimersByTime(1);
  await expect(result).rejects.toThrow('Extension not installed or bridge unavailable');
  expect(remove).toHaveBeenCalledWith('message', listener);
  expect(frame.isConnected).toBe(false);
});

it.each([
  [{ code: 'INVALID_FIELD', message: 'server.base: invalid URL' }, 'server.base: invalid URL'],
  [{ code: 'IMPORT_BUSY' }, 'IMPORT_BUSY'],
  [{}, 'Extension import failed'],
])(
  'SDK rejection prefers the bridge message then code then fallback for %j',
  async (error, text) => {
    const { result, post, frame, reply } = startImport();
    reply({});
    const { requestId } = validateImportRequest(post.mock.calls[0][0]);
    reply({ type: 'ERROR', requestId, ...error });
    await expect(result).rejects.toThrow(text);
    expect(frame.isConnected).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  }
);

it('confirmation preview renders inert text, masks credentials and submits only its identity', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  history.replaceState(null, '', '/import.html?generation=gen-1');
  document.body.innerHTML = '<div id="root"></div>';
  const label = '<img src=x onerror=alert(1)>';
  const proposed = {
    server: { ...config.server, headers: { 'X-Key': 'private-header' } },
    ui: { brand_name: label },
  };
  const sendMessage = vi
    .fn()
    .mockResolvedValueOnce({
      pending: { sourceOrigin: 'https://admin.example.org', config: proposed },
      current: {
        ...DEFAULT_CONFIG,
        server: { ...DEFAULT_CONFIG.server, secret: 'previous-secret' },
      },
      merged: { server: { ...DEFAULT_CONFIG.server, ...proposed.server } },
      fingerprint: 'preview-1',
    })
    .mockRejectedValueOnce(new Error('save failed'));
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  await act(async () => {
    await import('../entrypoints/import/import');
  });
  const text = document.body.textContent!;
  expect(text).toContain('https://admin.example.org');
  expect(text).toContain('https://api.example.com/scheer/products');
  expect(text).toContain('https://api.example.com/scheer/me');
  expect(text).toContain(label);
  expect(document.querySelector('img')).toBeNull();
  expect(text).toContain('••••••••');
  expect(text).not.toMatch(/previous-secret|test-secret|private-header/);
  expect(sendMessage).toHaveBeenCalledTimes(1);
  const buttons = document.querySelectorAll('button');
  await act(async () => buttons[1].click());
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: 'CONFIRM_CONFIG_IMPORT',
    payload: { generation: 'gen-1', fingerprint: 'preview-1' },
  });
  expect(document.querySelector('.import-status')?.textContent).toContain('importFailed');
  expect([...buttons].every((button) => !button.disabled)).toBe(true);
});

it('log policy updates console and persistence independently on a live logger', async () => {
  const output: unknown[][] = [];
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      output.push(args);
    });
  }
  const writer = vi.fn(async () => {});
  setLogWriter(writer);
  const logger = createLogger('contract');
  const levels = ['debug', 'info', 'warn', 'error'] as const;
  for (const enabled of [false, true]) {
    for (const persist of [false, true]) {
      for (const level of levels) {
        vi.mocked(getDebugLogs).mockResolvedValue({
          ...DEFAULT_DEBUG_LOGS,
          enabled,
          persist,
          level,
        });
        output.length = 0;
        writer.mockClear();
        for (const severity of levels) await logger[severity](severity, { token: 'private' });
        const allowed = levels.slice(Math.max(levels.indexOf(level), enabled ? 0 : 1));
        expect(output).toEqual(
          allowed.map((name) => [`[contract] ${name}`, { token: '<redacted>' }])
        );
        expect(writer.mock.calls).toEqual(
          (enabled && persist ? allowed : []).map((name) => [
            expect.objectContaining({ level: name, payload: { token: '<redacted>' } }),
          ])
        );
      }
    }
  }
});

it.each(['/', '/privacy/'])(
  'website locale follows the browser then the saved selection on %s',
  async (path) => {
    const preferences = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => preferences.get(key) ?? null,
      setItem: (key: string, value: string) => preferences.set(key, value),
    });
    history.replaceState(null, '', path);
    const html = readFileSync(`website/public${path}index.html`, 'utf8');
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('es-MX');
    async function load() {
      const page = new DOMParser().parseFromString(html, 'text/html');
      document.head.innerHTML = page.head.innerHTML;
      document.body.innerHTML = page.body.innerHTML;
      vi.resetModules();
      // @ts-expect-error The static website is plain browser JavaScript.
      await import('../website/public/i18n.js');
      return document.querySelector<HTMLSelectElement>('[data-language]')!;
    }
    const select = await load();
    expect(select.value).toBe('es');
    const spanish = document.title;
    select.value = 'en';
    select.dispatchEvent(new Event('change'));
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).not.toBe(spanish);
    const restored = await load();
    expect(restored.value).toBe('en');
    restored.value = 'zh';
    restored.dispatchEvent(new Event('change'));
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toBe(new DOMParser().parseFromString(html, 'text/html').title);
  }
);

it('manifest exposure limits the import bridge and key to Chrome', async () => {
  vi.stubEnv('SCHEER_EXTENSION_KEY', 'test-public-key');
  const { default: config } = await import('../wxt.config');
  const manifest = config.manifest;
  if (typeof manifest !== 'function') throw new Error('Expected browser-specific manifest');
  const build = { command: 'build', mode: 'production', manifestVersion: 3 } as const;
  const chrome = await manifest({ ...build, browser: 'chrome' });
  expect(chrome.key).toBe('test-public-key');
  expect(chrome.web_accessible_resources).toEqual([
    { resources: ['bridge.html'], matches: ['http://*/*', 'https://*/*'] },
  ]);
  expect(chrome.externally_connectable).toBeUndefined();
  expect(chrome.permissions).toContain('storage');
  expect(chrome.permissions).not.toContain('tabs');
  expect(chrome.host_permissions ?? []).not.toContain('<all_urls>');
  const firefox = await manifest({ ...build, browser: 'firefox' });
  expect(firefox.key).toBeUndefined();
  expect(firefox.web_accessible_resources).toBeUndefined();
});

it('check pipeline runs quality gates before a local build and keeps publishing explicit', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  expect(scripts.check.split(/\s*&&\s*/)).toEqual([
    'npm run lint',
    'npm run type-check',
    'npm test',
    'npm run check:i18n',
    'npm run build',
  ]);
  expect(scripts.build).toMatch(/scripts\/build\.ts build$/);
  expect(scripts.zip).toMatch(/scripts\/build\.ts zip$/);
  expect(scripts['build:upload']).toMatch(/scripts\/build\.ts publish$/);
  expect(scripts['zip:upload']).toBe(scripts['build:upload']);
});

it('release workflow guards the version and replaces only a GitHub release asset', () => {
  const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
  expect(workflow).toMatch(/release:\s+types: \[published\]/);
  expect(workflow).toContain('expected_tag="v${package_version}"');
  expect(workflow).toMatch(
    /if \[\[ "\$RELEASE_TAG" != "\$expected_tag" \]\]; then[^]*?exit 1\s+fi\s+- run: npm ci/
  );
  expect([...workflow.matchAll(/- run: (npm .+)/g)].map((match) => match[1])).toEqual([
    'npm ci',
    'npm run lint',
    'npm run type-check',
    'npm test',
    'npm run check:i18n',
  ]);
  expect(workflow).toMatch(/npm run check:i18n[^]*?run: npm run zip\s/);
  expect(workflow).toContain('release_asset="dist/scheer-${package_version}-chrome.zip"');
  expect(workflow).toContain('gh release upload "$RELEASE_TAG" "$release_asset" --clobber');
  expect(workflow).not.toMatch(/:upload|npm run upload|scripts\/upload|S3_/);
});
