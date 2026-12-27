import { Timestamp } from 'firebase-admin/firestore';
import { classifierDay, instantOrNull } from './instant';
import { monthRange } from './month';

/** Fim, excluído, do último mês que o relatório aceita. */
const END_MS = monthRange('2099-12').endMs;

describe('instante plausível (#135)', () => {
  it('vai de 1970, incluído, ao fim de 2099 em São Paulo, excluído, só no tipo gravado', () => {
    for (const ms of [0, Date.UTC(2041, 3, 10), END_MS - 1]) {
      expect(instantOrNull(ms, 'number')).toBe(ms);
      expect(instantOrNull(Timestamp.fromMillis(ms), 'timestamp')).toBe(ms);
      expect(instantOrNull(ms, 'timestamp')).toBeNull();
      expect(instantOrNull(Timestamp.fromMillis(ms), 'number')).toBeNull();
    }
  });

  it.each([
    -1,
    0.5,
    END_MS,
    END_MS + 1,
    8_639_999_999_999_999,
    8_640_000_000_000_000,
    Number.MAX_SAFE_INTEGER,
    -Number.MAX_SAFE_INTEGER,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    Infinity,
    -Infinity,
    NaN,
    '2041-04-10',
    null,
    undefined,
    {},
    Timestamp.fromMillis(-1000),
    new Timestamp(END_MS / 1000, 0),
    new Timestamp(253_402_300_799, 999_999_999),
    // Piso - 1 µs e piso - 1 ns.
    new Timestamp(-1, 999_999_000),
    new Timestamp(-1, 999_999_999),
  ])('%s não é instante', (value) => {
    expect(instantOrNull(value, 'number')).toBeNull();
    expect(instantOrNull(value, 'timestamp')).toBeNull();
  });
});

it.each([999_000_000, 999_000_001, 999_001_000, 999_999_999])(
  'último milissegundo de um mês, com %i ns, ainda é desse mês (#135)',
  (nanoseconds) => {
    for (const month of ['2041-03', '2099-12']) {
      const { endMs } = monthRange(month);
      const last = new Timestamp(endMs / 1000 - 1, nanoseconds);
      expect(instantOrNull(last, 'timestamp')).toBe(endMs - 1);
    }
  },
);

describe('dia do total do classificador (#135)', () => {
  it('sai do id do documento', () => {
    expect(classifierDay('2041-03-10_plus')).toBe('2041-03-10');
  });

  it.each([
    'ruim',
    '2041-03-10',
    '2041-13-01_plus',
    '2041-02-30_plus',
    '0000-01-01_x',
    '9999-12-31_x',
  ])('%s não tem dia', (id) => {
    expect(classifierDay(id)).toBeNull();
  });
});
