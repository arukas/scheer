// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBuildEnv } from '../../scripts/env';

describe('build environment', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'scheer-env-'));
    vi.stubEnv('SCHEER_EXTENSION_KEY', undefined);
    vi.stubEnv('SCHEER_R15_BASE', undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await writeFile(join(root, '.env.local'), 'SCHEER_EXTENSION_KEY=local-key\n');
    await writeFile(join(root, '.env'), 'SCHEER_EXTENSION_KEY=base-key\nSCHEER_R15_BASE=base\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('loads local before base without printing environment contents', () => {
    loadBuildEnv(root);
    expect(process.env.SCHEER_EXTENSION_KEY).toBe('local-key');
    expect(process.env.SCHEER_R15_BASE).toBe('base');
    expect(console.log).not.toHaveBeenCalled();
  });

  it('keeps an explicit process environment value', () => {
    vi.stubEnv('SCHEER_EXTENSION_KEY', 'command-line-key');
    loadBuildEnv(root);
    expect(process.env.SCHEER_EXTENSION_KEY).toBe('command-line-key');
  });

  it('uses base when no local file exists', async () => {
    await rm(join(root, '.env.local'));
    loadBuildEnv(root);
    expect(process.env.SCHEER_EXTENSION_KEY).toBe('base-key');
  });

  it('loads the local key before WXT captures the manifest identity', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    const { default: config } = await import('../../wxt.config');
    if (typeof config.manifest !== 'function') throw new Error('Expected manifest function');
    const manifest = await config.manifest({
      browser: 'chrome',
      command: 'build',
      mode: 'production',
      manifestVersion: 3,
    });
    expect(manifest.key).toBe('local-key');
  });
});
