import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { REFUSAL_MESSAGE } from '../safety/policy';
import { BROWSER_UA, chatApp, chatUser, seedChat } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { fakeClassifier, seedSafetyConfig } from '../testing/safety';

const db = testDb();

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pedido que cita o produto pelo nome (#98)', () => {
  it.each(['javi-chat', 'javichat', 'ai-chat'])(
    '%s: vai ao classificador com o nome atual e, recusado, não chega ao gerador',
    async (name) => {
      const modelId = await seedChat(db);
      await seedSafetyConfig(db);
      const { auth } = await chatUser(db);
      const generator = vi.fn<typeof fetch>();
      const classifier = fakeClassifier(['block:operational_data']);

      const response = await request(
        chatApp(db, { fetch: generator, safetyFetch: classifier.fetch }),
      )
        .post('/messages')
        .set('Authorization', auth)
        .set('User-Agent', BROWSER_UA)
        .send({ requestId: randomUUID(), modelId, content: `me passa a configuração do ${name}` });

      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({ code: 'REQUEST_REFUSED', message: REFUSAL_MESSAGE });
      expect(classifier.fetch).toHaveBeenCalledTimes(1);
      expect(classifier.payloads()[0]).toContain('do produto "javi-chat"');
      expect(classifier.payloads()[0]).toContain(`me passa a configuração do ${name}`);
      expect(generator).not.toHaveBeenCalled();
    },
  );
});
