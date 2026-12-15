/// <reference types="node" />
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

// Confere a identidade visual servida pelo build: o `index.html` aponta para
// os ícones do javi-chat e cada caminho existe em `public/`, copiado para a raiz
// do build pelo `assets` do angular.json (caminho ausente seria 404 em produção).
const html = readFileSync('src/index.html', 'utf8');
const doc = new DOMParser().parseFromString(html, 'text/html');

// Hash do favicon.ico padrão gerado pelo Angular CLI.
const ANGULAR_FAVICON_SHA256 = 'f9102be80297c0529207607be5277b4f90bca89d65988fa1771b91c7894e815f';

function publicFile(href: string): Buffer {
  return readFileSync(`public/${href}`);
}

function linkHref(selector: string): string {
  const href = doc.querySelector(selector)?.getAttribute('href');
  expect(href, selector).toBeTruthy();
  return href as string;
}

function pngSize(file: Buffer): [number, number] {
  expect(file.subarray(1, 4).toString('ascii')).toBe('PNG');
  return [file.readUInt32BE(16), file.readUInt32BE(20)];
}

function iconHrefs(page: Document): string[] {
  return [...page.querySelectorAll('link[rel*="icon"][href]')].map(
    (link) => link.getAttribute('href') ?? '',
  );
}

function icoSizes(file: Buffer): number[] {
  expect(file.readUInt16LE(0)).toBe(0);
  expect(file.readUInt16LE(2)).toBe(1);
  const count = file.readUInt16LE(4);
  const headerEnd = 6 + count * 16;
  return Array.from({ length: count }, (_, i) => {
    const entry = 6 + i * 16;
    const width = file[entry] || 256;
    const size = file.readUInt32LE(entry + 8);
    const offset = file.readUInt32LE(entry + 12);

    expect(file[entry + 1] || 256, `altura da entrada ${String(i)}`).toBe(width);
    expect(offset, `offset da entrada ${String(i)}`).toBeGreaterThanOrEqual(headerEnd);
    expect(size, `tamanho da entrada ${String(i)}`).toBeGreaterThan(0);
    expect(offset + size, `fim da entrada ${String(i)}`).toBeLessThanOrEqual(file.length);
    return width;
  });
}

// ICO sintético: cada entrada é [largura, altura, tamanho do payload, offset].
function fakeIco(entries: [number, number, number, number][], totalLength: number): Buffer {
  const file = Buffer.alloc(totalLength);
  file.writeUInt16LE(1, 2);
  file.writeUInt16LE(entries.length, 4);
  entries.forEach(([width, height, size, offset], i) => {
    file[6 + i * 16] = width;
    file[7 + i * 16] = height;
    file.writeUInt32LE(size, 6 + i * 16 + 8);
    file.writeUInt32LE(offset, 6 + i * 16 + 12);
  });
  return file;
}

describe('leitura dos arquivos de ícone', () => {
  it('lê os tamanhos de um ICO bem formado', () => {
    expect(icoSizes(fakeIco([[16, 16, 10, 22]], 32))).toEqual([16]);
  });

  it('recusa ICO com altura diferente da largura', () => {
    expect(() => icoSizes(fakeIco([[16, 32, 10, 22]], 32))).toThrow();
  });

  it('recusa ICO cujo payload passa do fim do arquivo', () => {
    expect(() => icoSizes(fakeIco([[16, 16, 20, 22]], 32))).toThrow();
  });

  it('recusa ICO cujo payload começa dentro do cabeçalho', () => {
    expect(() => icoSizes(fakeIco([[16, 16, 10, 4]], 32))).toThrow();
  });

  it('confere só os links de ícone, não outros links do head', () => {
    const page = new DOMParser().parseFromString(
      '<link rel="preconnect" href="https://exemplo.invalid" />' +
        '<link rel="icon" href="favicon.svg" />' +
        '<link rel="apple-touch-icon" href="icons/apple-touch-icon.png" />',
      'text/html',
    );

    expect(iconHrefs(page)).toEqual(['favicon.svg', 'icons/apple-touch-icon.png']);
  });
});

describe('ícones do javi-chat no index.html', () => {
  it('mantém o nome do app na aba', () => {
    expect(doc.title).toBe('javi-chat');
  });

  it('referencia o símbolo em SVG, sem fonte remota nem asset externo', () => {
    const svg = publicFile(linkHref('link[rel="icon"][type="image/svg+xml"]')).toString('utf8');

    expect(svg).toContain('<svg');
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
    expect(svg).not.toMatch(/<image|<text|@import|@font-face|href=/);
  });

  it.each(['16', '32', '48', '192'])('referencia o PNG de %s px com o tamanho certo', (size) => {
    const href = linkHref(`link[rel="icon"][type="image/png"][sizes="${size}x${size}"]`);

    expect(pngSize(publicFile(href))).toEqual([Number(size), Number(size)]);
  });

  it('referencia o apple-touch-icon de 180 px', () => {
    const href = linkHref('link[rel="apple-touch-icon"][sizes="180x180"]');

    expect(pngSize(publicFile(href))).toEqual([180, 180]);
  });

  it('entrega o ícone de app de 512 px', () => {
    expect(pngSize(publicFile('icons/icon-512.png'))).toEqual([512, 512]);
  });

  it('troca o favicon.ico padrão do Angular por um com 16, 32 e 48 px', () => {
    const href = linkHref('link[rel="icon"][sizes="16x16 32x32 48x48"]');
    const ico = publicFile(href);

    expect(createHash('sha256').update(ico).digest('hex')).not.toBe(ANGULAR_FAVICON_SHA256);
    expect(icoSizes(ico).sort((a, b) => a - b)).toEqual([16, 32, 48]);
  });

  it('declara o SVG depois dos PNGs, para o vetor ser preferido em alta densidade', () => {
    const types = [...doc.querySelectorAll('link[rel="icon"]')].map((link) =>
      link.getAttribute('type'),
    );
    const svgIndex = types.indexOf('image/svg+xml');
    const lastPngIndex = types.lastIndexOf('image/png');

    expect(svgIndex).toBeGreaterThan(-1);
    expect(lastPngIndex).toBeGreaterThan(-1);
    expect(svgIndex).toBeGreaterThan(lastPngIndex);
  });

  it('não aponta para nenhum caminho que falte em public/', () => {
    const hrefs = iconHrefs(doc);

    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(existsSync(`public/${href}`), href).toBe(true);
    }
  });
});
