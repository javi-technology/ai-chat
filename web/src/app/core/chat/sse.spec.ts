import { SseDecoder } from './sse';

describe('SseDecoder', () => {
  it('devolve os eventos completos e guarda o pedaço incompleto para o próximo chunk', () => {
    const decoder = new SseDecoder();
    expect(decoder.push('data: {"type":"delta","text":"O"}\n\ndata: {"type":"del')).toEqual([
      { type: 'delta', text: 'O' },
    ]);
    expect(decoder.push('ta","text":"i"}\n\n')).toEqual([{ type: 'delta', text: 'i' }]);
  });

  it('ignora comentários de keep-alive e eventos fora do contrato', () => {
    const decoder = new SseDecoder();
    expect(decoder.push(': keep-alive\n\ndata: {"type":"outro"}\n\ndata: nada\n\n')).toEqual([]);
  });

  it('aceita CRLF', () => {
    const decoder = new SseDecoder();
    expect(decoder.push('data: {"type":"done","emptyResponse":false}\r\n\r\n')).toEqual([
      { type: 'done', emptyResponse: false },
    ]);
  });
});
