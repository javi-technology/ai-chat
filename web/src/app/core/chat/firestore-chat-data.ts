import { Observable } from 'rxjs';
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  where,
  type Firestore,
  type QueryConstraint,
} from 'firebase/firestore';
import {
  attachmentDataUrlOf,
  availableMicropoints,
  ChatData,
  toConversation,
  toMessage,
  type ChatMessageView,
  type ConversationSummary,
  freeQuotaDayOf,
  nextExpirationOf,
  type NextExpiration,
} from './chat-data';

type Data = Record<string, unknown>;

export interface WatchedQuery {
  path: string;
  /** Filtro `uid ==` exigido pelas rules na listagem das conversas. */
  whereUid?: string;
  orderBy: string;
  direction: 'asc' | 'desc';
}

/** O pedaço do SDK do Firestore que o chat usa (substituído nos testes). */
export interface FirestoreReads {
  watchQuery(
    watched: WatchedQuery,
    next: (docs: { id: string; data: Data }[]) => void,
    error: (error: Error) => void,
  ): () => void;
  watchDoc(
    path: string,
    next: (data: Data | undefined) => void,
    error: (error: Error) => void,
  ): () => void;
}

/** Leituras em tempo real pelo SDK web do Firestore. */
export function firestoreReads(db: Firestore): FirestoreReads {
  return {
    watchQuery(watched, next, error) {
      const constraints: QueryConstraint[] = [];
      if (watched.whereUid !== undefined) constraints.push(where('uid', '==', watched.whereUid));
      constraints.push(orderBy(watched.orderBy, watched.direction));
      return onSnapshot(
        query(collection(db, watched.path), ...constraints),
        (snapshot) => {
          next(snapshot.docs.map((d) => ({ id: d.id, data: d.data() })));
        },
        error,
      );
    },
    watchDoc(path, next, error) {
      return onSnapshot(
        doc(db, path),
        (snapshot) => {
          next(snapshot.data());
        },
        error,
      );
    },
  };
}

export class FirestoreChatData extends ChatData {
  constructor(private readonly reads: FirestoreReads) {
    super();
  }

  conversations(uid: string): Observable<ConversationSummary[]> {
    return this.watch(
      { path: 'conversations', whereUid: uid, orderBy: 'updatedAt', direction: 'desc' },
      (docs) => docs.map(({ id, data }) => toConversation(id, data)),
    );
  }

  messages(conversationId: string): Observable<ChatMessageView[]> {
    return this.watch(
      { path: `conversations/${conversationId}/messages`, orderBy: 'position', direction: 'asc' },
      (docs) =>
        docs.map(({ id, data }) => toMessage(id, data)).filter((message) => message !== null),
    );
  }

  balance(uid: string): Observable<number | null> {
    return new Observable((subscriber) =>
      this.reads.watchDoc(
        `wallets/${uid}`,
        (data) => {
          subscriber.next(availableMicropoints(data));
        },
        (error) => {
          subscriber.error(error);
        },
      ),
    );
  }

  nextExpiration(uid: string): Observable<NextExpiration | null> {
    return new Observable((subscriber) =>
      this.reads.watchDoc(
        `wallets/${uid}`,
        (data) => {
          subscriber.next(nextExpirationOf(data, Date.now()));
        },
        (error) => {
          subscriber.error(error);
        },
      ),
    );
  }

  freeQuotaDay(uid: string): Observable<string | null> {
    return new Observable((subscriber) =>
      this.reads.watchDoc(
        `wallets/${uid}`,
        (data) => {
          subscriber.next(freeQuotaDayOf(data));
        },
        (error) => {
          subscriber.error(error);
        },
      ),
    );
  }

  attachment(conversationId: string, attachmentId: string): Observable<string | null> {
    return new Observable((subscriber) =>
      this.reads.watchDoc(
        `conversations/${conversationId}/attachments/${attachmentId}`,
        (data) => {
          subscriber.next(attachmentDataUrlOf(data));
        },
        (error) => {
          subscriber.error(error);
        },
      ),
    );
  }

  private watch<T>(
    watched: WatchedQuery,
    map: (docs: { id: string; data: Data }[]) => T,
  ): Observable<T> {
    return new Observable((subscriber) =>
      this.reads.watchQuery(
        watched,
        (docs) => {
          subscriber.next(map(docs));
        },
        (error) => {
          subscriber.error(error);
        },
      ),
    );
  }
}
