// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { PLATFORM_KEYS } from '../src/shared/schema';

const matrix = readFileSync('docs/platform-matrix.md', 'utf8');
const documented = [...matrix.matchAll(/^\|[^|]+\|\s*`(\w+)`\s*\|\s*`\w+`\s*\|$/gm)].map(
  (m) => m[1]
);

it('keeps the platform matrix in sync with supported keys', () => {
  expect(documented.sort()).toEqual([...PLATFORM_KEYS].sort());
});

it.each(PLATFORM_KEYS)('%s has an extractor regression suite', (key) => {
  const name = key === 'wordpress' ? 'jsonld' : key;
  const suite = readFileSync(`tests/shared/extractors/${name}.test.ts`, 'utf8');
  expect(suite).toContain(`extractors/${name}`);
  expect(suite).toMatch(/\bexpect\(/);
});
