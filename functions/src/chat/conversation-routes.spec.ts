import request from 'supertest';
import { logger } from 'firebase-functions';
import { catalogResponseSchema } from '@ai-chat/shared';
import { safetyContextTokens } from '../safety/context-limit';
import { BROWSER_UA, chatApp, chatUser, seedChat, TEST_PLAN, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';

const db = testDb();

function codeOf(response: request.Response): unknown {
  return (response.body as { code?: unknown }).code;
}
const NOW = new Date('2026-12-03T15:00:00Z');

describe('POST /conversations', () => {
  it('não existe: a conversa só nasce com a primeira mensagem aceita (POST /messages)', async () => {
    await seedChat(db);
    const { uid, auth } = await chatUser(db);

    const response = await request(chatApp(db, { now: () => NOW }))
      .post('/conversations')
      .set('Authorization', auth)
      .set('User-Agent', BROWSER_UA)
      .send({ title: 'Receitas' });

    expect(response.status).toBe(404);
    const left = await db.collection('conversations').where('uid', '==', uid).get();
    expect(left.empty).toBe(true);
  });
});

async function conversationOf(uid: string, title = 'Antiga'): Promise<string> {
  const ref = db.collection('conversations').doc();
  await ref.set({ uid, title, messageCount: 0, createdAt: NOW, updatedAt: NOW });
  return ref.id;
}

describe('PATCH /conversations/:id', () => {
  it('renomeia a conversa do dono', async () => {
    const { uid, auth } = await chatUser(db);
    const id = await conversationOf(uid);

    const response = await request(chatApp(db))
      .patch(`/conversations/${id}`)
      .set('Authorization', auth)
      .send({ title: 'Nova' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id, title: 'Nova' });
    expect((await db.doc(`conversations/${id}`).get()).get('title')).toBe('Nova');
  });

  it('responde 404 CONVERSATION_NOT_FOUND para conversa de outro usuário ou inexistente', async () => {
    const other = await chatUser(db);
    const id = await conversationOf(other.uid);
    const { auth } = await chatUser(db);

    for (const target of [id, 'nao-existe']) {
      const response = await request(chatApp(db))
        .patch(`/conversations/${target}`)
        .set('Authorization', auth)
        .send({ title: 'Nova' });
      expect(response.status).toBe(404);
      expect(codeOf(response)).toBe('CONVERSATION_NOT_FOUND');
    }
    expect((await db.doc(`conversations/${id}`).get()).get('title')).toBe('Antiga');
  });
});

describe('DELETE /conversations/:id', () => {
  it('apaga a conversa e as mensagens do dono', async () => {
    const { uid, auth } = await chatUser(db);
    const id = await conversationOf(uid);
    await db.doc(`conversations/${id}/messages/m1`).set({ role: 'user', content: 'oi' });

    const response = await request(chatApp(db))
      .delete(`/conversations/${id}`)
      .set('Authorization', auth);

    expect(response.status).toBe(204);
    expect((await db.doc(`conversations/${id}`).get()).exists).toBe(false);
    expect((await db.doc(`conversations/${id}/messages/m1`).get()).exists).toBe(false);
  });

  it('não apaga conversa de outro usuário', async () => {
    const other = await chatUser(db);
    const id = await conversationOf(other.uid);
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db))
      .delete(`/conversations/${id}`)
      .set('Authorization', auth);

    expect(response.status).toBe(404);
    expect((await db.doc(`conversations/${id}`).get()).exists).toBe(true);
  });
});

