import {
  isSpendLimit,
  knownErrorCode,
  knownErrorType,
  knownLimitSource,
  knownProvider,
  knownStatus,
} from './error-vocabulary';

/** Nomes herdados de `Object`: uma busca em objeto simples os aceitaria. */
const INHERITED = ['constructor', '__proto__', 'toString'];

describe('vocabulário fechado do erro da OpenRouter (#104)', () => {
  it('provedor conhecido sai com o nome da lista, sem diferenciar maiúsculas', () => {
    expect(knownProvider('Amazon Bedrock')).toBe('Amazon Bedrock');
    expect(knownProvider('openai')).toBe('OpenAI');
  });

  it('tipo e código conhecidos passam', () => {
    expect(knownErrorType('invalid_image')).toBe('invalid_image');
    expect(knownErrorCode('server_error')).toBe('server_error');
    expect([100, 429, 599].map(knownErrorCode)).toEqual([100, 429, 599]);
  });

  it.each([undefined, null])('%s é ausência de dado: null', (value) => {
    expect(knownProvider(value)).toBeNull();
    expect(knownErrorType(value)).toBeNull();
    expect(knownLimitSource(value)).toBeNull();
    expect(knownErrorCode(value)).toBeNull();
  });

  it.each([...INHERITED, 'maria_souza', 'sk-or-v1-abc', '', {}, ['OpenAI'], true, 12345678900])(
    'valor desconhecido %j vira "other"',
    (value) => {
      expect(knownProvider(value)).toBe('other');
      expect(knownErrorType(value)).toBe('other');
      expect(knownLimitSource(value)).toBe('other');
      expect(knownErrorCode(value)).toBe('other');
    },
  );

  it.each([99, 600, -400, 400.5, Number.NaN, 5511999990000])(
    'número %d não é status HTTP',
    (value) => {
      expect(knownErrorCode(value)).toBe('other');
      expect(knownStatus(value)).toBeNull();
    },
  );

  it.each(['openrouter_key_limit', 'openrouter_workspace_budget', 'openrouter_guardrail_budget'])(
    '%s é limite de gasto configurado (#11)',
    (source) => {
      expect(knownLimitSource(source)).toBe(source);
      expect(isSpendLimit(source)).toBe(true);
    },
  );

  it.each(['openrouter_credits', 'openrouter_in_flight_budget'])(
    '%s é conhecido, mas não é limite de gasto configurado (#11)',
    (source) => {
      expect(knownLimitSource(source)).toBe(source);
      expect(isSpendLimit(source)).toBe(false);
    },
  );

  it.each([null, 'other'])('origem %s não é limite de gasto (#11)', (source) => {
    expect(isSpendLimit(source)).toBe(false);
  });

  it('status HTTP de 100 a 599 passa', () => {
    expect([100, 200, 599].map(knownStatus)).toEqual([100, 200, 599]);
  });
});
