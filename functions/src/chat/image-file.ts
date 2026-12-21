import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  ACCEPTED_IMAGE_TYPES,
  generatedImageFileName,
  type AcceptedImageType,
} from '@ai-chat/shared';
import { currentUser } from '../auth/authenticate';
import { imageNotFoundError, invalidRequestError } from '../errors';
import { generatedImagePath, type ImageStore } from '../storage/image-store';
import { requireOwnConversation } from './conversations';

function idParam(id: unknown): string {
  if (typeof id !== 'string' || id === '' || id.includes('/') || id === '.' || id === '..') {
    throw invalidRequestError();
  }
  return id;
}

function isAccepted(type: string): type is AcceptedImageType {
  return (ACCEPTED_IMAGE_TYPES as readonly string[]).includes(type);
}

/**
 * `GET /conversations/:id/images/:aid` (#126): os bytes da imagem gerada, só
 * para o dono da conversa (o caminho no Storage leva o uid de quem pede). A
 * web busca com `fetch` autenticado e mostra ou baixa pelo blob; o nome do
 * download vem do `Content-Disposition`.
 */
export function readGeneratedImage({
  db,
  images,
}: {
  db: Firestore;
  images: ImageStore;
}): RequestHandler {
  return async (req, res) => {
    const { uid } = currentUser(res);
    const conversationId = idParam(req.params['id']);
    const attachmentId = idParam(req.params['aid']);
    await requireOwnConversation(db, uid, conversationId);
    const stored = await images.read(generatedImagePath(uid, conversationId, attachmentId));
    if (!stored || !isAccepted(stored.mimeType)) throw imageNotFoundError();
    res
      .status(200)
      .set({
        'Content-Type': stored.mimeType,
        'Content-Length': String(stored.bytes.length),
        'Content-Disposition': `attachment; filename="${generatedImageFileName(stored.createdAt, stored.mimeType)}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(stored.bytes);
  };
}
