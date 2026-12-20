/**
 * Chave da cobrança (#10). Ausente ou com qualquer valor diferente de `true`,
 * fica desligada: esquecer a variável no deploy nunca liga a cobrança. Com
 * ela desligada, nenhuma assinatura, recarga ou evento da Stripe é processado.
 */
export function isBillingEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return env['BILLING_ENABLED'] === 'true';
}
