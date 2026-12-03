import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { testDb, testUid } from '../testing/firestore';
import { isBrowserUserAgent, recordAbuseSignal } from './abuse-signals';

const db = testDb();
const NOW = new Date('2026-12-03T15:00:00Z');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isBrowserUserAgent', () => {
  it.each([
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
  ])('reconhece navegador: %s', (ua) => {
    expect(isBrowserUserAgent(ua)).toBe(true);
  });

  it.each([
    undefined,
    '',
    'curl/8.7.1',
    'python-requests/2.32',
    'node-fetch/1.0',
    'axios/1.7.0',
    'Go-http-client/2.0',
    'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/140.0 Safari/537.36',
    'PostmanRuntime/7.39',
  ])('não reconhece %s como navegador', (ua) => {
    expect(isBrowserUserAgent(ua)).toBe(false);
  });
});

describe('recordAbuseSignal', () => {
  it('conta o sinal no dia (America/Sao_Paulo) e loga sem dado pessoal', async () => {
    const uid = testUid();
    const info = vi.spyOn(logger, 'info');

    await recordAbuseSignal(db, uid, 'non_browser_user_agent', NOW);
    await recordAbuseSignal(db, uid, 'non_browser_user_agent', NOW);

    const doc = await db.doc(`abuseSignals/${uid}_2026-12-03`).get();
    expect(doc.get('uid')).toBe(uid);
    expect(doc.get('signals.non_browser_user_agent')).toBe(2);
    expect((doc.get('expiresAt') as Timestamp).toDate()).toEqual(new Date('2027-01-02T15:00:00Z'));
    expect(info).toHaveBeenLastCalledWith('abuse_signal', {
      uid,
      signal: 'non_browser_user_agent',
      count: 2,
    });
  });

  it('usa a data de São Paulo, não a UTC', async () => {
    const uid = testUid();

    await recordAbuseSignal(db, uid, 'rate_limited', new Date('2026-12-04T01:00:00Z'));

    expect((await db.doc(`abuseSignals/${uid}_2026-12-03`).get()).exists).toBe(true);
  });
});
