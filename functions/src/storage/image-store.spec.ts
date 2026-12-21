import { randomUUID } from 'node:crypto';
import { testImageStore } from '../testing/storage';
import { fakePng } from '../testing/generated-images';
import { conversationImagesPrefix, generatedImagePath, userImagesPrefix } from './image-store';

const store = testImageStore();

function ids() {
  return { uid: `test-${randomUUID()}`, conversationId: randomUUID(), attachmentId: randomUUID() };
}

describe('caminhos no Storage (#126)', () => {
  it('guarda a imagem sob o usuário e a conversa', () => {
    expect(generatedImagePath('u1', 'c1', 'a1')).toBe('users/u1/conversations/c1/images/a1');
    expect(conversationImagesPrefix('u1', 'c1')).toBe('users/u1/conversations/c1/');
    expect(userImagesPrefix('u1')).toBe('users/u1/');
  });

  it('recusa id vazio ou com barra (não escapa do prefixo)', () => {
    expect(() => generatedImagePath('u1', 'c/1', 'a1')).toThrow();
    expect(() => generatedImagePath('', 'c1', 'a1')).toThrow();
    expect(() => conversationImagesPrefix('u1', '..')).toThrow();
  });
});

describe('ImageStore no emulador do Storage (#126)', () => {
  it('grava e lê os bytes, o formato e a data de criação', async () => {
    const { uid, conversationId, attachmentId } = ids();
    const path = generatedImagePath(uid, conversationId, attachmentId);
    const bytes = fakePng();

    await store.save(path, bytes, 'image/png');

    const read = await store.read(path);
    expect(read?.bytes.equals(bytes)).toBe(true);
    expect(read?.mimeType).toBe('image/png');
    expect(read?.createdAt).toBeInstanceOf(Date);
  });

  it('arquivo ausente: null', async () => {
    const { uid, conversationId, attachmentId } = ids();
    expect(await store.read(generatedImagePath(uid, conversationId, attachmentId))).toBeNull();
  });

  it('apaga tudo o que fica sob o prefixo, e só isso', async () => {
    const { uid, conversationId } = ids();
    const other = ids();
    const gone = generatedImagePath(uid, conversationId, 'a1');
    const kept = generatedImagePath(other.uid, other.conversationId, 'a1');
    await store.save(gone, fakePng(), 'image/png');
    await store.save(kept, fakePng(), 'image/png');

    await store.deletePrefix(userImagesPrefix(uid));

    expect(await store.read(gone)).toBeNull();
    expect(await store.read(kept)).not.toBeNull();
    // Repetir sobre prefixo vazio não falha.
    await store.deletePrefix(userImagesPrefix(uid));
  });
});
