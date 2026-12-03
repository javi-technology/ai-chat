import { normalizeBrazilianPhone } from './phone';

describe('normalizeBrazilianPhone', () => {
  it.each([
    ['(11) 99999-0000', '+5511999990000'],
    ['11 99999 0000', '+5511999990000'],
    ['+55 11 99999-0000', '+5511999990000'],
    ['5511999990000', '+5511999990000'],
    ['(61) 3333-4444', '+556133334444'],
  ])('converte %s para %s', (input, expected) => {
    expect(normalizeBrazilianPhone(input)).toBe(expected);
  });

  it.each(['', '99999-0000', '+1 415 555 0100', 'abc'])('rejeita %s', (input) => {
    expect(normalizeBrazilianPhone(input)).toBeNull();
  });
});
