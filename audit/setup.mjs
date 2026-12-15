import console from 'node:console';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes, randomInt, createHash } from 'node:crypto';
const protocol = JSON.parse(readFileSync('audit/protocol.json'));
const root = 'dist/ablation';
mkdirSync('dist', { recursive: true });
mkdirSync(root);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const rows = [];
for (const [arm, docs] of Object.entries(protocol.conditions)) {
  const files = git('ls-tree', '-r', '--name-only', protocol.base)
    .split('\n')
    .filter((p) => !p.endsWith('.md') || arm === 'A' || docs.includes(p));
  for (let i = 0; i < protocol.runs; i++) {
    const id = randomBytes(4).toString('hex');
    const dir = root + '/' + id;
    mkdirSync(dir);
    const tar = execFileSync('git', ['archive', protocol.base, ...files], { maxBuffer: 20000000 });
    execFileSync('tar', ['-xf', '-', '-C', dir], { input: tar });
    const g = (...args) => git('-C', dir, ...args);
    g('init', '-q');
    g('add', '-f', '--', ...files);
    g('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'snapshot');
    if (g('status', '--porcelain') || g('ls-files') !== files.sort().join('\n'))
      throw Error('dirty snapshot');
    for (const line of g('ls-tree', '-r', 'HEAD').split('\n'))
      if (line !== git('ls-tree', protocol.base, '--', line.split('\t')[1])) throw Error(line);
    rows.push({ id, arm, tree: g('rev-parse', 'HEAD^{tree}') });
  }
}
for (let i = rows.length - 1; i > 0; i--) {
  const j = randomInt(i + 1);
  [rows[j], rows[i]] = [rows[i], rows[j]];
}
writeFileSync(root + '/key.json', JSON.stringify(rows));
console.log(
  rows.map((r) => r.id),
  createHash('sha256')
    .update(readFileSync('audit/protocol.json'))
    .update(readFileSync('audit/probes.mjs'))
    .digest('hex')
);
