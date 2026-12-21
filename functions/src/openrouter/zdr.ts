import { logger } from 'firebase-functions';
import { z } from 'zod';
import { getPublicJson } from './public-json';

const ZDR_URL = 'https://openrouter.ai/api/v1/endpoints/zdr';

/** Prazo da consulta (mil e poucos endpoints); estourado, a checagem de ZDR não vale. */
export const ZDR_TIMEOUT_MS = 30_000;

export type ZdrResult =
  /** Slugs (`model_id`) com ao menos um endpoint ZDR listado. */
  | { kind: 'ok'; modelIds: ReadonlySet<string> }
  | { kind: 'failed'; reason: 'network' | 'timeout' | 'invalid_payload' }
  | { kind: 'failed'; reason: 'http'; status: number };

export interface ZdrOptions {
  fetch?: typeof fetch;
}

const envelopeSchema = z.object({ data: z.array(z.unknown()) });
const itemSchema = z.object({ model_id: z.string().min(1) });

/**
 * Modelos com endpoint ZDR na OpenRouter (`GET /api/v1/endpoints/zdr`,
 * público, sem chave), o mesmo filtro do `provider.zdr: true` do envio (#125).
 *
 * Vale a presença na lista, não o `status` de saúde do endpoint: instabilidade
 * passageira não tira o modelo do catálogo (o envio já falha fechado se não
 * houver endpoint). Lista vazia ou sem nenhum item válido é tratada como
 * payload inválido, nunca como "nenhum modelo tem ZDR".
 */
export async function fetchZdrModelIds({
  fetch: fetchFn = fetch,
}: ZdrOptions = {}): Promise<ZdrResult> {
  const fetched = await getPublicJson(ZDR_URL, fetchFn, ZDR_TIMEOUT_MS);
  if (fetched.kind === 'failed') return fetched;
  const envelope = envelopeSchema.safeParse(fetched.body);
  if (!envelope.success) return { kind: 'failed', reason: 'invalid_payload' };
  const modelIds = new Set<string>();
  let invalid = 0;
  for (const raw of envelope.data.data) {
    const parsed = itemSchema.safeParse(raw);
    if (parsed.success) modelIds.add(parsed.data.model_id);
    else invalid++;
  }
  if (invalid > 0) logger.warn('openrouter.zdr_invalid_items', { count: invalid });
  if (modelIds.size === 0) return { kind: 'failed', reason: 'invalid_payload' };
  return { kind: 'ok', modelIds };
}
