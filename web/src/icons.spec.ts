/// <reference types="node" />
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

// Confere a identidade visual servida pelo build: o `index.html` aponta para
// os ícones do ai-chat e cada caminho existe em `public/`, copiado para a raiz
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

function icoSizes(file: Buffer): number[] {
  expect(file.readUInt16LE(0)).toBe(0);
  expect(file.readUInt16LE(2)).toBe(1);
  const count = file.readUInt16LE(4);
  return Array.from({ length: count }, (_, i) => file[6 + i * 16] || 256);
}

describe('ícones do ai-chat no index.html', () => {
  it('mantém o nome do app na aba', () => {
    expect(doc.title).toBe('ai-chat');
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

  it('não aponta para nenhum caminho que falte em public/', () => {
    const hrefs = [...doc.querySelectorAll('link[href]')].map(
      (link) => link.getAttribute('href') ?? '',
    );

    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(existsSync(`public/${href}`), href).toBe(true);
    }
  });
});
