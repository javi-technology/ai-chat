import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { of, startWith, switchMap } from 'rxjs';
import { ChatData } from '../../../core/chat/chat-data';

/**
 * Imagem de uma mensagem (#83): miniatura que abre a imagem em tamanho real
 * num diálogo. Lê o anexo do Firestore pela conversa ou usa `src` direto
 * (prévia do envio em andamento).
 */
@Component({
  selector: 'app-chat-image',
  templateUrl: './chat-image.html',
  host: { '(document:keydown.escape)': 'close()' },
})
export class ChatImage {
  readonly src = input<string | null>(null);
  readonly conversationId = input<string | null>(null);
  readonly attachmentId = input<string | null>(null);
  readonly width = input.required<number>();
  readonly height = input.required<number>();

  private readonly data = inject(ChatData);
  private readonly injector = inject(Injector);
  private readonly thumbnail = viewChild<ElementRef<HTMLButtonElement>>('thumbnail');
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>('closeButton');

  private readonly target = computed(() => {
    const conversationId = this.conversationId();
    const attachmentId = this.attachmentId();
    if (this.src() !== null || conversationId === null || attachmentId === null) return null;
    return { conversationId, attachmentId };
  });

  /** `undefined` enquanto carrega; `null` sem dado. */
  private readonly loaded = toSignal(
    toObservable(this.target).pipe(
      switchMap((target) =>
        target === null
          ? of(undefined)
          : this.data
              .attachment(target.conversationId, target.attachmentId)
              .pipe(startWith(undefined)),
      ),
    ),
    { initialValue: undefined },
  );

  protected readonly url = computed(() => this.src() ?? this.loaded());
  protected readonly open = signal(false);

  protected show(): void {
    this.open.set(true);
    this.focusAfterRender(() => this.closeButton());
  }

  protected close(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.focusAfterRender(() => this.thumbnail());
  }

  private focusAfterRender(target: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(
      () => {
        target()?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }
}
