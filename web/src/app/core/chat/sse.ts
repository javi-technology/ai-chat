import { streamEventSchema, type StreamEvent } from '@ai-chat/shared';

/**
 * Decodifica o SSE da `chatApi` (`data: <json>` separados por linha em
 * branco). O texto chega em pedaços arbitrários: o resto incompleto fica
 * guardado até o próximo `push`.
 */
export class SseDecoder {
  private buffer = '';

  push(text: string): StreamEvent[] {
    this.buffer += text.replace(/\r\n/g, '\n');
    const blocks = this.buffer.split('\n\n');
    this.buffer = blocks.pop() ?? '';
    return blocks.flatMap((block) => {
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data === '') return [];
      try {
        const parsed = streamEventSchema.safeParse(JSON.parse(data));
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    });
  }
}
