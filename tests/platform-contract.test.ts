// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { PLATFORM_KEYS } from '../src/shared/schema';
import { getPlatformDisplayName } from '../src/shared/platform-labels';

it('registers unique platform keys and distinct nonempty default labels', () => {
  const labels = PLATFORM_KEYS.map((key) => getPlatformDisplayName(key).trim());
  expect(new Set(PLATFORM_KEYS).size).toBe(PLATFORM_KEYS.length);
  expect(labels).not.toContain('');
  expect(new Set(labels).size).toBe(PLATFORM_KEYS.length);
});

it.each(PLATFORM_KEYS)('%s has an extractor regression suite', (key) => {
  const name = key === 'wordpress' ? 'jsonld' : key;
  const suite = readFileSync(`tests/shared/extractors/${name}.test.ts`, 'utf8');
  expect(suite).toContain(`extractors/${name}`);
  expect(suite).toMatch(/\bexpect\(/);
});
