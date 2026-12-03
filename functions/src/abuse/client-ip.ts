import { createHmac } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

function expandIpv6(ip: string): string[] | null {
  const [head = '', tail, ...rest] = ip.split('::');
  if (rest.length > 0) return null;
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return null;
  return [...left, ...Array<string>(missing).fill('0'), ...right];
}

/**
 * IPv4 como está; IPv6 agregado pelo bloco `/64`, porque cada cliente
 * costuma receber um `/64` inteiro e trocar de endereço dentro dele furaria
 * o limite. `null` quando não é IP.
 */
export function normalizeIp(raw: string): string | null {
  const ip = raw.trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped?.[1] && isIPv4(mapped[1])) return mapped[1];
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return null;
  const groups = expandIpv6(ip.toLowerCase());
  if (!groups) return null;
  const prefix = groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16));
  return `${prefix.join(':')}::/64`;
}

export interface ClientAddress {
  /** Cabeçalho `X-Forwarded-For` da requisição. */
  forwardedFor?: string | undefined;
  /** Endereço do socket (`req.socket.remoteAddress`). */
  remoteAddress?: string | undefined;
}

/**
 * Chave do IP do cliente para contadores: HMAC-SHA256 com segredo, para o IP
 * nunca ser gravado nem logado em claro. No Cloud Run, o balanceador do
 * Google acrescenta o IP real no **fim** do `X-Forwarded-For`; o que vem antes
 * pode ter sido forjado pelo cliente.
 */
export function clientIpKey(address: ClientAddress, secret: string): string {
  const forwarded = address.forwardedFor
    ?.split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
  const ip = normalizeIp(forwarded ?? address.remoteAddress ?? '') ?? 'unknown';
  return createHmac('sha256', secret).update(ip).digest('base64url').slice(0, 32);
}
