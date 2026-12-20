// Validação do título do PR (#117). O squash merge usa o título do PR como
// cabeçalho do commit na `main`, e o cálculo de versão (`next-version.ts`) lê
// esse cabeçalho; por isso o título segue o mesmo padrão dos commits:
// `tipo(#N): descrição`, com o número da issue no escopo e o `!` opcional de
// breaking change. Usado por functions/scripts/check-pr-title.ts.
import { BREAKING_MARK, COMMIT_TYPES } from './next-version.ts';

const PR_TITLE = new RegExp(
  `^(${COMMIT_TYPES.join('|')})\\(#[1-9]\\d*\\)(${BREAKING_MARK})?: \\S.*$`,
);

export interface PrTitleCheck {
  ok: boolean;
  message: string;
}

/** `true` quando o título está em `tipo(#N): descrição`, numa linha só. */
export function isValidPrTitle(title: string): boolean {
  // Sem a flag `m`, `$` só casa no fim e `.` não atravessa quebra de linha.
  return PR_TITLE.test(title);
}

/** Resultado da validação, com a mensagem mostrada no log do check. */
export function checkPrTitle(title: string | undefined): PrTitleCheck {
  const value = title ?? '';
  if (isValidPrTitle(value)) return { ok: true, message: `Título do PR no padrão: ${value}` };
  return {
    ok: false,
    message:
      `Título do PR fora do padrão: ${JSON.stringify(value)}. ` +
      `Use tipo(#N): descrição, com o número da issue no escopo e ${BREAKING_MARK} ` +
      `opcional antes dos dois-pontos para breaking change ` +
      `(ex.: feat(#12): adiciona saldo). Tipos: ${COMMIT_TYPES.join(', ')}.`,
  };
}
