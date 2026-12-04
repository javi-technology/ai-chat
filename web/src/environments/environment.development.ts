import type { AppEnvironment } from '../app/core/environment';

/** Desenvolvimento local com o Firebase Emulator Suite (`npm run emulators`). */
export const environment: AppEnvironment = {
  apiBaseUrl: 'http://127.0.0.1:5001/aichat-a7bbe/southamerica-east1/chatApi',
  firebase: {
    apiKey: 'emulator-api-key',
    authDomain: 'localhost',
    projectId: 'aichat-a7bbe',
  },
  useEmulators: true,
};
