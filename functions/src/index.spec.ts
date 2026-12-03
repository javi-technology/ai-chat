import { chatApi, reconcileReservations } from './index';

describe('chatApi', () => {
  it('é uma função HTTPS publicada em southamerica-east1', () => {
    expect(chatApi.__endpoint.httpsTrigger).toBeDefined();
    expect(chatApi.__endpoint.region).toEqual(['southamerica-east1']);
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
