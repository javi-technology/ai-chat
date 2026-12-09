export interface DeploymentValues {
  /** Valores dos segredos da função (lidos na hora do envio). */
  secrets: readonly (string | undefined)[];
  /** Id do projeto Firebase/Google Cloud da implantação. */
  projectId: string | undefined;
  /** Origens do Hosting liberadas no CORS; entram só os hosts. */
  origins: readonly string[];
}

/**
 * Valores reais da implantação que o chat nunca reproduz nem confirma
 * (issue #52). Não são registrados em lugar nenhum: só alimentam a verificação.
 */
export function deploymentProtectedValues({
  secrets,
  projectId,
  origins,
}: DeploymentValues): string[] {
  const hosts = origins.map((origin) => origin.replace(/^[a-z]+:\/\//i, ''));
  const values = [...secrets, projectId, ...hosts]
    .map((value) => value?.trim() ?? '')
    .filter((value) => value !== '');
  return [...new Set(values)];
}
