// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InlineConfig, Wxt, WxtHooks } from 'wxt';
import { runBuild } from '../../scripts/build';

const mocks = vi.hoisted(() => ({
  build: vi.fn(),
  zip: vi.fn<(config: InlineConfig) => Promise<string[]>>(),
  loadEnv: vi.fn(),
  loadConfig: vi.fn(),
  upload: vi.fn(),
}));
vi.mock('wxt', () => ({ build: mocks.build, zip: mocks.zip }));
vi.mock('../../scripts/env.js', () => ({ loadBuildEnv: mocks.loadEnv }));
vi.mock('../../scripts/upload.js', () => ({
  loadConfig: mocks.loadConfig,
  uploadArtifacts: mocks.upload,
}));

describe('build entrypoints', () => {
  const zipPath = '/tmp/current-build.zip';
  const dirPath = '/tmp/current-build/chrome-mv3';
  const uploadConfig = { publicUrl: '' };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.loadEnv.mockImplementation(() => vi.stubEnv('SCHEER_EXTENSION_KEY', 'test-key'));
    mocks.build.mockImplementation(async () => {
      expect(process.env.SCHEER_EXTENSION_KEY).toBe('test-key');
    });
    mocks.zip.mockImplementation(async (config) => {
      expect(process.env.SCHEER_EXTENSION_KEY).toBe('test-key');
      const hooks = config.hooks as Partial<WxtHooks> | undefined;
      await hooks?.['zip:extension:done']?.({ config: { outDir: dirPath } } as Wxt, zipPath);
      return [zipPath, '/tmp/current-sources.zip'];
    });
    mocks.upload.mockResolvedValue([]);
    mocks.loadConfig.mockReturnValue(uploadConfig);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(['build', 'zip'])(
    '%s never uploads, even with the legacy auto-upload flag',
    async (action) => {
      vi.stubEnv('S3_AUTO_UPLOAD', 'true');
      await runBuild(action);
      expect(mocks.loadEnv).toHaveBeenCalledOnce();
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.loadConfig).not.toHaveBeenCalled();
      expect(mocks.build).toHaveBeenCalledTimes(action === 'build' ? 1 : 0);
      expect(mocks.zip).toHaveBeenCalledTimes(action === 'zip' ? 1 : 0);
    }
  );

  it('publishes only the exact ZIP and directory from this zip operation without a second build', async () => {
    await runBuild('publish');
    expect(mocks.zip).toHaveBeenCalledOnce();
    expect(mocks.build).not.toHaveBeenCalled();
    expect(mocks.upload).toHaveBeenCalledWith(zipPath, dirPath, uploadConfig);
  });

  it('keeps publish configuration captured before WXT reloads environment', async () => {
    vi.stubEnv('S3_PUBLIC_URL', '');
    mocks.loadConfig.mockImplementation(() => ({ publicUrl: process.env.S3_PUBLIC_URL }));
    const zip = mocks.zip.getMockImplementation()!;
    mocks.zip.mockImplementation(async (config) => {
      vi.stubEnv('S3_PUBLIC_URL', 'https://different.example.test');
      return zip(config);
    });
    await runBuild('publish');
    expect(mocks.upload).toHaveBeenCalledWith(zipPath, dirPath, { publicUrl: '' });
  });

  it('does not reuse an older artifact when the ZIP hook produces nothing', async () => {
    mocks.zip.mockResolvedValue(['/tmp/old-build.zip']);
    await expect(runBuild('publish')).rejects.toThrow('本次构建未生成扩展 ZIP');
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('does not upload after a build failure', async () => {
    mocks.zip.mockRejectedValue(new Error('build failed'));
    await expect(runBuild('publish')).rejects.toThrow('build failed');
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('prepares the same environment for a Firefox build', async () => {
    await runBuild('build', 'firefox');
    expect(mocks.loadEnv).toHaveBeenCalledOnce();
    expect(mocks.build).toHaveBeenCalledWith({ browser: 'firefox' });
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown', 'chrome'],
    ['build', 'unknown'],
    ['publish', 'firefox'],
  ])('rejects unsupported entrypoint %s / %s before doing work', async (action, browser) => {
    await expect(runBuild(action, browser)).rejects.toThrow();
    expect(mocks.loadEnv).not.toHaveBeenCalled();
    expect(mocks.build).not.toHaveBeenCalled();
    expect(mocks.zip).not.toHaveBeenCalled();
  });
});
