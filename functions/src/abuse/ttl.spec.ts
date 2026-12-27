import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface FieldOverride {
  collectionGroup: string;
  fieldPath: string;
  ttl?: boolean;
}

const config = JSON.parse(
  readFileSync(resolve(__dirname, '../../../firestore.indexes.json'), 'utf8'),
) as { fieldOverrides: FieldOverride[] };

describe('TTL dos contadores de abuso', () => {
  it.each([
    'rateLimits',
    'abuseSignals',
    'safetyBudget',
    'safetyCalls',
    'safetyRefusals',
    'globalSpend',
  ])('apaga %s pelo expiresAt', (collectionGroup) => {
    expect(config.fieldOverrides).toContainEqual(
      expect.objectContaining({ collectionGroup, fieldPath: 'expiresAt', ttl: true }),
    );
  });
});
