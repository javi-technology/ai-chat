import { monthlyParametersSchema, monthlyReportSchema, reportMonthSchema } from './monthly-report';

const FULL = {
  brlPerUsdE4: 54_000,
  openrouterFeeBps: 550,
  paymentFeeBps: 400,
  taxBps: 600,
};

describe('reportMonthSchema', () => {
  it.each(['2026-12', '2027-01'])('aceita %s', (month) => {
    expect(reportMonthSchema.parse(month)).toBe(month);
  });

  it.each(['2026-13', '2026-00', '2026-1', '1999-01', '2026-12-01', ''])('recusa "%s"', (month) => {
    expect(reportMonthSchema.safeParse(month).success).toBe(false);
  });
});

describe('monthlyParametersSchema', () => {
  it('aceita os quatro campos inteiros, e o zero digitado vale como zero', () => {
    expect(monthlyParametersSchema.parse(FULL)).toEqual(FULL);
    expect(monthlyParametersSchema.parse({ ...FULL, taxBps: 0 }).taxBps).toBe(0);
  });

  it('null é "sem dado"; campo omitido é recusado, para o silêncio não virar valor', () => {
    expect(monthlyParametersSchema.parse({ ...FULL, taxBps: null }).taxBps).toBeNull();
    const omitted = { ...FULL, taxBps: undefined };
    expect(monthlyParametersSchema.safeParse(omitted).success).toBe(false);
  });

  it.each([
    ['câmbio zero', { brlPerUsdE4: 0 }],
    ['câmbio digitado sem a escala', { brlPerUsdE4: 5 }],
    ['câmbio fracionário', { brlPerUsdE4: 5.4 }],
    ['câmbio absurdo', { brlPerUsdE4: 1_000_001 }],
    ['taxa negativa', { openrouterFeeBps: -1 }],
    ['taxa acima de 100%', { paymentFeeBps: 10_001 }],
    ['campo desconhecido', { outra: 1 }],
  ])('recusa %s', (_, change) => {
    expect(monthlyParametersSchema.safeParse({ ...FULL, ...change }).success).toBe(false);
  });
});

describe('monthlyReportSchema', () => {
  const total = {
    revenueBrlCents: 3_000,
    revenueNanoUsd: null,
    usageNanoUsd: 10,
    absorbedNanoUsd: 0,
    refundedNanoUsd: 0,
    classifierNanoUsd: null,
    freeImageNanoUsd: null,
    totalCostNanoUsd: null,
    totalCostBrlCents: null,
    paymentFeeBrlCents: null,
    taxBrlCents: null,
    marginBrlCents: null,
    marginBps: null,
    marginIncomplete: true,
  };
  const row = { bucket: 'plus', ...total };
  const report = {
    month: '2026-12',
    parameters: { brlPerUsdE4: null, openrouterFeeBps: null, paymentFeeBps: null, taxBps: null },
    recordingStartedAt: null,
    rows: [row],
    total,
    images: null,
    warnings: [
      { code: 'cost_not_recorded', count: null },
      { code: 'invalid_document', count: 2 },
    ],
  };

  it('representa "sem dado" com null', () => {
    expect(monthlyReportSchema.parse(report)).toEqual(report);
  });

  it.each(['revenueBrlCents', 'usageNanoUsd', 'refundedNanoUsd'])(
    '%s aceita "sem dado"',
    (field) => {
      const rows = [{ ...row, [field]: null }];
      expect(monthlyReportSchema.safeParse({ ...report, rows }).success).toBe(true);
    },
  );

  it('recusa valor fracionário', () => {
    const rows = [{ ...row, usageNanoUsd: 0.5 }];
    expect(monthlyReportSchema.safeParse({ ...report, rows }).success).toBe(false);
  });
});
