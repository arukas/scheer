import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { groups, probe } from './probes.mjs';

const load = (path) =>
  execFileSync('tar', ['-xOzf', 'audit/evidence.tar.gz', path], { encoding: 'utf8' });
const hash = (text) => createHash('sha256').update(text).digest('hex');
const runs = JSON.parse(readFileSync('audit/runs.json'));
const key = JSON.parse(load('key.json'));
for (const { name, id, arm, tree, opens, artifact, failures } of runs) {
  assert.deepEqual(key[Number(name) - 1], { id, arm, tree });
  const log = load(`${id}.log`)
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    log.map(([path]) => path),
    opens
  );
  const js = load(`blind/${name}.js`);
  assert.equal(hash(js), artifact);
  const api = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
  const failed = [];
  for (const [group, cases] of Object.entries(groups)) {
    try {
      probe(api, cases);
    } catch {
      failed.push(group);
    }
  }
  assert.deepEqual(failed, failures);
}
