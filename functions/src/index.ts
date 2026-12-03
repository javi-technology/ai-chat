import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { criarApp } from './app';

setGlobalOptions({ region: 'southamerica-east1' });

export const chatApi = onRequest(criarApp());
