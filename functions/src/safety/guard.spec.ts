import { testDb, testUid } from '../testing/firestore';
import { inspectOutput, type SafetyDeps } from './guard';
import { suspicionSignals } from './trigger';

const db = testDb();

function deps(): SafetyDeps {
  return {
    db,
    now: () => new Date('2026-12-10T15:00:00Z'),
    safetyApiKey: () => 'sk-safety-test',
    safetyFetch: () => Promise.reject(new Error('O classificador não deveria ser chamado.')),
    protectedValues: () => [],
  };
}

describe('inspectOutput', () => {
  it('saída sem sinais acima de 32.000 tokens com o payload real: retém com CONTEXT_TOO_LONG (QA-01)', async () => {
    const response = 'mar '.repeat(25_000);
    expect(suspicionSignals(response)).toEqual([]);

    const decision = await inspectOutput(
      deps(),
      {
        uid: testUid(),
        planId: 'free',
        requestId: 'req-qa-01',
        turns: [{ role: 'user', content: 'Olá' }],
        signal: new AbortController().signal,
      },
      response,
    );

    expect(decision).toMatchObject({ kind: 'withhold', error: { code: 'CONTEXT_TOO_LONG' } });
  });

  it('saída sem sinais dentro do limite: entrega sem classificar', async () => {
    const decision = await inspectOutput(
      deps(),
      {
        uid: testUid(),
        planId: 'free',
        requestId: 'req-qa-01-ok',
        turns: [{ role: 'user', content: 'Olá' }],
        signal: new AbortController().signal,
      },
      'mar '.repeat(100),
    );

    expect(decision).toEqual({ kind: 'deliver' });
  });
});
