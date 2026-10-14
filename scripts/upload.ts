/**
 * 上传构建产物到 S3 或 S3 兼容对象存储（如阿里云 OSS、MinIO、Cloudflare R2）。
 *
 * 配置通过环境变量读取：
 * - S3_ENDPOINT: 必填，如 https://oss-cn-hangzhou.aliyuncs.com
 * - S3_REGION: 必填，如 cn-hangzhou
 * - S3_BUCKET: 必填
 * - S3_ACCESS_KEY_ID: 必填
 * - S3_SECRET_ACCESS_KEY: 必填
 * - S3_PATH_PREFIX: 可选，默认 scheer
 * - S3_UPLOAD_DIR: 可选，是否同时上传指定目录，true/false，默认 false
 * - S3_FORCE_PATH_STYLE: 可选，MinIO 等需要，true/false，默认 false
 * - S3_PUBLIC_URL: 可选，用于生成公开访问链接，如 https://cdn.example.com
 */

import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import JSZip from 'jszip';
import { readdirSync } from 'node:fs';
import { basename, join, relative, extname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadBuildEnv } from './env.js';

export interface UploadConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  uploadDir: boolean;
  forcePathStyle: boolean;
  publicUrl?: string;
}

export interface UploadResult {
  key: string;
  filePath: string;
  publicUrl?: string;
}

function env(key: string, required = false, defaultValue?: string): string | undefined {
  const value = process.env[key] ?? defaultValue;
  if (required && !value) {
    throw new Error(`缺少必需的环境变量：${key}`);
  }
  return value;
}

function parseBoolean(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value === '') return defaultValue;
  return value.toLowerCase() === 'true' || value === '1';
}

export function loadConfig(): UploadConfig {
  return {
    endpoint: env('S3_ENDPOINT', true)!,
    region: env('S3_REGION', true)!,
    bucket: env('S3_BUCKET', true)!,
    accessKeyId: env('S3_ACCESS_KEY_ID', true)!,
    secretAccessKey: env('S3_SECRET_ACCESS_KEY', true)!,
    prefix: env('S3_PATH_PREFIX', false, 'scheer')!,
    uploadDir: parseBoolean(env('S3_UPLOAD_DIR', false), false),
    forcePathStyle: parseBoolean(env('S3_FORCE_PATH_STYLE', false), false),
    publicUrl: env('S3_PUBLIC_URL', false),
  };
}

function createS3Client(config: UploadConfig): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    forcePathStyle: config.forcePathStyle,
  });
}

export async function getVersion(): Promise<string> {
  const pkgPath = join(process.cwd(), 'package.json');
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as { version: string };
  if (typeof pkg.version !== 'string' || !pkg.version) {
    throw new Error('package.json 缺少有效版本号');
  }
  return pkg.version;
}

export function normalizePrefix(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, '');
}

export function buildObjectKey(prefix: string, version: string, filename: string): string {
  const normalized = normalizePrefix(prefix);
  return normalized ? `${normalized}/${version}/${filename}` : `${version}/${filename}`;
}

export function buildPublicUrl(publicUrlBase: string | undefined, key: string): string | undefined {
  if (!publicUrlBase) return undefined;
  const base = publicUrlBase.replace(/\/+$/, '');
  return `${base}/${key}`;
}

