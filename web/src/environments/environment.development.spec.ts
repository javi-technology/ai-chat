import { environment } from './environment.development';

describe('environment de desenvolvimento', () => {
  it('chama a chatApi do emulador em us-central1', () => {
    expect(environment.apiBaseUrl).toBe('http://127.0.0.1:5001/aichat-a7bbe/us-central1/chatApi');
    expect(environment.useEmulators).toBe(true);
  });
});
