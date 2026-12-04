import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { testDb } from '../testing/firestore';
import { DATABASE_NAME } from './db';

interface FirebaseJson {
  firestore: { database: string }[];
}

describe('banco Firestore do ai-chat', () => {
  it('é o banco padrão do projeto', () => {
    expect(DATABASE_NAME).toBe('(default)');
  });

  it('é o mesmo declarado no firebase.json', () => {
    const config = JSON.parse(
      readFileSync(resolve(__dirname, '../../../firebase.json'), 'utf8'),
    ) as FirebaseJson;
    expect(config.firestore.map((f) => f.database)).toEqual([DATABASE_NAME]);
  });

  it('é o mesmo usado pelos testes', () => {
    expect(testDb().databaseId).toBe(DATABASE_NAME);
  });
});
