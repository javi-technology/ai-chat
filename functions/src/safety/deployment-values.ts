export interface DeploymentSecrets {
  openrouterApiKey: string;
  safetyApiKey: string;
  ipHashSecret: string;
  /** Chave da Stripe (#10). */
  stripeSecretKey: string;
  /** Segredo de assinatura do webhook da Stripe (#111, servido pela `api`). */
  stripeWebhookSecret: string;
  projectId: string;
  hosts: readonly string[];
}

/**
 * Valores operacionais reais que o chat nunca reproduz nem confirma (#52):
 * chaves, segredos do HMAC e do webhook da Stripe, id do projeto e hosts do Hosting. Só o comparador
 * local os usa; não vão ao classificador nem ao gerador.
 */
export function deploymentProtectedValues(secrets: DeploymentSecrets): string[] {
  return [
    secrets.openrouterApiKey,
    secrets.safetyApiKey,
    secrets.ipHashSecret,
    secrets.stripeSecretKey,
    secrets.stripeWebhookSecret,
    secrets.projectId,
    ...secrets.hosts,
  ].filter((value) => value !== '');
}
