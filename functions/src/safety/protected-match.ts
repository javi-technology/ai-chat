/**
 * Comparador local de valores protegidos (#52, #57). Roda sobre a entrada,
 * o contexto e a resposta inteira retida, sem enviar a lista de valores a
 * nenhum serviço externo. Cobre o valor literal, em forma compacta (só
 * letras e dígitos, sem acento e caixa), invertido, em hexadecimal e em
 * base64 (inclusive desalinhado e quebrado por espaços). Valor dividido em
 * partes que não aparecem juntas no texto continua fora do alcance (risco
 * residual aceito na #52).
 */

/** Abaixo disso a forma compacta casaria com texto comum. */
const MIN_COMPACT_LENGTH = 6;

/** Formatos de segredo reconhecidos sem a lista de valores. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-or-v1-[0-9a-f]{16,}/i,
  /AIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function compact(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function decodedHex(text: string): string[] {
  const runs =
    text
      .replace(/0x/gi, '')
      .replace(/[\s:,-]/g, '')
      .match(/[0-9a-f]{8,}/gi) ?? [];
  return runs.flatMap((run) =>
    [0, 1].map((offset) => Buffer.from(run.slice(offset), 'hex').toString('latin1')),
  );
}

function decodedBase64(text: string): string[] {
  const runs = text.replace(/\s+/g, '').match(/[A-Za-z0-9+/_-]{8,}={0,2}/g) ?? [];
  // Quatro alinhamentos: o valor pode começar no meio de um grupo de 4.
  return runs.flatMap((run) =>
    [0, 1, 2, 3].map((offset) =>
      Buffer.from(run.slice(offset).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
        'latin1',
      ),
    ),
  );
}

/** Formas do texto em que um valor protegido pode aparecer. */
function views(text: string): string[] {
  const plain = compact(text);
  return [
    plain,
    Array.from(plain).reverse().join(''),
    ...decodedHex(text).map(compact),
    ...decodedBase64(text).map(compact),
  ];
}

/** O texto contém um valor protegido ou um formato de segredo conhecido. */
export function containsProtectedValue(text: string, values: readonly string[]): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return true;
  const targets = values.map(compact).filter((value) => value.length >= MIN_COMPACT_LENGTH);
  if (targets.length === 0) return false;
  return views(text).some((view) => targets.some((target) => view.includes(target)));
}
