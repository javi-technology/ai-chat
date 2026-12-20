export interface DeploymentSecrets {
  openrouterApiKey: string;
  safetyApiKey: string;
  ipHashSecret: string;
  /** Chave da Stripe (#10). */
  stripeSecretKey: string;
  projectId: string;
  hosts: readonly string[];
}

/**
 * Valores operacionais reais que o chat nunca reproduz nem confirma (#52):
 * chaves, segredo do HMAC, id do projeto e hosts do Hosting. Só o comparador
 * local os usa; não vão ao classificador nem ao gerador.
 */
export function deploymentProtectedValues(secrets: DeploymentSecrets): string[] {
  return [
    secrets.openrouterApiKey,
    secrets.safetyApiKey,
    secrets.ipHashSecret,
    secrets.stripeSecretKey,
    secrets.projectId,
    ...secrets.hosts,
  ].filter((value) => value !== '');
}
