// @vitest-environment node
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { version } from '../../package.json';
import { uploadArtifacts, type UploadConfig } from '../../scripts/upload';

const mocks = vi.hoisted(() => ({ client: vi.fn(), send: vi.fn() }));
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    constructor(config: unknown) {
      mocks.client(config);
    }
    send = mocks.send;
  },
  PutObjectCommand: class {
    constructor(public input: Record<string, unknown>) {}
  },
}));

describe('artifact upload', () => {
  let root: string;
  const config: UploadConfig = {
    endpoint: 'https://s3.example.test',
    region: 'test',
    bucket: 'test-bucket',
    accessKeyId: 'test-key',
    secretAccessKey: 'test-secret',
    prefix: '/scheer/',
    uploadDir: false,
    forcePathStyle: false,
    publicUrl: 'https://cdn.example.test/',
  };

  async function artifact(manifest: unknown = { manifest_version: 3, version }) {
    const dirPath = join(root, 'chrome-mv3');
    await mkdir(join(dirPath, 'assets'), { recursive: true });
    const zip = new JSZip();
    for (const [name, body] of Object.entries({
      'manifest.json': JSON.stringify(manifest),
      'assets/background.js': 'console.log("current-build")',
    })) {
      zip.file(name, body);
      await writeFile(join(dirPath, name), body);
    }
    const zipPath = join(root, 'current-chrome.zip');
    await writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
    return { zipPath, dirPath };
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'scheer-upload-'));
    vi.resetAllMocks();
    mocks.send.mockResolvedValue({});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('uploads the explicit ZIP bytes under the verified package version', async () => {
    const { zipPath } = await artifact();
    const results = await uploadArtifacts(zipPath, undefined, config);
    const key = `scheer/${version}/current-chrome.zip`;
    expect(results).toEqual([
      { key, filePath: zipPath, publicUrl: `https://cdn.example.test/${key}` },
    ]);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0][0].input).toEqual({
      Bucket: 'test-bucket',
      Key: key,
      Body: await readFile(zipPath),
      ContentType: 'application/zip',
    });
  });

  it('rejects an old version with a newer mtime before creating a client', async () => {
    const { zipPath } = await artifact({ manifest_version: 3, version: '0.0.1' });
    const future = new Date(Date.now() + 60_000);
    await utimes(zipPath, future, future);
    await expect(uploadArtifacts(zipPath, undefined, config)).rejects.toThrow('版本');
    expect(mocks.client).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([
    ['missing version', { manifest_version: 3 }],
    ['non-string version', { manifest_version: 3, version: 3 }],
    ['null manifest', null],
    ['MV2 artifact', { manifest_version: 2, version }],
  ])('rejects %s before any network call', async (_name, manifest) => {
    const { zipPath } = await artifact(manifest);
    await expect(uploadArtifacts(zipPath, undefined, config)).rejects.toThrow();
    expect(mocks.client).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('rejects a ZIP without a manifest', async () => {
    const zipPath = join(root, 'missing-manifest.zip');
    await writeFile(zipPath, await new JSZip().generateAsync({ type: 'nodebuffer' }));
    await expect(uploadArtifacts(zipPath, undefined, config)).rejects.toThrow('缺少 manifest');
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it('requires an explicit ZIP path', async () => {
    await expect(uploadArtifacts('', undefined, config)).rejects.toThrow('明确指定');
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it('uploads a directory only when every file matches the ZIP', async () => {
    const { zipPath, dirPath } = await artifact();
    const results = await uploadArtifacts(zipPath, dirPath, { ...config, uploadDir: true });
    expect(mocks.send).toHaveBeenCalledTimes(3);
    expect(results.map((result) => result.key).sort()).toEqual([
      `scheer/${version}/chrome-mv3/assets/background.js`,
      `scheer/${version}/chrome-mv3/manifest.json`,
      `scheer/${version}/current-chrome.zip`,
    ]);
  });

  it.each(['changed', 'extra', 'missing', 'renamed', 'symlink'])(
    'rejects a %s directory before uploading even the ZIP',
    async (change) => {
      const { zipPath, dirPath } = await artifact();
      const script = join(dirPath, 'assets/background.js');
      if (change === 'changed') await writeFile(script, 'different build with the same version');
      if (change === 'extra') await writeFile(join(dirPath, 'extra.js'), 'extra');
      if (change === 'missing' || change === 'renamed' || change === 'symlink') await rm(script);
      if (change === 'renamed')
        await writeFile(join(dirPath, 'other.js'), 'console.log("current-build")');
      if (change === 'symlink') await symlink(join(dirPath, 'manifest.json'), script);
      await expect(
        uploadArtifacts(zipPath, dirPath, { ...config, uploadDir: true })
      ).rejects.toThrow();
      expect(mocks.client).not.toHaveBeenCalled();
      expect(mocks.send).not.toHaveBeenCalled();
    }
  );

  it('requires the directory path when directory upload is enabled', async () => {
    const { zipPath } = await artifact();
    await expect(
      uploadArtifacts(zipPath, undefined, { ...config, uploadDir: true })
    ).rejects.toThrow('必须指定');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('uses validated bytes even if files change after the first S3 request', async () => {
    const { zipPath, dirPath } = await artifact();
    mocks.send.mockImplementationOnce(async () => {
      await writeFile(join(dirPath, 'assets/background.js'), 'changed after validation');
    });
    await uploadArtifacts(zipPath, dirPath, { ...config, uploadDir: true });
    const scriptCommand = mocks.send.mock.calls.find(([command]) =>
      command.input.Key.endsWith('/assets/background.js')
    )?.[0];
    expect(scriptCommand.input.Body.toString()).toBe('console.log("current-build")');
  });

  it('propagates S3 failure rather than reporting a successful upload', async () => {
    const { zipPath } = await artifact();
    mocks.send.mockRejectedValueOnce(new Error('S3 unavailable'));
    await expect(uploadArtifacts(zipPath, undefined, config)).rejects.toThrow('S3 unavailable');
  });

  it('R15: changing any byte in the release directory prevents upload', async () => {
    const { zipPath, dirPath } = await artifact();
    const file = join(dirPath, 'assets/background.js');
    const original = await readFile(file);
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: original.length - 1 }),
        fc.integer({ min: 1, max: 255 }),
        async (index, mask) => {
          const changed = Buffer.from(original);
          changed[index] ^= mask;
          await writeFile(file, changed);
          await expect(
            uploadArtifacts(zipPath, dirPath, { ...config, uploadDir: true })
          ).rejects.toThrow();
          expect(mocks.client).not.toHaveBeenCalled();
          expect(mocks.send).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 32 }
    );
  });

  it('R15: corrupt ZIP payload bytes fail CRC before opening an upload client', async () => {
    const { zipPath } = await artifact();
    const original = await readFile(zipPath);
    const body = Buffer.from('console.log("current-build")');
    const offset = original.indexOf(body);
    expect(offset).toBeGreaterThan(0);
    await fc.assert(
      fc.asyncProperty(fc.nat(body.length - 1), fc.nat(7), async (index, bit) => {
        const corrupted = Buffer.from(original);
        corrupted[offset + index] ^= 1 << bit;
        await writeFile(zipPath, corrupted);
        await expect(uploadArtifacts(zipPath, undefined, config)).rejects.toThrow(/CRC/i);
        expect(mocks.client).not.toHaveBeenCalled();
        expect(mocks.send).not.toHaveBeenCalled();
      }),
      { numRuns: 20 }
    );
  });
});
