import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CONTRACT_SCHEMAS, type ContractName } from '../registry';

type ParityFixture = { valid: unknown[]; invalid: unknown[] };

const fixtureDir = join(__dirname, '..', '..', 'fixtures');

const load = (name: ContractName): ParityFixture =>
  JSON.parse(readFileSync(join(fixtureDir, `${name}.json`), 'utf8')) as ParityFixture;

describe.each(Object.keys(CONTRACT_SCHEMAS) as ContractName[])('%s parity fixtures', (name) => {
  const schema = CONTRACT_SCHEMAS[name];
  const fixture = load(name);

  it('accepts every valid fixture', () => {
    for (const item of fixture.valid) {
      expect(schema.safeParse(item).success).toBe(true);
    }
  });

  it('rejects every invalid fixture', () => {
    for (const item of fixture.invalid) {
      expect(schema.safeParse(item).success).toBe(false);
    }
  });
});
