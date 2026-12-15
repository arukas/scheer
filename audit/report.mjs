import { strict as assert } from 'node:assert';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { groups } from './probes.mjs';
const read = (p) => readFileSync('audit/' + p);
const protocol = JSON.parse(read('protocol.json'));
const hash = createHash('sha256')
  .update(read('protocol.json'))
  .update(read('probes.mjs'))
  .digest('hex');
assert.equal(hash, 'e3cb76c4b76367841b080e81656ceabdf301d364cc1f9c5eb3ec85f3b4200efb');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const claims = JSON.parse(gunzipSync(read('claims.json.gz')));
const paths = git('ls-tree', '-r', '--name-only', protocol.base)
  .trim()
  .split('\n')
  .filter((p) => p.endsWith('.md'));
assert.deepEqual(Object.keys(claims).sort(), paths);
const runs = JSON.parse(read('runs.json'));
const judge = [
  [1, 1, 1],
  [2, 1, 1],
  [3, 1, 1],
  [4, 1, 1],
  [5, 1, 1],
  [6, 1, 1],
  [7, 1, 1],
  [8, 1, 1],
  [9, 1, 1],
];
assert.equal(new Set(runs.map((r) => r.id)).size, 9);
const median = {};
for (const arm of ['A', 'B', 'C']) {
  const condition = runs.filter((r) => r.arm === arm);
  assert.equal(condition.length, protocol.runs);
  assert.equal(new Set(condition.map((r) => r.tree)).size, 1);
  for (const r of condition) {
    const [number, api, quality] = judge[Number(r.name) - 1];
    assert.equal(String(number), r.name);
    assert.equal(r.points, Object.keys(groups).length - r.failures.length);
    r.judge = [api, quality];
    r.total = r.points + api + quality;
    for (const p of r.opens.filter((p) => p.endsWith('.md')))
      assert(arm === 'A' || protocol.conditions[arm].includes(p));
  }
  median[arm] = condition.map((r) => r.total).sort((a, b) => a - b)[1];
}
let winner = 'C';
for (const arm of ['B', 'A']) if (median[arm] >= median[winner] + 2) winner = arm;
const files = paths.map((path) => {
  const text = git('show', protocol.base + ':' + path);
  const lines = text.replace(/\n$/, '').split('\n').length;
  const covered = new Set(),
    counts = { R: 0, E: 0, J: 0 };
  let flagged = 0;
  for (const [start, end, kind, claim, evidence] of claims[path]) {
    assert(
      start >= 1 &&
        start <= end &&
        end <= lines &&
        Object.hasOwn(counts, kind) &&
        claim &&
        evidence,
      path
    );
    counts[kind]++;
    if (/^GAP/i.test(evidence)) flagged++;
    for (let i = start; i <= end; i++) covered.add(i);
  }
  assert.equal(covered.size, lines, path);
  return {
    path,
    bytes: Buffer.byteLength(text),
    lines,
    ...counts,
    flagged,
    opens: runs.filter((r) => r.opens.includes(path)).length,
    remainingBytes: existsSync(path) ? readFileSync(path).length : 0,
  };
});
const totals = Object.fromEntries(
  Object.keys(files[0])
    .slice(1)
    .map((k) => [k, files.reduce((sum, f) => sum + f[k], 0)])
);
const result = {
  hash,
  median,
  winner,
  totals,
  files,
  claims: [
    'first line',
    'last line',
    'R code / E enforceable / J judgment or historical',
    'claim',
    'evidence or proposed check at base; flagged counts explicit GAP prefixes',
  ],
  excludedPilots: ['d12bfc05', 'dd920505', 'af7ee301'],
  limits: [
    'Pilot workers used external grep. Fresh replacements used logged snapshot reads. Worker call summaries matched hashed reads. No OS sandbox or independent system-prompt trace.',
    'Only B7 requested product-model.md, partially visible. No automatic repo instructions. One task measures discovery, not causal value of individual files.',
    'Initial judge response omitted one numeric column. Fresh blind regrade supplied both. Judge columns are API and maintainability.',
    'Historical specs and external visual references have unresolved gaps. No live storefront, deployment or Chrome acceptance run.',
  ],
};
writeFileSync('audit/inventory.json', JSON.stringify(result, null, 2) + '\n');
writeFileSync('audit/runs.json', JSON.stringify(runs, null, 2) + '\n');
execFileSync('node_modules/.bin/prettier', ['--write', 'audit/inventory.json', 'audit/runs.json']);
