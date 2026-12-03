import { chatApi, completeAccountDeletions, reconcileReservations } from './index';

describe('chatApi', () => {
  it('é uma função HTTPS publicada em southamerica-east1', () => {
    expect(chatApi.__endpoint.httpsTrigger).toBeDefined();
    expect(chatApi.__endpoint.region).toEqual(['southamerica-east1']);
  });

  it('recebe o segredo do HMAC do IP para o rate limit', () => {
    expect(chatApi.__endpoint.secretEnvironmentVariables).toEqual([
      expect.objectContaining({ key: 'IP_HASH_SECRET' }),
    ]);
  });
});

describe('reconcileReservations', () => {
  it('roda a cada minuto em southamerica-east1 com a chave da OpenRouter', () => {
    expect(reconcileReservations.__endpoint.scheduleTrigger?.schedule).toBe('every 1 minutes');
    expect(reconcileReservations.__endpoint.region).toEqual(['southamerica-east1']);
    expect(reconcileReservations.__endpoint.secretEnvironmentVariables).toEqual([
      expect.objectContaining({ key: 'OPENROUTER_API_KEY' }),
    ]);
  });
});

describe('completeAccountDeletions', () => {
  it('conclui as exclusões pendentes a cada 10 minutos em southamerica-east1', () => {
    expect(completeAccountDeletions.__endpoint.scheduleTrigger?.schedule).toBe('every 10 minutes');
    expect(completeAccountDeletions.__endpoint.region).toEqual(['southamerica-east1']);
  });
});