describe('GET /catalog', () => {
  // O passo "Validar a API publicada" do deploy (#48) depende desta resposta.
  it('sem token responde 401 UNAUTHENTICATED', async () => {
    const response = await request(chatApp(db)).get('/catalog');

    expect(response.status).toBe(401);
    expect(codeOf(response)).toBe('UNAUTHENTICATED');
  });

  it('lista só os modelos do plano, um por marca, na ordem Claude, GPT e Gemini (#92)', async () => {
    const gpt = await seedChat(db);
    const claude = `model-claude-${gpt}`;
    const gemini = `model-gemini-${gpt}`;
    const outside = `model-outside-${gpt}`;
    await db.doc(`models/${claude}`).set(testModel({ name: 'Claude Técnico' }));
    await db.doc(`models/${gemini}`).set(testModel({ name: 'Gemini Técnico' }));
    await db.doc(`models/${outside}`).set(testModel({ name: 'Fora do plano' }));
    await db.doc('plans/free').set({ ...TEST_PLAN, models: { gemini, gpt, claude } });
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db)).get('/catalog').set('Authorization', auth);

    expect(response.status).toBe(200);
    const catalog = catalogResponseSchema.parse(response.body);
    expect(catalog.planId).toBe('free');
    expect(catalog.models.map((m) => [m.brand, m.id])).toEqual([
      ['claude', claude],
      ['gpt', gpt],
      ['gemini', gemini],
    ]);
    // Mensagem típica: 1000 × 1 + 500 × 2 = 2.000 nUSD = 2.000 micropontos (fator 1000).
    // Contexto efetivo: o menor entre o do plano (1000) e o do modelo (128 mil).
    expect(catalog.models[1]).toEqual({
      id: gpt,
      brand: 'gpt',
      indicativeMicropoints: 2000,
      contextTokens: 1000,
      acceptsImages: false,
    });
    // O nome técnico do modelo não sai na resposta (#92).
    expect(JSON.stringify(response.body)).not.toMatch(/Técnico|Modelo Básico/);
  });

  it('omite a marca cujo modelo falta ou está oculto, com aviso no log (#92)', async () => {
    const gpt = await seedChat(db);
    const hidden = `model-hidden-${gpt}`;
    await db.doc(`models/${hidden}`).set(testModel({ hidden: true }));
    await db.doc('plans/free').set({
      ...TEST_PLAN,
      models: { claude: `model-missing-${gpt}`, gpt, gemini: hidden },
    });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db)).get('/catalog').set('Authorization', auth);

    const catalog = catalogResponseSchema.parse(response.body);
    expect(catalog.models.map((m) => m.brand)).toEqual(['gpt']);
    expect(warn).toHaveBeenCalledWith('catalog.plan_model_unavailable', {
      planId: 'free',
      brand: 'claude',
    });
    expect(warn).toHaveBeenCalledWith('catalog.plan_model_unavailable', {
      planId: 'free',
      brand: 'gemini',
    });
    warn.mockRestore();
  });

  it('marca acceptsImages só nos modelos com "image" em inputModalities (#83)', async () => {
    const basic = await seedChat(db);
    const vision = `model-vision-${basic}`;
    await db
      .doc(`models/${vision}`)
      .set(testModel({ name: 'Com visão', inputModalities: ['text', 'image'] }));
    await db.doc('plans/free').set({ ...TEST_PLAN, models: { gpt: basic, gemini: vision } });
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db)).get('/catalog').set('Authorization', auth);

    const catalog = catalogResponseSchema.parse(response.body);
    expect(catalog.models.find((m) => m.id === vision)?.acceptsImages).toBe(true);
    expect(catalog.models.find((m) => m.id === basic)?.acceptsImages).toBe(false);
  });

  it('contexto efetivo respeita o limite de 32 mil tokens da verificação (#57)', async () => {
    const modelId = await seedChat(db, {
      plan: { ...TEST_PLAN, contextTokens: 64_000, maxTokens: 8192 },
    });
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db)).get('/catalog').set('Authorization', auth);

    const catalog = catalogResponseSchema.parse(response.body);
    const model = catalog.models.find((m) => m.id === modelId);
    expect(model?.contextTokens).toBe(safetyContextTokens(8192));
  });

  it('credita a franquia do período antes de responder (saldo correto na tela)', async () => {
    await seedChat(db);
    const { uid, auth } = await chatUser(db);

    await request(chatApp(db, { now: () => NOW }))
      .get('/catalog')
      .set('Authorization', auth);

    const allowance = await db.doc(`users/${uid}/ledger/allowance-2026-12-03_allowance`).get();
    // Franquia de teste: 1.000.000 nUSD × 1000 / 1000 = 1.000.000 micropontos.
    expect(allowance.get('amountMicropoints')).toBe(1_000_000);
  });

  it('expõe o saldo total e a próxima expiração do pacote mensal (#91)', async () => {
    const modelId = await seedChat(db);
    await db.doc('plans/plus').set({ ...TEST_PLAN, models: { gpt: modelId } });
    const { auth } = await chatUser(db, 'plus');

    const response = await request(chatApp(db, { now: () => NOW }))
      .get('/catalog')
      .set('Authorization', auth);

    const catalog = catalogResponseSchema.parse(response.body);
    expect(catalog.balance).toEqual({
      availableMicropoints: 1_000_000,
      nextExpiration: { micropoints: 1_000_000, expiresAt: '2027-03-03T15:00:00.000Z' },
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['pacote mensal com expiresAt null (Lupa 1)', { expiresAt: null }],
    ['pacote com micropoints 1.5 (Lupa 2)', { micropoints: 1.5 }],
    ['pacote com writeOffs em texto (Lupa 3)', { writeOffs: 'texto' }],
  ])(
    'carteira com %s: falha fechado, sem saldo na resposta e sem gravar (#91)',
    async (_name, patch) => {
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const modelId = await seedChat(db);
      await db.doc('plans/plus').set({ ...TEST_PLAN, models: { gpt: modelId } });
      const { uid, auth } = await chatUser(db, 'plus');
      const app = chatApp(db, { now: () => NOW });
      await request(app).get('/catalog').set('Authorization', auth);
      const ref = db.doc(`wallets/${uid}`);
      const data = (await ref.get()).data() ?? {};
      const [lot] = data['franchiseLots'] as Record<string, unknown>[];
      await ref.set({ ...data, franchiseLots: [{ ...lot, ...patch }] });
      const before = await ref.get();

      const response = await request(app).get('/catalog').set('Authorization', auth);

      expect(response.status).toBe(500);
      expect(response.body).not.toHaveProperty('balance');
      const after = await ref.get();
      expect(after.data()).toEqual(before.data());
      expect(after.updateTime?.toMillis()).toBe(before.updateTime?.toMillis());
      expect(after.updateTime?.nanoseconds).toBe(before.updateTime?.nanoseconds);
      vi.restoreAllMocks();
    },
  );

  it('no Free, a franquia do dia não aparece como próxima expiração (#91)', async () => {
    await seedChat(db);
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db, { now: () => NOW }))
      .get('/catalog')
      .set('Authorization', auth);

    expect(catalogResponseSchema.parse(response.body).balance).toEqual({
      availableMicropoints: 1_000_000,
      nextExpiration: null,
    });
  });

  it('falha fechado com 503 PLAN_UNAVAILABLE sem plans/{planId}', async () => {
    await seedChat(db);
    await db.doc('plans/free').delete();
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db)).get('/catalog').set('Authorization', auth);

    expect(response.status).toBe(503);
    expect(codeOf(response)).toBe('PLAN_UNAVAILABLE');
  });
});