function getContentType(filePath: string): string {
  const map: Record<string, string> = {
    '.zip': 'application/zip',
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.txt': 'text/plain',
    '.xml': 'application/xml',
    '.webmanifest': 'application/manifest+json',
  };
  return map[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

async function uploadFile(
  client: S3Client,
  bucket: string,
  key: string,
  filePath: string,
  body: Buffer
): Promise<void> {
  const contentType = getContentType(filePath);

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
}

function walkFiles(dirPath: string): string[] {
  return readdirSync(dirPath, { withFileTypes: true }).flatMap((entry) => {
    const filePath = join(dirPath, entry.name);
    if (entry.isDirectory()) return walkFiles(filePath);
    if (entry.isFile()) return [filePath];
    throw new Error(`产物目录包含非普通文件：${filePath}`);
  });
}

export async function uploadArtifacts(
  zipPath: string,
  dirPath?: string,
  config?: UploadConfig
): Promise<UploadResult[]> {
  if (!zipPath) throw new Error('请明确指定本次构建的 ZIP 路径');
  const version = await getVersion();
  const zipBody = await readFile(zipPath);
  const archive = await JSZip.loadAsync(zipBody, { checkCRC32: true });
  const manifestFile = archive.file('manifest.json');
  if (!manifestFile) throw new Error('ZIP 缺少 manifest.json');
  const manifest: unknown = JSON.parse(await manifestFile.async('string'));
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('version' in manifest) ||
    manifest.version !== version
  ) {
    throw new Error(`ZIP manifest 版本与当前 package.json（${version}）不一致`);
  }
  if (!('manifest_version' in manifest) || manifest.manifest_version !== 3) {
    throw new Error('上传仅支持 Chrome MV3 产物');
  }

  const resolvedConfig = config ?? loadConfig();
  const directoryFiles: { filePath: string; relativePath: string; body: Buffer }[] = [];
  if (resolvedConfig.uploadDir) {
    if (!dirPath) throw new Error('S3_UPLOAD_DIR=true 时必须指定与 ZIP 对应的产物目录');
    const files = walkFiles(dirPath);
    if (files.length !== Object.values(archive.files).filter((file) => !file.dir).length) {
      throw new Error('产物目录与 ZIP 文件列表不一致');
    }
    for (const filePath of files) {
      const relativePath = relative(dirPath, filePath).replaceAll('\\', '/');
      const zipFile = archive.file(relativePath);
      const body = await readFile(filePath);
      if (!zipFile || !body.equals(await zipFile.async('nodebuffer'))) {
        throw new Error(`产物目录与 ZIP 内容不一致：${relativePath}`);
      }
      directoryFiles.push({ filePath, relativePath, body });
    }
  }

  // 所有产物校验完成后再创建客户端，上传已经校验的字节，避免文件变更造成错包。
  const client = createS3Client(resolvedConfig);
  const results: UploadResult[] = [];
  const zipName = basename(zipPath);
  const zipKey = buildObjectKey(resolvedConfig.prefix, version, zipName);

  console.log(`上传 zip: ${zipPath} -> s3://${resolvedConfig.bucket}/${zipKey}`);
  await uploadFile(client, resolvedConfig.bucket, zipKey, zipPath, zipBody);
  results.push({
    key: zipKey,
    filePath: zipPath,
    publicUrl: buildPublicUrl(resolvedConfig.publicUrl, zipKey),
  });
  console.log('✓ zip 上传完成');

  if (resolvedConfig.uploadDir) {
    console.log(`上传目录: ${dirPath}`);
    for (const { filePath, relativePath, body } of directoryFiles) {
      const key = buildObjectKey(resolvedConfig.prefix, version, `chrome-mv3/${relativePath}`);
      await uploadFile(client, resolvedConfig.bucket, key, filePath, body);
      results.push({ key, filePath, publicUrl: buildPublicUrl(resolvedConfig.publicUrl, key) });
    }
    console.log(`✓ 目录上传完成，共 ${directoryFiles.length} 个文件`);
  }

  return results;
}

async function main() {
  loadBuildEnv();
  const zipPath = process.argv[2];
  if (!zipPath) throw new Error('用法：npm run upload -- <ZIP 路径> [产物目录]');
  const results = await uploadArtifacts(zipPath, process.argv[3]);

  console.log('\n上传结果：');
  for (const result of results) {
    console.log(`  key: ${result.key}`);
    if (result.publicUrl) {
      console.log(`  url: ${result.publicUrl}`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error('上传失败：', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
