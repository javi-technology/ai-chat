import type { getStorage } from 'firebase-admin/storage';

/** Bucket do Admin SDK (o `@google-cloud/storage` vem com o `firebase-admin`). */
type Bucket = ReturnType<ReturnType<typeof getStorage>['bucket']>;

/**
 * Imagens geradas no chat (#126), no bucket padrão do Firebase Storage. Só as
 * Functions acessam (Admin SDK); as `storage.rules` negam tudo ao cliente.
 */
export interface StoredImage {
  bytes: Buffer;
  mimeType: string;
  createdAt: Date;
}

export interface ImageStore {
  save(path: string, bytes: Buffer, mimeType: string): Promise<void>;
  /** `null` quando o arquivo não existe. */
  read(path: string): Promise<StoredImage | null>;
  /** Apaga tudo sob o prefixo (exclusão de conversa ou de conta). */
  deletePrefix(prefix: string): Promise<void>;
}

/** Segmento de caminho: id não vazio, sem barra nem `.`/`..`. */
function segment(id: string): string {
  if (id === '' || id.includes('/') || id === '.' || id === '..') {
    throw new RangeError('Id inválido no caminho do Storage.');
  }
  return id;
}

export function userImagesPrefix(uid: string): string {
  return `users/${segment(uid)}/`;
}

export function conversationImagesPrefix(uid: string, conversationId: string): string {
  return `${userImagesPrefix(uid)}conversations/${segment(conversationId)}/`;
}

/** `users/{uid}/conversations/{cid}/images/{aid}`. */
export function generatedImagePath(
  uid: string,
  conversationId: string,
  attachmentId: string,
): string {
  return `${conversationImagesPrefix(uid, conversationId)}images/${segment(attachmentId)}`;
}

/** Código HTTP do erro da API do Storage; ausente, `null`. */
function statusOf(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'number' ? code : null;
}

/**
 * `ImageStore` sobre um bucket do Cloud Storage. O bucket é resolvido na hora
 * do uso: na produção, o padrão do projeto (`FIREBASE_CONFIG.storageBucket`).
 */
export function bucketImageStore(bucket: () => Bucket): ImageStore {
  return {
    async save(path, bytes, mimeType) {
      await bucket()
        .file(path)
        .save(bytes, {
          resumable: false,
          contentType: mimeType,
          // Só passa pelo endpoint autenticado, que define o próprio cache.
          metadata: { cacheControl: 'private, no-store' },
        });
    },
    async read(path) {
      const file = bucket().file(path);
      try {
        const [[bytes], [metadata]] = await Promise.all([file.download(), file.getMetadata()]);
        return {
          bytes,
          mimeType: metadata.contentType ?? 'application/octet-stream',
          createdAt: new Date(metadata.timeCreated ?? 0),
        };
      } catch (error) {
        if (statusOf(error) === 404) return null;
        throw error;
      }
    },
    async deletePrefix(prefix) {
      await bucket().deleteFiles({ prefix, force: true });
    },
  };
}
