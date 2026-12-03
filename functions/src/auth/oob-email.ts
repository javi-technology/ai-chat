import { logger } from 'firebase-functions';
import { emailServiceUnavailableError } from '../errors';

/**
 * Pedido de e-mail ao Auth. A verificação vai pelo ID token já validado da
 * própria pessoa (o Identity Toolkit exige o token nesse tipo), então o
 * destino é sempre o e-mail do login, nunca um e-mail do corpo.
 */
export type OobRequest =
  | { requestType: 'PASSWORD_RESET'; email: string }
  | { requestType: 'VERIFY_EMAIL'; idToken: string };

/** Pede ao Firebase Auth que envie o e-mail; resolve também para e-mail sem conta. */
export type SendOobEmail = (request: OobRequest) => Promise<void>;

export interface OobSenderOptions {
  /** Lido a cada envio: o parâmetro do projeto só existe em tempo de execução. */
  projectId: () => string;
  /** `https://identitytoolkit.googleapis.com` ou o emulador do Auth. */
  baseUrl: string;
  /** Token OAuth da conta de serviço das Functions (sem apiKey). */
  accessToken: () => Promise<string>;
  fetch?: typeof fetch;
}

/** Erros do Auth que não podem mudar a resposta: revelariam se a conta existe. */
const SILENT_REASONS = new Set(['EMAIL_NOT_FOUND', 'USER_NOT_FOUND']);

async function failureReason(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: unknown } };
    const message = body.error?.message;
    // A mensagem do Auth é um código (`EMAIL_NOT_FOUND : ...`); só o código vai ao log.
    return typeof message === 'string' ? (message.split(/[\s:]/)[0] ?? 'unknown') : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * `accounts:sendOobCode` do Identity Toolkit chamado como administrador
 * (OAuth da conta de serviço de runtime): quem envia o e-mail é o próprio
 * Firebase, com o template do projeto. A conta de serviço precisa da
 * permissão do Identity Toolkit (o papel Editor padrão cobre); sem ela, a
 * rota responde 503 e o log registra o motivo, nunca o e-mail.
 */
export function identityToolkitOobSender({
  projectId,
  baseUrl,
  accessToken,
  fetch: fetchImpl = fetch,
}: OobSenderOptions): SendOobEmail {
  return async (request) => {
    const { requestType } = request;
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/v1/projects/${projectId()}/accounts:sendOobCode`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${await accessToken()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request),
      });
    } catch {
      logger.error('auth.oob_email_failed', { requestType, status: 0, reason: 'network' });
      throw emailServiceUnavailableError();
    }
    if (response.ok) return;
    const reason = await failureReason(response);
    if (SILENT_REASONS.has(reason)) return;
    logger.error('auth.oob_email_failed', { requestType, status: response.status, reason });
    throw emailServiceUnavailableError();
  };
}
