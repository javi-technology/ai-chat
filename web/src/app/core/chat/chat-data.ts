import type { Observable } from 'rxjs';
import { summarizeBalance } from '@ai-chat/shared';

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: Date | null;
}

export type MessageStatus = 'complete' | 'interrupted' | 'error';

/** Imagem anexada à mensagem (#83); o dado vem à parte, por `ChatData.attachment`. */
export interface AttachmentView {
  id: string;
  width: number;
  height: number;
}

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  /** Só nas mensagens com imagem. */
  attachments?: AttachmentView[];
}

type Data = Readonly<Record<string, unknown>>;

function dateOf(value: unknown): Date | null {
  if (value && typeof value === 'object' && 'toDate' in value) {
    const toDate = value.toDate;
    if (typeof toDate === 'function') return (toDate as () => Date).call(value);
  }
  return null;
}

export function toConversation(id: string, data: Data): ConversationSummary {
  const title = data['title'];
  return {
    id,
    title: typeof title === 'string' && title !== '' ? title : 'Sem título',
    updatedAt: dateOf(data['updatedAt']),
  };
}

const STATUSES: readonly string[] = ['complete', 'interrupted', 'error'];

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function toAttachment(value: unknown): AttachmentView | null {
  if (!value || typeof value !== 'object') return null;
  const { id, width, height } = value as Data;
  if (typeof id !== 'string' || id === '' || !isPositiveInt(width) || !isPositiveInt(height)) {
    return null;
  }
  return { id, width, height };
}

/** Mensagem gravada pelas Functions; fora do formato, `null` (não aparece). */
export function toMessage(id: string, data: Data): ChatMessageView | null {
  const { role, content, status, attachments } = data;
  if (role !== 'user' && role !== 'assistant') return null;
  if (typeof content !== 'string') return null;
  const images = Array.isArray(attachments)
    ? attachments.map(toAttachment).filter((attachment) => attachment !== null)
    : [];
  return {
    id,
    role,
    content,
    status:
      typeof status === 'string' && STATUSES.includes(status)
        ? (status as MessageStatus)
        : 'complete',
    ...(images.length > 0 ? { attachments: images } : {}),
  };
}

/** Formatos aceitos no anexo, em base64; SVG e outros esquemas ficam de fora. */
const ATTACHMENT_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,/;

/** Data URL do anexo; só PNG, JPEG ou WebP em base64, nunca outro formato ou esquema. */
export function attachmentDataUrlOf(data: Data | undefined): string | null {
  const dataUrl = data?.['dataUrl'];
  return typeof dataUrl === 'string' && ATTACHMENT_DATA_URL.test(dataUrl) ? dataUrl : null;
}

/**
 * Saldo livre da carteira em micropontos, pela regra do `summarizeBalance`
 * (a mesma do `GET /catalog`, #91): franquia + recarga + cota do Free −
 * reservado − saldo de pacote vencido ainda sem baixa. Carteira ausente ou
 * fora do formato é "sem dado" (`null`): a tela mostra ausente, nunca zero.
 */
export function availableMicropoints(
  data: Data | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!data) return null;
  const { franchiseMicropoints, topupMicropoints, heldMicropoints } = data;
  if (
    typeof franchiseMicropoints !== 'number' ||
    typeof topupMicropoints !== 'number' ||
    typeof heldMicropoints !== 'number'
  ) {
    return null;
  }
  // Cota diária do Free (assinante que zerou): saldo à parte, só para o Free.
  const quota = data['freeQuotaMicropoints'];
  return summarizeBalance(
    {
      franchiseMicropoints,
      topupMicropoints,
      heldMicropoints,
      ...(typeof quota === 'number' ? { freeQuotaMicropoints: quota } : {}),
      franchiseLots: lotsOf(data),
    },
    nowMs,
  ).availableMicropoints;
}

/** Próxima expiração de pacote mensal (#91): pontos que vencem e quando. */
export interface NextExpiration {
  micropoints: number;
  expiresAt: Date;
}

/** Pacote da carteira no formato do resumo; fora do formato, descartado. */
function lotOf(value: unknown) {
  if (typeof value !== 'object' || value === null) return null;
  const { kind, micropoints, expiresAt } = value as Data;
  if (typeof kind !== 'string' || typeof micropoints !== 'number') return null;
  const date = dateOf(expiresAt);
  return { kind, micropoints, expiresAtMs: date ? date.getTime() : null };
}

/** Pacotes da carteira no formato do resumo (fora do formato, descartados). */
function lotsOf(data: Data) {
  const lots = data['franchiseLots'];
  return Array.isArray(lots) ? lots.map(lotOf).filter((lot) => lot !== null) : [];
}

/**
 * Próxima expiração dos pacotes mensais da carteira, pela regra do
 * `summarizeBalance` (a mesma do `GET /catalog`). `null` sem carteira ou sem
 * pacote mensal vigente com saldo.
 */
export function nextExpirationOf(data: Data | undefined, nowMs: number): NextExpiration | null {
  if (!data || !Array.isArray(data['franchiseLots'])) return null;
  const next = summarizeBalance(
    {
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      heldMicropoints: 0,
      franchiseLots: lotsOf(data),
    },
    nowMs,
  ).nextExpiration;
  return next ? { micropoints: next.micropoints, expiresAt: new Date(next.expiresAt) } : null;
}

/** Dia (`AAAA-MM-DD`) da cota do Free marcada na carteira; `null` sem marca. */
export function freeQuotaDayOf(data: Data | undefined): string | null {
  const day = data?.['freeQuotaPeriodId'];
  return typeof day === 'string' ? day : null;
}

/**
 * Leitura em tempo real do Firestore (ADR 0001: o cliente só lê). Falha de
 * leitura chega como erro do Observable, separada da lista vazia.
 */
export abstract class ChatData {
  abstract conversations(uid: string): Observable<ConversationSummary[]>;
  abstract messages(conversationId: string): Observable<ChatMessageView[]>;
  /** Saldo livre em micropontos; `null` sem dado. */
  abstract balance(uid: string): Observable<number | null>;
  /** Próxima expiração de pacote mensal (#91); `null` sem pacote mensal vigente. */
  abstract nextExpiration(uid: string): Observable<NextExpiration | null>;
  /** Dia da cota do Free do assinante que zerou (bloco 2); `null` sem cota. */
  abstract freeQuotaDay(uid: string): Observable<string | null>;
  /** Data URL da imagem anexada (#83); `null` sem dado. */
  abstract attachment(conversationId: string, attachmentId: string): Observable<string | null>;
}
