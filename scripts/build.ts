import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBuildEnv } from './env.js';

export async function runBuild(action = 'build', browser = 'chrome'): Promise<void> {
  if (!['build', 'zip', 'publish'].includes(action) || !['chrome', 'firefox'].includes(browser)) {
    throw new Error('用法：build.ts [build|zip|publish] [chrome|firefox]');
  }
  if (action === 'publish' && browser !== 'chrome') {
    throw new Error('发布仅支持 Chrome 产物');
  }

  // WXT 在读取项目配置后才加载环境，必须先准备 manifest key。
  loadBuildEnv();
  const publisher = action === 'publish' ? await import('./upload.js') : undefined;
  // WXT 二次加载环境可能覆盖显式空串，发布使用构建前的配置快照。
  const uploadConfig = publisher?.loadConfig();
  const { build, zip } = await import('wxt');
  if (action === 'build') {
    await build({ browser });
    return;
  }

  let artifact: { zipPath: string; dirPath: string } | undefined;
  await zip({
    browser,
    hooks: {
      'zip:extension:done': (wxt, zipPath) => {
        artifact = { zipPath, dirPath: wxt.config.outDir };
      },
    },
  });

  if (publisher) {
    if (!artifact) throw new Error('本次构建未生成扩展 ZIP');
    const results = await publisher.uploadArtifacts(
      artifact.zipPath,
      artifact.dirPath,
      uploadConfig
    );
    for (const result of results) {
      console.log(`  key: ${result.key}`);
      if (result.publicUrl) console.log(`  url: ${result.publicUrl}`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBuild(process.argv[2], process.argv[3]).catch((err: unknown) => {
    console.error('构建失败：', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
