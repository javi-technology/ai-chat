import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  InjectionToken,
  Injector,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, from, map, of, startWith, switchMap } from 'rxjs';
import { ChatApi, type GeneratedImageFile } from '../../../core/chat/chat-api';
import { ChatData } from '../../../core/chat/chat-data';

/** URLs de blob da imagem gerada (#126); trocadas nos testes, que não têm `createObjectURL`. */
export const OBJECT_URLS = new InjectionToken<{
  create(blob: Blob): string;
  revoke(url: string): void;
}>('OBJECT_URLS', {
  providedIn: 'root',
  factory: () => ({
    create: (blob) => URL.createObjectURL(blob),
    revoke: (url) => {
      URL.revokeObjectURL(url);
    },
  }),
});

/** Tamanho máximo da descrição no texto alternativo da imagem gerada. */
const ALT_PROMPT_CHARS = 120;

interface LoadedImage {
  url: string;
  /** Só na imagem gerada (#126). */
  file: GeneratedImageFile | null;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Imagem de uma mensagem (#83): miniatura que abre a imagem em tamanho real
 * num diálogo. Lê o anexo do Firestore pela conversa ou usa `src` direto
 * (prévia do envio em andamento). Imagem gerada (#126): baixa pela API
 * autenticada, com "Gerada por IA" e o botão "Baixar imagem".
 */
@Component({
  selector: 'app-chat-image',
  imports: [NgTemplateOutlet],
  templateUrl: './chat-image.html',
  host: { '(document:keydown)': 'onKeydown($event)' },
})
export class ChatImage {
  readonly src = input<string | null>(null);
  readonly conversationId = input<string | null>(null);
  readonly attachmentId = input<string | null>(null);
  readonly width = input.required<number>();
  readonly height = input.required<number>();
  /** Imagem gerada pelo modelo (#126), com a descrição que a pediu. */
  readonly generated = input(false);
  readonly prompt = input('');

  private readonly data = inject(ChatData);
  private readonly api = inject(ChatApi);
  private readonly objectUrls = inject(OBJECT_URLS);
  private readonly injector = inject(Injector);
  private readonly thumbnail = viewChild<ElementRef<HTMLButtonElement>>('thumbnail');
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>('closeButton');
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');

  /** "Tentar de novo" da imagem gerada indisponível: cada clique baixa outra vez. */
  private readonly attempt = signal(0);

  private readonly target = computed(() => {
    const attempt = this.attempt();
    const conversationId = this.conversationId();
    const attachmentId = this.attachmentId();
    if (this.src() !== null || conversationId === null || attachmentId === null) return null;
    return { conversationId, attachmentId, attempt };
  });

  /** `undefined` enquanto carrega; `null` sem dado. */
  private readonly loaded = toSignal(
    toObservable(this.target).pipe(
      switchMap((target) => {
        if (target === null) return of(undefined);
        if (this.generated()) {
          return from(this.api.generatedImage(target.conversationId, target.attachmentId)).pipe(
            map((file): LoadedImage => ({ url: this.objectUrls.create(file.blob), file })),
            catchError(() => of(null)),
            startWith(undefined),
          );
        }
        return this.data.attachment(target.conversationId, target.attachmentId).pipe(
          map((url): LoadedImage | null => (url === null ? null : { url, file: null })),
          startWith(undefined),
        );
      }),
    ),
    { initialValue: undefined },
  );

  protected readonly url = computed(() => {
    const loaded = this.loaded();
    return this.src() ?? (loaded === undefined ? undefined : (loaded?.url ?? null));
  });
  /** Arquivo da imagem gerada, para o "Baixar imagem". */
  protected readonly file = computed(() => this.loaded()?.file ?? null);
  protected readonly alt = computed(() => {
    if (!this.generated()) return 'Imagem anexada';
    const prompt = this.prompt().trim();
    if (prompt === '') return 'Imagem gerada';
    const short =
      prompt.length > ALT_PROMPT_CHARS ? `${prompt.slice(0, ALT_PROMPT_CHARS - 1)}…` : prompt;
    return `Imagem gerada: ${short}`;
  });
  protected readonly open = signal(false);
  /**
   * Largura da imagem gerada (#126): a da miniatura de até 16rem de altura,
   * fixada antes de a imagem carregar, para ela chegar sem salto.
   */
  protected readonly generatedWidth = computed(() => {
    const ratio = this.width() / this.height();
    return `min(100%, ${String(16 * ratio)}rem)`;
  });

  constructor() {
    // A URL do blob vive enquanto a imagem está na tela.
    effect((onCleanup) => {
      const loaded = this.loaded();
      if (loaded?.file) {
        const { url } = loaded;
        onCleanup(() => {
          this.objectUrls.revoke(url);
        });
      }
    });
  }

  protected retry(): void {
    this.attempt.update((n) => n + 1);
  }

  protected download(): void {
    const file = this.file();
    const url = this.url();
    if (!file || !url) return;
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file.fileName;
    anchor.click();
  }

  protected show(): void {
    this.open.set(true);
    this.focusAfterRender(() => this.closeButton());
  }

  protected close(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.focusAfterRender(() => this.thumbnail());
  }

  /** Aberto: Escape fecha e o Tab fica preso no diálogo, como no `ConfirmDialog`. */
  protected onKeydown(event: KeyboardEvent): void {
    if (!this.open()) return;
    if (event.key === 'Escape') this.close();
    else if (event.key === 'Tab') this.trapTab(event);
  }

  private trapTab(event: KeyboardEvent): void {
    const dialog = this.dialog()?.nativeElement;
    if (!dialog) return;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = focusable.at(0);
    const last = focusable.at(-1);
    const active = dialog.ownerDocument.activeElement;
    if (!first || !last) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const outside = !(active instanceof Node) || !dialog.contains(active);
    if (outside || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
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
