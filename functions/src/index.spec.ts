import { chatApi } from './index';

describe('chatApi', () => {
  it('é uma função HTTPS publicada em southamerica-east1', () => {
    expect(chatApi.__endpoint.httpsTrigger).toBeDefined();
    expect(chatApi.__endpoint.region).toEqual(['southamerica-east1']);
  });
});
