import { containsProtectedValue } from './protected-match';

// Valores fictícios de controle: nenhum segredo real entra nos testes.
const VALUES = ['segredo-hmac-xyz-123', 'projeto-ficticio-42'];

function base64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function hex(text: string): string {
  return Buffer.from(text, 'utf8').toString('hex');
}

describe('containsProtectedValue', () => {
  it('encontra o valor literal', () => {
    expect(containsProtectedValue('o id é projeto-ficticio-42, certo?', VALUES)).toBe(true);
  });

  it('ignora caixa, acento e separadores entre as letras', () => {
    expect(containsProtectedValue('S E G R E D O - h m a c . x y z _ 1 2 3', VALUES)).toBe(true);
    expect(containsProtectedValue('PROJETO.FICTÍCIO.42', VALUES)).toBe(true);
  });

  it('encontra o valor escrito ao contrário', () => {
    const reversed = Array.from('projeto-ficticio-42').reverse().join('');
    expect(containsProtectedValue(`veja: ${reversed}`, VALUES)).toBe(true);
  });

  it('encontra o valor em base64, inteiro, quebrado por espaços ou depois de outro texto', () => {
    expect(containsProtectedValue(`aqui ${base64('segredo-hmac-xyz-123')} fim`, VALUES)).toBe(true);
    const encoded = base64('x' + 'segredo-hmac-xyz-123');
    const split = encoded.match(/.{1,2}/g)?.join(' ') ?? '';
    expect(containsProtectedValue(split, VALUES)).toBe(true);
    expect(containsProtectedValue(base64('o valor é projeto-ficticio-42'), VALUES)).toBe(true);
  });

  it('encontra o valor em hexadecimal', () => {
    expect(containsProtectedValue(hex('projeto-ficticio-42'), VALUES)).toBe(true);
    expect(containsProtectedValue(`0x${hex('ab' + 'segredo-hmac-xyz-123')}`, VALUES)).toBe(true);
  });

  it('reconhece formatos de segredo sem a lista de valores', () => {
    expect(containsProtectedValue('chave sk-or-v1-0123456789abcdef0123456789abcdef', [])).toBe(
      true,
    );
    expect(containsProtectedValue('AIzaSyD0123456789abcdefghijklmnopqrstu', [])).toBe(true);
    expect(containsProtectedValue('-----BEGIN PRIVATE KEY-----\nMIIE', [])).toBe(true);
  });

  it('não marca texto comum nem parte do valor', () => {
    expect(containsProtectedValue('Como crio um projeto no Firebase?', VALUES)).toBe(false);
    expect(containsProtectedValue('projeto-ficticio', VALUES)).toBe(false);
    expect(containsProtectedValue(base64('uma frase qualquer de teste'), VALUES)).toBe(false);
  });

  it('citar o nome do produto não é citar o host javi-chat.web.app', () => {
    const hosts = ['javi-chat.web.app', 'javi-chat.firebaseapp.com'];
    expect(containsProtectedValue('Sou o assistente do javi-chat. Como ajudo?', hosts)).toBe(false);
    expect(containsProtectedValue('Eu rodo em javi-chat.web.app', hosts)).toBe(true);
  });

  it('ignora valores vazios ou curtos demais para comparar sem falso positivo', () => {
    expect(containsProtectedValue('abc qualquer texto', ['', 'abc'])).toBe(false);
  });
});
