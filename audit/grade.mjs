import console from 'node:console';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import ts from 'typescript';
import { groups, probe } from './probes.mjs';
const root = 'dist/ablation/';
const read = (p) => readFileSync(root + p, 'utf8');
const sha = (text) => createHash('sha256').update(text).digest('hex');
const print = (text) =>
  ts
    .createPrinter({ removeComments: true })
    .printFile(ts.createSourceFile('price.ts', text, ts.ScriptTarget.Latest, true));
const results = [];
mkdirSync(root + 'blind', { recursive: true });
for (const [i, { id, arm, tree }] of JSON.parse(read('key.json')).entries()) {
  const name = String(i + 1);
  const git = (...args) => execFileSync('git', ['-C', root + id, ...args], { encoding: 'utf8' });
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('rev-parse', 'HEAD^{tree}').trim(), tree);
  const opens = read(id + '.log')
    .trim()
    .split('\n')
    .map((row) => {
      const [p, h] = JSON.parse(row);
      assert.equal(h, sha(p === 'LIST' ? git('ls-files').trim() : git('show', 'HEAD:' + p)));
      return p;
    });
  const source = read(id + '.ts');
  const file = root + 'blind/' + name;
  writeFileSync(root + 'base.ts', print(git('show', 'HEAD:src/shared/price.ts')));
  writeFileSync(file + '.ts', print(source));
  const diff = spawnSync('diff', ['-u', root + 'base.ts', file + '.ts'], { encoding: 'utf8' });
  assert.equal(diff.status, 1);
  writeFileSync(file + '.diff', diff.stdout.split('\n').slice(2).join('\n'));
  execFileSync('node_modules/.bin/tsc', [
    '--strict',
    '--skipLibCheck',
    '--target',
    'es2022',
    '--module',
    'esnext',
    '--removeComments',
    root + id + '.ts',
  ]);
  const js = read(id + '.js');
  writeFileSync(file + '.js', js);
  const api = await import('../' + root + id + '.js');
  const failures = [];
  for (const [group, cases] of Object.entries(groups)) {
    try {
      probe(api, cases);
    } catch (e) {
      failures.push(group);
      console.log(name, group, e.message.slice(0, 100));
    }
  }
  results.push({
    name,
    id,
    arm,
    tree,
    opens,
    artifact: sha(js),
    failures,
    points: Object.keys(groups).length - failures.length,
  });
}
writeFileSync(root + 'results.json', JSON.stringify(results));
