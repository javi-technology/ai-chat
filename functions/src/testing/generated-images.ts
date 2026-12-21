/**
 * Imagens geradas falsas para os testes (#126): cabeçalho real de cada formato
 * (com as dimensões) e enchimento até o tamanho pedido. A API não decodifica
 * a imagem; só confere assinatura, dimensões e tamanho.
 */
export function fakePng(width = 1024, height = 1024, bytes = 64): Buffer {
  const buffer = Buffer.alloc(Math.max(bytes, 33), 0x41);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

export function fakeJpeg(width = 1024, height = 1024, bytes = 64): Buffer {
  // SOI, APP0 de 16 bytes, SOF0 com altura e largura.
  const header = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x00, 0x00, 0x00, 0x03,
  ]);
  header.writeUInt16BE(height, 25);
  header.writeUInt16BE(width, 27);
  const buffer = Buffer.alloc(Math.max(bytes, header.length), 0x41);
  header.copy(buffer, 0);
  return buffer;
}

export function fakeWebp(width = 1024, height = 1024, bytes = 64): Buffer {
  const buffer = Buffer.alloc(Math.max(bytes, 30), 0x00);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WEBPVP8X', 8, 'ascii');
  buffer.writeUInt32LE(10, 16);
  buffer.writeUIntLE(width - 1, 24, 3);
  buffer.writeUIntLE(height - 1, 27, 3);
  return buffer;
}
