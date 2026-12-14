import {
  ACCEPTED_IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_FILE_BYTES,
  type ImageInput,
} from '@ai-chat/shared';
import { ImageEncodeError, type ImageEncoder } from '../../core/chat/image-encoder';

/** Imagem recusada antes do envio; a mensagem, em pt-BR, vai para a tela. */
export class AttachmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentError';
  }
}

/** Qualidades tentadas em ordem até a imagem caber em `MAX_IMAGE_BYTES`. */
const QUALITIES = [0.85, 0.7, 0.55] as const;

function isAccepted(type: string): boolean {
  return (ACCEPTED_IMAGE_TYPES as readonly string[]).includes(type);
}

/**
 * Prepara a imagem escolhida ou colada para o envio (#83): confere formato e
 * tamanho do arquivo, reduz para `MAX_IMAGE_DIMENSION` e recomprime em JPEG,
 * baixando a qualidade até caber em `MAX_IMAGE_BYTES` (a API confere de novo).
 */
export async function prepareImage(file: File, encoder: ImageEncoder): Promise<ImageInput> {
  if (!isAccepted(file.type)) {
    throw new AttachmentError('Formato não aceito. Use PNG, JPEG ou WebP.');
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    throw new AttachmentError('A imagem passa de 10 MB. Escolha uma imagem menor.');
  }
  for (const quality of QUALITIES) {
    let encoded;
    try {
      encoded = await encoder.encode(file, {
        maxDimension: MAX_IMAGE_DIMENSION,
        quality,
        mimeType: 'image/jpeg',
      });
    } catch (error) {
      if (error instanceof ImageEncodeError) throw new AttachmentError(error.message);
      throw error;
    }
    if (encoded.bytes <= MAX_IMAGE_BYTES) {
      return { dataUrl: encoded.dataUrl, width: encoded.width, height: encoded.height };
    }
  }
  throw new AttachmentError('A imagem passa de 700 KB mesmo reduzida. Use uma imagem menor.');
}

function isImage(type: string): boolean {
  return type.startsWith('image/');
}

/**
 * Primeira imagem de uma colagem (ou soltura). Sem imagem, `null`: o texto
 * colado segue o caminho normal do campo. Formato não aceito também volta,
 * para a tela explicar o motivo.
 */
export function imageFileFrom(transfer: DataTransfer | null): File | null {
  if (!transfer) return null;
  const fromFiles = Array.from(transfer.files).find((file) => isImage(file.type));
  if (fromFiles) return fromFiles;
  for (const item of Array.from(transfer.items)) {
    if (item.kind === 'file' && isImage(item.type)) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  return null;
}
