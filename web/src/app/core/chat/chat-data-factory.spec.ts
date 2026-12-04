import { Injector, runInInjectionContext } from '@angular/core';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import { APP_ENVIRONMENT, type AppEnvironment } from '../environment';
import { FIREBASE_APP } from '../firebase-app';
import { createChatData } from './chat-data-factory';

const ENV: AppEnvironment = {
  apiBaseUrl: 'http://127.0.0.1:5001/demo-ai-chat/southamerica-east1/chatApi',
  firebase: { apiKey: 'test-api-key', projectId: 'demo-ai-chat' },
  useEmulators: true,
};

describe('createChatData', () => {
  let app: FirebaseApp;

  beforeEach(() => {
    app = initializeApp(ENV.firebase, `chat-data-factory-${crypto.randomUUID()}`);
  });

  afterEach(async () => {
    await deleteApp(app);
  });

  it('lê o banco padrão do projeto', () => {
    const injector = Injector.create({
      providers: [
        { provide: APP_ENVIRONMENT, useValue: ENV },
        { provide: FIREBASE_APP, useValue: app },
      ],
    });

    runInInjectionContext(injector, () => createChatData());

    // Só o banco que o factory usou foi ligado ao emulador.
    const settings = (getFirestore(app).toJSON() as { settings: { host: string } }).settings;
    expect(settings.host).toBe('127.0.0.1:8080');
  });
});
