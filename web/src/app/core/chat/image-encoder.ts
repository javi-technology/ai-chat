import { Injectable } from '@angular/core';

/** Formato de saída da recompressão (#83). */
export type EncodedMimeType = 'image/jpeg' | 'image/webp';

/** Limites da recompressão; os valores vêm de quem chama, não deste serviço. */
export interface EncodeOptions {
  /** Maior lado da imagem final, em pixels (nunca amplia). */
  maxDimension: number;
  /** Qualidade da recompressão, de 0 a 1. */
  quality: number;
  mimeType: EncodedMimeType;
}

export interface EncodedImage {
  /** `data:<mime>;base64,...`, pronto para o `image_url` da OpenRouter. */
  dataUrl: string;
  mimeType: EncodedMimeType;
  width: number;
  height: number;
  /** Tamanho da imagem recomprimida, em bytes (antes do base64). */
  bytes: number;
}

/** Imagem que não pôde ser lida ou recomprimida; a mensagem vai para a tela. */
export class ImageEncodeError extends Error {
  constructor() {
    super('Não foi possível ler a imagem. Tente outro arquivo.');
    this.name = 'ImageEncodeError';
  }
}

/** Medidas que cabem em `maxDimension` pelo lado maior, sem ampliar e sem zerar. */
export function fitWithin(
  width: number,
  height: number,
  maxDimension: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export interface DecodedImage {
  width: number;
  height: number;
  source: CanvasImageSource;
  /** Libera a memória da imagem decodificada. */
  close(): void;
}

export interface RenderOptions {
  width: number;
  height: number;
  quality: number;
  mimeType: EncodedMimeType;
}

/** O que o navegador faz com a imagem; separado para os testes (o jsdom não tem canvas). */
export interface CanvasPort {
  decode(blob: Blob): Promise<DecodedImage>;
  render(source: CanvasImageSource, options: RenderOptions): Promise<Blob>;
  toDataUrl(blob: Blob): Promise<string>;
}

/** Implementação com `createImageBitmap`, `<canvas>` e `FileReader`. */
export class BrowserCanvasPort implements CanvasPort {
  async decode(blob: Blob): Promise<DecodedImage> {
    const bitmap = await createImageBitmap(blob);
    return {
      width: bitmap.width,
      height: bitmap.height,
      source: bitmap,
      close: () => {
        bitmap.close();
      },
    };
  }

  render(source: CanvasImageSource, options: RenderOptions): Promise<Blob> {
    const { width, height, quality, mimeType } = options;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return Promise.reject(new Error('Canvas 2D indisponível.'));
    // JPEG não tem transparência: fundo branco em vez de preto.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(source, 0, 0, width, height);
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Recompressão sem resultado.'));
        },
        mimeType,
        quality,
      );
    });
  }

  toDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        resolve(reader.result as string);
      };
      reader.onerror = () => {
        reject(reader.error ?? new Error('Leitura falhou.'));
      };
      reader.readAsDataURL(blob);
    });
  }
}

/**
 * Prepara a imagem anexada para o envio (#83): decodifica, reduz para
 * `maxDimension` e recomprime no navegador. Injetável para os testes da tela
 * usarem um falso.
 */
@Injectable({ providedIn: 'root', useFactory: () => new CanvasImageEncoder() })
export abstract class ImageEncoder {
  abstract encode(file: Blob, options: EncodeOptions): Promise<EncodedImage>;
}

export class CanvasImageEncoder extends ImageEncoder {
  constructor(private readonly port: CanvasPort = new BrowserCanvasPort()) {
    super();
  }

  async encode(file: Blob, options: EncodeOptions): Promise<EncodedImage> {
    let decoded: DecodedImage;
    try {
      decoded = await this.port.decode(file);
    } catch {
      throw new ImageEncodeError();
    }
    try {
      const size = fitWithin(decoded.width, decoded.height, options.maxDimension);
      const blob = await this.port.render(decoded.source, {
        ...size,
        quality: options.quality,
        mimeType: options.mimeType,
      });
      const dataUrl = await this.port.toDataUrl(blob);
      return { dataUrl, mimeType: options.mimeType, ...size, bytes: blob.size };
    } catch {
      throw new ImageEncodeError();
    } finally {
      decoded.close();
    }
  }
}
