import { Timestamp } from 'firebase-admin/firestore';
import { classifierDay, instantOrNull } from './instant';

const LATEST = Date.UTC(2100, 0, 1);

describe('instante plausível (#135)', () => {
  it('vai de 1970 ao início de 2100, com as pontas, em número ou Timestamp', () => {
    for (const ms of [0, Date.UTC(2041, 3, 10), LATEST]) {
      expect(instantOrNull(ms)).toBe(ms);
      expect(instantOrNull(Timestamp.fromMillis(ms))).toBe(ms);
    }
  });

  it.each([
    -1,
    0.5,
    LATEST + 1,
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
    Timestamp.fromMillis(LATEST + 1),
    new Timestamp(253_402_300_799, 999_999_999),
  ])('%s não é instante', (value) => {
    expect(instantOrNull(value)).toBeNull();
  });
});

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
