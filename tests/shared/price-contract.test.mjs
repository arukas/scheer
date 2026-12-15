import { it } from 'vitest';
import * as api from '../../src/shared/price';
import { groups, probe } from '../../audit/probes.mjs';

for (const [name, cases] of Object.entries(groups)) {
  it(`price contract — ${name}`, () => probe(api, cases));
}
