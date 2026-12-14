// node --import tsx scripts/measure-blocks.ts [git-ref]
// Exact runs of >= 6 nonblank, trimmed source lines. Keep comments and literals.
// Visit paths and lines in order. Count each later matching line once, even
// when windows overlap. Exclude overlapping self-matches within one window.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ref = process.argv[2];
const list = ref
  ? ['ls-tree', '-r', '-z', '--name-only', ref]
  : ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
const paths = execFileSync('git', [...list, '--', 'entrypoints', 'src', 'sdk', 'website'])
  .toString()
  .split('\0')
  .filter((path) => /\.(tsx?|m?js|css|html)$/.test(path))
  .sort();
const size = 6;
const seen = new Map<string, { path: string; index: number; line: number }>();
let total = 0;
let duplicates = 0;
let blocks = 0;
for (const path of paths) {
  const source = ref
    ? execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8' })
    : readFileSync(path, 'utf8');
  const lines = source
    .split('\n')
    .map((text, i) => ({ text: text.trim(), line: i + 1 }))
    .filter(({ text }) => text);
  total += lines.length;
  let end = 0;
  for (let i = 0; i + size <= lines.length; i++) {
    const key = lines
      .slice(i, i + size)
      .map(({ text }) => text)
      .join('\n');
    const first = seen.get(key);
    if (!first) {
      seen.set(key, { path, index: i, line: lines[i].line });
      continue;
    }
    if (first.path === path && i - first.index < size) continue;
    if (!end || i > end) {
      blocks++;
      console.log(`${path}:${lines[i].line} matches ${first.path}:${first.line}`);
    }
    duplicates += i + size - Math.max(i, end);
    end = i + size;
  }
}
console.log({ files: paths.length, total, blocks, duplicates });
