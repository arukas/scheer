import console from 'node:console';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [, , id, ...paths] = process.argv;
if (!/^[a-f0-9]{8}$/.test(id)) throw Error('invalid id');
const cwd = 'dist/ablation/' + id;
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const files = git('ls-files').trim().split('\n');
for (const path of paths.length ? paths : ['LIST']) {
  const text =
    path === 'LIST'
      ? files.join('\n')
      : files.includes(path)
        ? git('show', 'HEAD:' + path)
        : 'missing';
  appendFileSync(
    cwd + '.log',
    JSON.stringify([path, createHash('sha256').update(text).digest('hex')]) + '\n'
  );
  console.log(text);
}
