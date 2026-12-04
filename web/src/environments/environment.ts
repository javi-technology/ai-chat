import type { AppEnvironment } from '../app/core/environment';
import { productionFirebase } from './firebase.production';

/** Produção: app web registrado no projeto `aichat-a7bbe`. */
export const environment: AppEnvironment = {
  apiBaseUrl: 'https://southamerica-east1-aichat-a7bbe.cloudfunctions.net/chatApi',
  firebase: productionFirebase,
  useEmulators: false,
};
