import { of, Subject } from 'rxjs';
import {
  ChatData,
  type ChatMessageView,
  type ConversationSummary,
  type NextExpiration,
} from '../app/core/chat/chat-data';
import { required } from './dom';

/** `ChatData` em memória: o teste emite conversas, mensagens e saldo. */
export class FakeChatData extends ChatData {
  readonly conversations$ = new Subject<ConversationSummary[]>();
  readonly messages$ = new Map<string, Subject<ChatMessageView[]>>();
  readonly balance$ = new Subject<number | null>();
  readonly paidBalance$ = new Subject<number | null>();

  conversations = vi.fn(() => this.conversations$.asObservable());
  messages = vi.fn((id: string) => {
    if (!this.messages$.has(id)) this.messages$.set(id, new Subject());
    return required(this.messages$.get(id)).asObservable();
  });
  balance = vi.fn(() => this.balance$.asObservable());
  paidBalance = vi.fn(() => this.paidBalance$.asObservable());
  readonly nextExpiration$ = new Subject<NextExpiration | null>();
  nextExpiration = vi.fn(() => this.nextExpiration$.asObservable());
  readonly freeQuotaDay$ = new Subject<string | null>();
  freeQuotaDay = vi.fn(() => this.freeQuotaDay$.asObservable());
  readonly attachments = new Map<string, string>();
  attachment = vi.fn((_conversationId: string, id: string) => of(this.attachments.get(id) ?? null));
}
