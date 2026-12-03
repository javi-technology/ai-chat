import type { Observable } from 'rxjs';

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: Date | null;
}

export type MessageStatus = 'complete' | 'interrupted' | 'error';

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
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

/** Mensagem gravada pelas Functions; fora do formato, `null` (não aparece). */
export function toMessage(id: string, data: Data): ChatMessageView | null {
  const { role, content, status } = data;
  if (role !== 'user' && role !== 'assistant') return null;
  if (typeof content !== 'string') return null;
  return {
    id,
    role,
    content,
    status:
      typeof status === 'string' && STATUSES.includes(status)
        ? (status as MessageStatus)
        : 'complete',
  };
}

/**
 * Saldo livre da carteira em micropontos. Carteira ausente ou fora do
 * formato é "sem dado" (`null`): a tela mostra ausente, nunca zero.
 */
export function availableMicropoints(data: Data | undefined): number | null {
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
  return (
    franchiseMicropoints +
    topupMicropoints +
    (typeof quota === 'number' ? quota : 0) -
    heldMicropoints
  );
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
  /** Dia da cota do Free do assinante que zerou (bloco 2); `null` sem cota. */
  abstract freeQuotaDay(uid: string): Observable<string | null>;
}
