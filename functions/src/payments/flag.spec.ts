import { isBillingEnabled } from './flag';

describe('isBillingEnabled (BILLING_ENABLED)', () => {
  it('só liga com o valor exato "true"', () => {
    expect(isBillingEnabled({ BILLING_ENABLED: 'true' })).toBe(true);
  });

  it.each([undefined, '', 'false', 'TRUE', '1', 'yes'])('fica desligada com %s', (value) => {
    expect(isBillingEnabled(value === undefined ? {} : { BILLING_ENABLED: value })).toBe(false);
  });
});
