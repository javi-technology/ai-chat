import {
  afterNextRender,
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  effect,
  untracked,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { of, switchMap } from 'rxjs';
import {
  BRAND_LABELS,
  ACCEPTED_IMAGE_TYPES,
  PLAN_DEFINITIONS,
  estimateContextTokens,
  estimateImageTokens,
  isLongConversation,
  MAX_IMAGE_PROMPT_CHARS,
  messageAlreadySentErrorSchema,
  servicePausedErrorSchema,
  withImageMarkers,
  type CatalogModel,
  type BillingStatus,
  type CatalogResponse,
  type ImageGeneration,
  type ImageInput,
  type ModelFallback,
  type ServicePause,
  type StreamEvent,
  detectImageIntent,
} from '@ai-chat/shared';
import { APP_VERSION, versionLabel } from '../../core/app-version';
import { ApiRequestError } from '../../core/api/account-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { ChatApi } from '../../core/chat/chat-api';
import {
  ChatData,
  type ChatMessageView,
  type ConversationSummary,
  type NextExpiration,
} from '../../core/chat/chat-data';
import { ImageEncoder } from '../../core/chat/image-encoder';
import { ConfirmDialog } from '../../shared/confirm-dialog/confirm-dialog';
import { ChatImage } from './chat-image/chat-image';
import { AttachmentError, imageFileFrom, prepareImage } from './image-attachment';
import { MarkdownView } from './markdown/markdown-view';
import { ModelPicker } from './model-picker/model-picker';
import {
  chatErrorMessage,
  fallbackNotice,
  PAID_REPLY_NOTICE,
  formatDate,
  formatPoints,
  pointsText,
  withPointsUnit,
  freeImagesAnnouncement,
  imageBlockText,
  freeImagesLeftText,
  imageErrorMessage,
  imageStreamErrorMessage,
  optionLabels,
  saoPauloDay,
  servicePauseText,
  streamErrorMessage,
} from './chat-format';

/** Chave, por usuário, de se o botão do plano apareceu na última visita (#113). */
const PLAN_LINK_HINT_PREFIX = 'javi-chat.plan-link.';

/** Armazenamento indisponível conta como "sem dado": a altura fica reservada. */
function readPlanLinkHint(uid: string | null): string | null {
  if (!uid) return null;
  try {
    return localStorage.getItem(PLAN_LINK_HINT_PREFIX + uid);
  } catch {
    return null;
  }
}

function writePlanLinkHint(uid: string | null, value: 'shown' | 'hidden'): void {
  if (!uid) return;
  try {
    localStorage.setItem(PLAN_LINK_HINT_PREFIX + uid, value);
  } catch {
    // Sem armazenamento: a próxima visita reserva a altura de novo.
  }
}

/** Gera o ID do painel Conversas, único entre as instâncias da página. */
let nextPanelId = 0;

/** Folga, em pixels, para considerar que o usuário está no fim da conversa. */
const FOLLOW_THRESHOLD_PX = 48;

/** Respiro, em pixels, entre a última mensagem e o topo do compositor flutuante. */
const COMPOSER_GAP_PX = 24;

/** Saldo na tela: carregando, sem dado (carteira ausente), indisponível ou valor. */
type BalanceView =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'failed' }
  | { kind: 'value'; micropoints: number };

/** Tempo de geração a partir do qual o espaço da imagem diz "Ainda gerando…" (#126). */
const IMAGE_SLOW_MS = 30_000;

/**
 * Por que "Gerar imagem" não está disponível (#126): grátis do dia esgotadas
 * no Free sem saldo (#151), ou saldo curto sem grátis.
 */
type ImageBlock = { kind: 'free-used'; limit: number } | { kind: 'balance' };

/** Resposta em andamento, mostrada até a mensagem gravada chegar do Firestore. */
interface PendingReply {
  /** Geração de imagem (#126): o espaço da imagem no lugar do texto. */
  image: boolean;
  /** Imagem gerada entregue (#126): o espaço fica até a mensagem chegar, sem salto. */
  delivered: boolean;
  userContent: string;
  /** Imagem do envio em andamento (#83). */
  userImage: ImageInput | null;
  userMessageId: string | null;
  assistantMessageId: string | null;
  text: string;
  /** Enviada sem a faixa da pausa à vista (#132). */
  unaware?: boolean;
  /** Saiu do saldo pago sem a pessoa saber (#132); o aviso entra no `done`. */
  paidUnaware?: boolean;
  /** Outro modelo respondeu (#131); chega no `done`. */
  fallback?: ModelFallback;
}

/** Espera mínima entre conferências da pausa (#132): relógio adiantado ou falha de rede. */
const PAUSE_RECHECK_MS = 30_000;
/** Espalha a volta da meia-noite, para as abas abertas não baterem juntas na API. */
const PAUSE_JITTER_MS = 30_000;

/** Intervalo com o anúncio vazio, para o leitor de tela ler o mesmo texto de novo. */
const REANNOUNCE_MS = 100;

/** Pausa de um `429 SERVICE_PAUSED` (#132); `null` para qualquer outro erro. */
function servicePauseOf(error: unknown): ServicePause | null {
  if (!(error instanceof ApiRequestError)) return null;
  const parsed = servicePausedErrorSchema.safeParse({
    ...error.details,
    code: error.code,
    message: error.message,
  });
  if (!parsed.success) return null;
  const { scope, paidBalance, resumesAt } = parsed.data;
  return { scope, resumesAt, ...(paidBalance ? { paidBalance } : {}) };
}

/** Junta frases de um aviso, sem espaço sobrando quando uma vem vazia. */
function sentences(...parts: string[]): string {
  return parts.filter((part) => part !== '').join(' ');
}

/** Explicação do "Anexar" com o modo imagem ligado (#126). */
const IMAGE_MODE_ATTACH_HINT = 'Gerar imagem usa só a sua descrição.';

/**
 * Pedido que já está na conversa (#152): a escolha de um cartão de
 * desambiguação (`intentId`) ou a descrição gravada de uma imagem que falhou
 * (`retryOf`). O texto vem dela, e o campo não muda.
 */
interface IntentPick {
  prompt: string;
  intentId?: string;
  retryOf?: string;
  /** Nova tentativa (#152): o aviso da falha volta se ela for recusada antes do `start`. */
  failed?: FailedImage;
}

/** Descrição gravada de uma imagem que falhou depois do `start` (#152). */
interface FailedImage {
  conversationId: string;
  userMessageId: string;
  prompt: string;
}

/** Anúncio do chip ligado pelo texto (#152, texto da Ateliê). */
const DETECTED_ANNOUNCEMENT = 'Modo imagem ativado pelo texto. Use o ✕ para enviar como texto.';

/** Envio que ainda não chegou ao `start`, para devolver ao compositor (#121). */
interface UnsentMessage {
  draft: string;
  image: ImageInput | null;
  conversationId: string | null;
  /** Chave de idempotência do envio (#123), repetida se ele voltar intacto. */
  idempotencyKey: string;
}

/** Conversa de um `409 MESSAGE_ALREADY_SENT` (#123); `null` para qualquer outro erro. */
function alreadySentConversation(error: unknown): string | null {
  if (!(error instanceof ApiRequestError)) return null;
  const parsed = messageAlreadySentErrorSchema.safeParse({
    ...error.details,
    code: error.code,
    message: error.message,
  });
  return parsed.success ? parsed.data.conversationId : null;
}

/** Chat: histórico, seleção de modelo por faixa, envio com streaming e saldo. */
@Component({
  selector: 'app-chat',
  imports: [
    ChatImage,
    ConfirmDialog,
    MarkdownView,
    ModelPicker,
    NgTemplateOutlet,
    ReactiveFormsModule,
    RouterLink,
  ],
  templateUrl: './chat-page.html',
  host: {
    '(keydown.escape)': 'closeConversations()',
    // Detalhe da expiração (#91): Esc de qualquer ponto e clique fora fecham.
    '(document:keydown.escape)': 'closeExpiration()',
    '(document:click)': 'closeExpirationOutside($event)',
    // Voltar para a aba durante a pausa (#132): o timer pode ter dormido.
    '(document:visibilitychange)': 'recheckPause()',
  },
})
export class ChatPage {
  private readonly api = inject(ChatApi);
  private readonly data = inject(ChatData);
  private readonly imageEncoder = inject(ImageEncoder);
  private readonly uid = inject(AuthGateway).user()?.uid ?? null;

  /** Versão no ar, no rodapé do painel de conversas (#66). */
  protected readonly appVersion = versionLabel(inject(APP_VERSION));
  protected readonly formatPoints = formatPoints;
  protected readonly freeImagesLeftText = freeImagesLeftText;
  protected readonly pointsText = pointsText;
  protected readonly fallbackNotice = fallbackNotice;
  protected readonly paidReplyNotice = PAID_REPLY_NOTICE;
  protected readonly formatDate = formatDate;

  protected readonly catalog = signal<CatalogResponse | null>(null);
  /** Limite diário atingido (#132): a faixa diz o que parou e quando volta. */
  protected readonly dailyPause = computed(() => this.catalog()?.pause ?? null);
  /** Pausa que bloqueia o envio; com saldo pago, a do Free é só um aviso. */
  protected readonly pause = computed(() => {
    const pause = this.dailyPause();
    return pause?.paidBalance ? null : pause;
  });
  protected readonly servicePauseText = servicePauseText;
  /**
   * Respostas cobradas do saldo pago sem a pessoa saber que a franquia parou
   * (#132): a faixa ainda não estava à vista no envio.
   */
  protected readonly paidReplies = signal<ReadonlySet<string>>(new Set());
  /** ID da faixa da pausa, que explica o "Gerar imagem" indisponível. */
  protected readonly pauseId = `service-pause-${String(++nextPanelId)}`;
  /** Motivo repetido a cada tentativa de envio durante a pausa (Enter ou Enviar). */
  protected readonly pauseAnnouncement = signal('');
  private announceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Avança a cada catálogo pedido, para reagendar a conferência da pausa. */
  private readonly catalogLoads = signal(0);
  /** Status da cobrança (#10), o mesmo de Minha conta; `null` carregando ou sem resposta. */
  private readonly billing = signal<BillingStatus | null>(null);
  /** O status da cobrança ainda não respondeu (nem com erro). */
  protected readonly billingPending = signal(true);
  /**
   * O plano efetivo ainda é desconhecido: o status não respondeu, ou falhou e o
   * catálogo (o plano de reserva) ainda não chegou nem falhou (#113).
   */
  protected readonly planUnknown = computed(
    () =>
      this.billingPending() ||
      (this.billing() === null && this.catalog() === null && !this.catalogFailed()),
  );
  /**
   * Reserva a altura do botão enquanto o plano é desconhecido, para Novo chat não
   * pular (#113). Não reserva quando, na última visita neste aparelho, o botão
   * não apareceu: assim o Free com a cobrança desligada não fica com buraco.
   */
  protected readonly reservePlanLink = readPlanLinkHint(this.uid) !== 'hidden';
  /**
   * Botão de assinatura no painel (#113): com a cobrança ligada, ou para quem
   * já tem plano pago (Stripe ou concessão). Sem o status, vale o plano do catálogo.
   */
  protected readonly planLink = computed(() => {
    const planId = this.billing()?.planId ?? this.catalog()?.planId;
    if (planId === 'plus' || planId === 'pro') {
      return { paid: true, label: `Plano ${PLAN_DEFINITIONS[planId].label}` };
    }
    return this.billing()?.enabled ? { paid: false, label: 'Ver planos' } : null;
  });
  protected readonly catalogFailed = signal(false);
  protected readonly modelId = new FormControl('', { nonNullable: true });
  private readonly selectedModelId = signal('');

  protected readonly conversations = signal<ConversationSummary[] | null>(null);
  protected readonly conversationsFailed = signal(false);
  protected readonly activeId = signal<string | null>(null);
  /** Lista de conversas aberta no celular (no desktop ela fica sempre à vista). */
  protected readonly conversationsOpen = signal(false);
  /** ID do `<aside>` que o botão Conversas mostra e esconde (`aria-controls`). */
  protected readonly conversationsPanelId = `conversations-panel-${String(++nextPanelId)}`;
  protected readonly messages = signal<ChatMessageView[]>([]);
  private readonly totalBalance = signal<BalanceView>({ kind: 'loading' });
  /** Saldo sem a franquia grátis do Free (#132). */
  private readonly paidBalance = signal<BalanceView>({ kind: 'loading' });
  /** Saldo mostrado: na pausa, a franquia parada do Free fica de fora. */
  protected readonly balance = computed(() =>
    this.catalog()?.planId === 'free' && this.dailyPause() !== null
      ? this.paidBalance()
      : this.totalBalance(),
  );
  /** O assinante zerou e está na cota diária do Free (bloco 2). */
  protected readonly onFreeQuota = signal(false);
  /**
   * Aviso da cota diária do Free (#92): pela carteira (cota do dia já
   * concedida) ou pelo catálogo (saldo pago não cobre nenhum modelo, #102).
   */
  protected readonly freeQuotaNotice = computed(
    () => this.onFreeQuota() || this.catalog()?.freeModels === 'free_quota',
  );
  /** Próxima expiração de pacote mensal (#91); `null` sem pacote mensal vigente. */
  protected readonly nextExpiration = signal<NextExpiration | null>(null);
  /** Detalhe da próxima expiração aberto (fica atrás de um botão na pílula). */
  protected readonly expirationOpen = signal(false);
  /** ID do detalhe da expiração (`aria-controls`). */
  protected readonly expirationPanelId = `balance-expiration-${String(++nextPanelId)}`;

  protected readonly draft = new FormControl('', { nonNullable: true });
  protected readonly sending = signal(false);
  protected readonly pending = signal<PendingReply | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  /**
   * Texto de um envio que falhou antes do `start` e não voltou ao campo porque
   * o usuário já escreveu outra coisa (#121): aparece junto do aviso.
   */
  protected readonly unsentText = signal<string | null>(null);
  /** O erro é uma recusa da geração de imagem: vai como `role=alert` (#126). */
  protected readonly errorIsAlert = signal(false);
  private controller: AbortController | null = null;
  /**
   * Envio devolvido intacto ao compositor (#121), cuja chave de idempotência
   * o reenvio repete (#123). Qualquer edição do texto, troca do anexo ou de
   * conversa o descarta, e o próximo envio leva chave nova.
   */
  private restored: UnsentMessage | null = null;

  /** Modo "Gerar imagem" (#126): o próximo envio gera uma imagem pela descrição. */
  protected readonly imageMode = signal(false);
  /**
   * Quem ligou o modo (#152): a faísca (`button`), que segue ligada até
   * desligar, ou o texto (`detected`), que liga e desliga com o pedido claro.
   */
  private readonly imageModeSource = signal<'button' | 'detected'>('button');
  /**
   * O usuário recusou o chip detectado (✕, faísca ou "Enviar como texto"):
   * vale até o envio ou a limpeza do campo (#152).
   */
  private readonly intentRefused = signal(false);
  /** Texto do campo, como sinal, para a detecção acompanhar (#152). */
  private readonly draftText = signal('');
  /** Cartão de cobrança paga aberto acima do compositor (#152). */
  protected readonly costConfirmOpen = signal(false);
  protected readonly costConfirmTitleId = `image-cost-confirm-${String(++nextPanelId)}`;
  private readonly costCancelButton = viewChild<ElementRef<HTMLButtonElement>>('costCancel');
  /**
   * Imagem que falhou depois do `start` (#152): o aviso oferece "Responder em
   * texto" e "Tentar de novo" pela descrição já gravada.
   */
  protected readonly failedImage = signal<FailedImage | null>(null);
  private readonly failureFirstAction =
    viewChild<ElementRef<HTMLButtonElement>>('failureFirstAction');
  /** Nova tentativa à espera do cartão de cobrança paga (#152). */
  private readonly costConfirmRetry = signal<FailedImage | null>(null);
  /** O chip ligado pelo texto já foi anunciado desde a última limpeza do campo (#152). */
  private detectedAnnounced = false;
  /** Cartões de desambiguação escolhidos aqui, escondidos até o Firestore confirmar (#152). */
  private readonly chosenIntents = signal<ReadonlySet<string>>(new Set());
  /** A geração passou de 30 s. */
  protected readonly imageSlow = signal(false);
  /** Anúncio do leitor de tela: "Gerando imagem" e "Imagem gerada". */
  protected readonly imageAnnouncement = signal('');
  /** Contagem das grátis do dia, anunciada uma vez a cada grátis entregue (#151). */
  protected readonly freeImagesAnnouncement = signal('');
  /** Parou depois do `start`: a imagem segue no servidor. */
  protected readonly imageStopNotice = signal(false);
  /** O usuário tocou no "Gerar imagem" indisponível: o aviso explica por quê. */
  private readonly imageBlockShown = signal(false);
  /**
   * Imagens grátis do dia entregues nesta visita (#151): o catálogo só as
   * conta no próximo carregamento, então a tela desconta na hora.
   */
  private readonly dailyFreeUsed = signal(0);

  /** Imagem anexada ao próximo envio (#83): uma por mensagem. */
  protected readonly attachment = signal<ImageInput | null>(null);
  /** Imagem sendo reduzida e recomprimida no navegador. */
  protected readonly attaching = signal(false);
  protected readonly attachmentError = signal<string | null>(null);
  /**
   * Geração do anexo: cada novo anexo, remoção, troca de conversa ou envio
   * aceito avança o número, e uma preparação que termina depois de
   * outra mais nova não mexe em nada.
   */
  private attachSeq = 0;
  protected readonly acceptedImageTypes = ACCEPTED_IMAGE_TYPES.join(',');
  private readonly imageInput = viewChild.required<ElementRef<HTMLInputElement>>('imageInput');

  protected readonly renamingId = signal<string | null>(null);
  protected readonly renameTitle = new FormControl('', { nonNullable: true });
  private readonly renameInput = viewChild<ElementRef<HTMLInputElement>>('renameInput');
  private readonly newChatButton =
    viewChild.required<ElementRef<HTMLButtonElement>>('newChatButton');
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly messagesLog = viewChild.required<ElementRef<HTMLElement>>('messagesLog');
  private readonly conversationsToggle =
    viewChild.required<ElementRef<HTMLButtonElement>>('conversationsToggle');
  private readonly composer = viewChild.required<ElementRef<HTMLFormElement>>('composer');
  private readonly expirationToggle = viewChild<ElementRef<HTMLButtonElement>>('expirationToggle');
  private readonly expirationArea = viewChild.required<ElementRef<HTMLElement>>('expirationArea');
  /** Altura do compositor flutuante; `null` sem medida (sem ResizeObserver). */
  private readonly composerHeight = signal<number | null>(null);
  /** Folga do log: o compositor mais um respiro, para nada ficar atrás dele. */
  protected readonly logPadding = computed(() => {
    const height = this.composerHeight();
    return height === null ? null : height + COMPOSER_GAP_PX;
  });
  private readonly draftBox = viewChild.required<ElementRef<HTMLTextAreaElement>>('draftBox');
  private readonly stopButton = viewChild<ElementRef<HTMLButtonElement>>('stopButton');
  /** Acompanha o fim da conversa; para quando o usuário sobe para ler. */
  private following = true;
  protected readonly deleteTarget = signal<ConversationSummary | null>(null);
  protected readonly deleting = signal(false);

  protected readonly selectedModel = computed<CatalogModel | null>(
    () => this.catalog()?.models.find((m) => m.id === this.selectedModelId()) ?? null,
  );

  /** O modelo escolhido aceita imagem (`acceptsImages` do catálogo). */
  protected readonly acceptsImages = computed(() => this.selectedModel()?.acceptsImages ?? false);

  /** Imagem anexada e modelo sem visão: o envio fica bloqueado até trocar ou remover. */
  protected readonly attachmentUnsupported = computed(
    () => this.attachment() !== null && this.selectedModel() !== null && !this.acceptsImages(),
  );

  /** Custo e estado da geração de imagem (#126); `null` sem o modelo de imagem. */
  protected readonly imageGeneration = computed<ImageGeneration | null>(() => {
    const generation = this.catalog()?.imageGeneration ?? null;
    // A grátis do dia está parada (#132): vale o custo real, mesmo com o
    // catálogo de antes da pausa.
    if (generation && this.dailyPause() !== null) return { ...generation, dailyFree: null };
    const used = this.dailyFreeUsed();
    if (generation?.dailyFree && used > 0) {
      const { remaining, limit } = generation.dailyFree;
      return { ...generation, dailyFree: { remaining: Math.max(0, remaining - used), limit } };
    }
    return generation;
  });

  /** Imagens grátis que restam hoje; `null` fora do Free e na pausa (sem contagem). */
  protected readonly dailyFreeRemaining = computed(
    () => this.imageGeneration()?.dailyFree?.remaining ?? null,
  );

  protected readonly dailyFreeAvailable = computed(() => (this.dailyFreeRemaining() ?? 0) > 0);

  /** Free com as grátis do dia esgotadas: a imagem é paga até a meia-noite. */
  protected readonly dailyFreeExhausted = computed(() => this.dailyFreeRemaining() === 0);

  /** Saldo conhecido em micropontos; sem dado, `null` (nunca zero). */
  protected readonly balanceMicropoints = computed(() => {
    const balance = this.balance();
    return balance.kind === 'value' ? balance.micropoints : null;
  });

  /** O saldo conhecido não cobre o pior caso da imagem. Sem dado, o servidor decide. */
  private readonly imageUnaffordable = computed(() => {
    const generation = this.imageGeneration();
    const balance = this.balanceMicropoints();
    return generation !== null && balance !== null && balance < generation.worstCaseMicropoints;
  });

  protected readonly imageBlock = computed<ImageBlock | null>(() => {
    const generation = this.imageGeneration();
    if (!generation || this.dailyFreeAvailable() || !this.imageUnaffordable()) return null;
    return generation.dailyFree
      ? { kind: 'free-used', limit: generation.dailyFree.limit }
      : { kind: 'balance' };
  });

  protected readonly imageToggleLabel = computed(() => {
    if (this.pause()) return 'Gerar imagem (pausado até a meia-noite)';
    if (this.dailyFreeExhausted()) return 'Gerar imagem (grátis de hoje esgotadas)';
    const remaining = this.dailyFreeRemaining();
    return remaining ? `Gerar imagem (${String(remaining)} grátis hoje)` : 'Gerar imagem';
  });

  protected readonly imageNoticeVisible = computed(
    () =>
      // Na pausa (#132), a faixa já explica.
      this.pause() === null &&
      this.imageBlock() !== null &&
      (this.imageMode() || this.imageBlockShown()),
  );

  /**
   * Por que a geração não está disponível agora (#152), para o cartão de
   * desambiguação; `null` disponível. Na pausa ou com saldo curto, o prompt
   * ambíguo nem abre o cartão: só o já salvo (outro dispositivo, saldo que
   * caiu depois) mostra o motivo.
   */
  protected readonly imageUnavailableReason = computed<string | null>(() => {
    const generation = this.imageGeneration();
    if (generation === null) return 'A geração de imagem está indisponível agora.';
    // Os textos já aprovados: o da faixa da pausa (#132) e o do aviso da imagem.
    const pause = this.pause();
    if (pause !== null) return servicePauseText(pause);
    const block = this.imageBlock();
    return block === null ? null : this.imageBlockMessage(block);
  });

  /** Texto do aviso da imagem bloqueada (#126, #151), o mesmo do motivo (#152). */
  protected imageBlockMessage(block: ImageBlock): string {
    return imageBlockText(
      block,
      this.imageGeneration()?.worstCaseMicropoints ?? 0,
      this.balanceMicropoints() ?? 0,
    );
  }

  /** "Gerar imagem" no cartão de desambiguação: com a contagem no Free, com o custo no pago. */
  protected readonly intentImageLabel = computed(() => {
    const generation = this.imageGeneration();
    if (generation === null) return 'Gerar imagem';
    const remaining = this.dailyFreeRemaining();
    if (remaining) return `Gerar imagem · ${String(remaining)} grátis hoje`;
    return `Gerar imagem · até ~${pointsText(generation.worstCaseMicropoints, 'pts')}`;
  });

  /** Imagem anexada com o modo imagem ligado: a geração usa só a descrição. */
  protected readonly imageAttachmentConflict = computed(
    () => this.imageMode() && this.attachment() !== null,
  );

  /** Mensagens na tela: o cartão de desambiguação escolhido aqui sai antes de o Firestore confirmar (#152). */
  protected readonly visibleMessages = computed(() => {
    const chosen = this.chosenIntents();
    return this.messages().filter(
      (message) => message.intent !== 'pending' || !chosen.has(message.id),
    );
  });

  protected readonly activeTitle = computed(() => {
    const id = this.activeId();
    return this.conversations()?.find((c) => c.id === id)?.title ?? 'Novo chat';
  });

  protected readonly showPendingUser = computed(() => {
    const pending = this.pending();
    if (!pending) return false;
    return !this.messages().some((m) => m.id === pending.userMessageId);
  });

  protected readonly showPendingReply = computed(() => {
    const pending = this.pending();
    if (!pending) return false;
    return !this.messages().some((m) => m.id === pending.assistantMessageId);
  });

  /** Aviso do bloco 1: a partir de 50% do contexto efetivo do modelo escolhido. */
  protected readonly longConversation = computed(() => {
    const model = this.selectedModel();
    if (!model || this.activeId() === null) return false;
    // Mesma regra do envio (#105): só a imagem da mensagem atual vai ao modelo;
    // as do histórico contam como o marcador `[imagem]` no texto.
    const history = this.messages().map((m) =>
      withImageMarkers(m.content, m.attachments?.length ?? 0),
    );
    const images = model.acceptsImages && this.attachment() !== null ? 1 : 0;
    const tokens = estimateContextTokens(history) + estimateImageTokens(images);
    return isLongConversation(tokens, model.contextTokens);
  });

  /**
   * Nome público de cada modelo do catálogo, para as mensagens de erro: a
   * marca (#92), com o custo quando ela tem mais de uma opção (#102).
   */
  private readonly modelNames = computed(() => {
    const models = this.catalog()?.models ?? [];
    return new Map(
      models.map((m) => {
        const brand = BRAND_LABELS[m.brand];
        const alone = models.filter((other) => other.brand === m.brand).length === 1;
        return [m.id, alone ? brand : `${brand} (${this.costText(m, 'pontos')})`];
      }),
    );
  });

  private readonly optionLabels = computed(() => optionLabels(this.catalog()?.models ?? []));

  /** Custo do modelo com o que o distingue na marca, igual ao do seletor (#102). */
  protected costText(model: CatalogModel, unit = 'pontos por mensagem'): string {
    const label = this.optionLabels().get(model.id);
    const points = label?.points ?? formatPoints(model.indicativeMicropoints);
    const [first = 'pontos', ...rest] = unit.split(' ');
    const amount = withPointsUnit(points, first === 'pontos' ? 'pontos' : 'pts');
    return `~${[amount, ...rest].join(' ')}${label?.qualifier ? `, ${label.qualifier.toLowerCase()}` : ''}`;
  }

  constructor() {
    inject(BillingApi)
      .status()
      .then((status) => {
        this.billing.set(status);
        writePlanLinkHint(this.uid, this.planLink() ? 'shown' : 'hidden');
      })
      .catch(() => {
        // Sem o status, o botão segue o plano do catálogo; o chat continua.
      })
      .finally(() => {
        this.billingPending.set(false);
      });
    // Um erro novo fecha a lista no celular (o painel não pode cobrir o
    // alerta) e leva o log ao fim, onde o alerta aparece inteiro.
    effect(() => {
      if (this.error() === null) return;
      this.conversationsOpen.set(false);
      this.following = true;
    });
    // Um aviso novo (estorno) também leva o log ao fim, onde ele aparece,
    // mesmo que as mensagens gravadas tenham chegado antes do evento final.
    effect(() => {
      if (this.notice() !== null) this.following = true;
    });
    // Pausa (#132): confere o catálogo na hora da volta; se ela continuar ou a
    // consulta falhar, tenta de novo depois da espera mínima.
    effect((onCleanup) => {
      const pause = this.dailyPause();
      this.catalogLoads();
      if (pause === null) return;
      const untilResume = Date.parse(pause.resumesAt) - Date.now();
      const timer = setTimeout(
        () => {
          this.recheckPause();
        },
        Math.max(untilResume, PAUSE_RECHECK_MS) + Math.random() * PAUSE_JITTER_MS,
      );
      onCleanup(() => {
        clearTimeout(timer);
        clearTimeout(this.announceTimer);
        this.pauseAnnouncement.set('');
      });
    });
    afterNextRender(() => {
      this.observeComposer();
    });
    // Intenção de imagem no texto (#152): acompanha o campo, o anexo, a recusa
    // e a disponibilidade da geração.
    effect(() => {
      const draft = this.draftText();
      const blocked =
        this.attachment() !== null ||
        this.intentRefused() ||
        this.imageUnavailableReason() !== null;
      untracked(() => {
        this.syncDetectedIntent(draft, blocked);
      });
    });
    afterRenderEffect(() => {
      // O compositor crescer também esconde o fim: quem acompanha segue nele.
      this.composerHeight();
      this.messages();
      this.pending();
      this.error();
      this.notice();
      this.paidReplies();
      if (this.following) this.scrollToEnd();
    });
    // Cresce com o texto em qualquer navegador (o `field-sizing` não existe no
    // Firefox); o `max-height` do CSS limita e o campo passa a rolar por dentro.
    this.draft.valueChanges.pipe(takeUntilDestroyed()).subscribe((value) => {
      // Texto editado (#123): não é mais o envio devolvido.
      this.restored = null;
      this.draftText.set(value);
      afterNextRender(
        () => {
          this.fitDraft();
        },
        { injector: this.injector },
      );
    });
    this.modelId.valueChanges.pipe(takeUntilDestroyed()).subscribe((id) => {
      this.selectedModelId.set(id);
      // O aviso de modelo sem visão perde o sentido com um modelo que aceita imagem.
      if (this.acceptsImages()) this.attachmentError.set(null);
    });
    void this.loadCatalog();
    if (this.uid === null) return;
    this.data
      .conversations(this.uid)
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (list) => {
          this.conversations.set(list);
        },
        error: () => {
          this.conversationsFailed.set(true);
        },
      });
    for (const [micropoints$, view] of [
      [this.data.balance(this.uid), this.totalBalance],
      [this.data.paidBalance(this.uid), this.paidBalance],
    ] as const) {
      micropoints$.pipe(takeUntilDestroyed()).subscribe({
        next: (micropoints) => {
          view.set(micropoints === null ? { kind: 'missing' } : { kind: 'value', micropoints });
        },
        error: () => {
          view.set({ kind: 'failed' });
        },
      });
    }
    this.data
      .nextExpiration(this.uid)
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (next) => {
          this.nextExpiration.set(next);
          if (next === null) this.expirationOpen.set(false);
        },
        // Sem dado de expiração, a pílula mostra só o saldo.
        error: () => {
          this.nextExpiration.set(null);
          this.expirationOpen.set(false);
        },
      });
    this.data
      .freeQuotaDay(this.uid)
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (day) => {
          // Marca de outro dia é cota vencida.
          this.onFreeQuota.set(day !== null && day === saoPauloDay(new Date()));
        },
        error: () => {
          this.onFreeQuota.set(false);
        },
      });
    toObservable(this.activeId)
      .pipe(
        switchMap((id) => (id === null ? of([]) : this.data.messages(id))),
        takeUntilDestroyed(),
      )
      .subscribe({
        next: (list) => {
          const card = this.focusedIntentCard();
          this.messages.set(list);
          this.settleStoppedImage(list);
          if (card) this.refocusIfRemoved(card);
        },
        error: () => {
          this.error.set('Não foi possível carregar as mensagens.');
        },
      });
  }

  /**
   * Parar depois do `start` (#126): a geração seguiu no servidor. Quando a
   * resposta pendente chega do Firestore, o aviso sai; com a imagem, anuncia e
   * recarrega o catálogo (o Free vê a grátis do dia atualizada).
   */
  private settleStoppedImage(list: readonly ChatMessageView[]): void {
    const pending = this.pending();
    if (!this.imageStopNotice() || !pending?.image || pending.assistantMessageId === null) return;
    const reply = list.find((m) => m.id === pending.assistantMessageId);
    if (!reply) return;
    this.imageStopNotice.set(false);
    this.pending.set(null);
    if (reply.attachments?.some((a) => a.generated === true)) {
      this.imageAnnouncement.set('Imagem gerada');
      void this.loadCatalog();
    }
  }

  protected async loadCatalog(): Promise<void> {
    this.catalogFailed.set(false);
    try {
      const catalog = await this.api.catalog();
      const brand = this.selectedModel()?.brand;
      this.catalog.set(catalog);
      // O catálogo novo já conta as grátis do dia.
      this.dailyFreeUsed.set(0);
      // Escolha que saiu do conjunto (#92): a mesma marca no conjunto novo, se
      // houver; senão a primeira. Conjunto vazio não deixa escolha.
      const kept = catalog.models.some((m) => m.id === this.modelId.value);
      if (kept) return;
      const next = catalog.models.find((m) => m.brand === brand) ?? catalog.models[0];
      this.modelId.setValue(next?.id ?? '');
    } catch {
      this.catalogFailed.set(true);
    } finally {
      this.catalogLoads.update((loads) => loads + 1);
    }
  }

  /** Confere se a pausa acabou (#132); sem pausa, não faz nada. */
  protected recheckPause(): void {
    if (this.dailyPause() !== null && document.visibilityState !== 'hidden')
      void this.loadCatalog();
  }

  /** Esvazia e preenche a região live: o texto repetido sozinho não seria lido. */
  private announcePause(pause: ServicePause): void {
    clearTimeout(this.announceTimer);
    this.pauseAnnouncement.set('');
    this.announceTimer = setTimeout(() => {
      this.pauseAnnouncement.set(servicePauseText(pause));
    }, REANNOUNCE_MS);
  }

  private showPause(pause: ServicePause): void {
    this.catalog.update((catalog) => catalog && { ...catalog, pause });
  }

  /**
   * `402` com só o saldo pago valendo e o catálogo de antes da pausa (#132):
   * recarrega, para a faixa e o saldo explicarem a recusa.
   */
  private async refreshIfFreePaused(error: unknown): Promise<void> {
    if (!(error instanceof ApiRequestError) || error.details['paidOnly'] !== true) return;
    if (this.dailyPause() === null) await this.loadCatalog();
  }

  /** Envio recusado pela pausa (#132): a faixa explica, sem erro em vermelho. */
  private pauseService(pause: ServicePause, restored: string): void {
    this.showPause(pause);
    this.notice.set(restored === '' ? null : restored);
  }

  protected openConversation(id: string): void {
    if (this.sending()) return;
    this.restored = null;
    this.conversationsOpen.set(false);
    this.following = true;
    this.pending.set(null);
    this.clearFeedback();
    this.closeCostConfirm();
    this.cancelAttaching();
    this.setImageMode(false);
    this.activeId.set(id);
  }

  protected newChat(): void {
    if (this.sending()) return;
    this.restored = null;
    this.conversationsOpen.set(false);
    this.pending.set(null);
    this.clearFeedback();
    this.closeCostConfirm();
    this.cancelAttaching();
    this.setImageMode(false);
    this.activeId.set(null);
  }

  /** Botão "Gerar imagem": indisponível, explica em vez de ligar. */
  protected toggleImageMode(): void {
    if (this.imageMode()) {
      this.refuseDetected();
      this.setImageMode(false);
      return;
    }
    if (this.pause() !== null) return;
    if (this.imageBlock() !== null) {
      this.imageBlockShown.set(true);
      return;
    }
    this.setImageMode(true);
  }

  /** ✕ do chip: desliga o modo e volta ao campo. */
  protected leaveImageMode(): void {
    this.refuseDetected();
    this.setImageMode(false);
    this.draftBox().nativeElement.focus();
  }

  private setImageMode(on: boolean, source: 'button' | 'detected' = 'button'): void {
    this.imageMode.set(on);
    this.imageModeSource.set(source);
    if (!on) this.costConfirmOpen.set(false);
    this.imageBlockShown.set(false);
    // O aviso do anexo ("usa só a descrição" ou modelo sem visão) é do modo anterior.
    this.attachmentError.set(null);
  }

  /** Desligar o chip que o texto ligou é recusa (#152), até o envio ou a limpeza do campo. */
  private refuseDetected(): void {
    if (this.imageMode() && this.imageModeSource() === 'detected') this.intentRefused.set(true);
  }

  /**
   * Liga o chip com o pedido claro e o desliga sem ele (#152). A faísca manda:
   * ligada por ela, o modo fica. Campo vazio encerra a recusa e o cartão de
   * cobrança.
   */
  private syncDetectedIntent(draft: string, blocked: boolean): void {
    if (draft.trim() === '') {
      this.intentRefused.set(false);
      this.detectedAnnounced = false;
      // O cartão da nova tentativa não depende do campo.
      if (this.costConfirmRetry() === null) this.costConfirmOpen.set(false);
    }
    if (this.imageMode() && this.imageModeSource() === 'button') return;
    const detected = !blocked && !this.intentRefused() && detectImageIntent(draft) === 'clear';
    if (detected && !this.imageMode()) {
      this.setImageMode(true, 'detected');
      // Uma vez: o chip que desliga e volta enquanto a pessoa digita não repete.
      if (!this.detectedAnnounced) this.imageAnnouncement.set(DETECTED_ANNOUNCEMENT);
      this.detectedAnnounced = true;
    } else if (!detected && this.imageMode()) {
      this.setImageMode(false);
      if (this.imageAnnouncement() === DETECTED_ANNOUNCEMENT) this.imageAnnouncement.set('');
    }
  }

  /** Cartão de desambiguação com o foco dentro, antes de a lista mudar. */
  private focusedIntentCard(): Element | null {
    return document.activeElement?.closest('[data-testid="image-intent-card"]') ?? null;
  }

  /** O cartão com o foco saiu da tela (escolhido em outro dispositivo): o foco vai ao campo. */
  private refocusIfRemoved(card: Element): void {
    afterNextRender(
      () => {
        if (!card.isConnected) this.draftBox().nativeElement.focus();
      },
      { injector: this.injector },
    );
  }

  private markIntent(id: string, chosen: boolean): void {
    this.chosenIntents.update((ids) => {
      const next = new Set(ids);
      if (chosen) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** "Gerar imagem" no cartão de desambiguação: segue a geração (#126), já confirmada. */
  protected async chooseIntentImage(message: ChatMessageView): Promise<void> {
    if (this.sending() || this.imageUnavailableReason() !== null) return;
    this.markIntent(message.id, true);
    await this.generateImage({ prompt: message.content, intentId: message.id });
  }

  /** "Responder em texto": o texto e a imagem guardada vão pelo envio comum. */
  protected async chooseIntentText(message: ChatMessageView): Promise<void> {
    if (this.sending() || this.selectedModel() === null) return;
    this.markIntent(message.id, true);
    await this.sendText({ prompt: message.content, intentId: message.id });
  }

  /** "Gerar por até ~X pts" no cartão de cobrança paga. */
  protected async confirmPaidImage(): Promise<void> {
    const retry = this.closeCostConfirm();
    await this.generateImage(retry ? this.retryPick(retry) : undefined);
  }

  /** "Enviar como texto": recusa o chip e envia o texto como mensagem. */
  protected async sendAsText(): Promise<void> {
    const retry = this.closeCostConfirm();
    if (retry) {
      await this.sendText(this.retryPick(retry));
      return;
    }
    this.intentRefused.set(true);
    this.setImageMode(false);
    await this.sendText();
  }

  /** Cancelar (ou Esc): nada sai, texto e chip ficam, o foco volta ao campo. */
  protected cancelCostConfirm(): void {
    this.closeCostConfirm();
    this.draftBox().nativeElement.focus();
  }

  /** Fecha o cartão de cobrança; devolve a nova tentativa que ele confirmava, se era uma. */
  private closeCostConfirm(): FailedImage | null {
    const retry = this.costConfirmRetry();
    this.costConfirmRetry.set(null);
    this.costConfirmOpen.set(false);
    return retry;
  }

  private retryPick(failed: FailedImage): IntentPick {
    return { prompt: failed.prompt, retryOf: failed.userMessageId, failed };
  }

  /** "Responder em texto" no aviso da falha: a descrição gravada vira a pergunta. */
  protected async replyFailedAsText(): Promise<void> {
    const failed = this.failedImage();
    if (!failed || this.sending() || this.selectedModel() === null) return;
    await this.sendText(this.retryPick(failed));
  }

  /**
   * "Tentar de novo" no aviso da falha: a mesma descrição pela geração normal
   * (cota, reserva e acerto). Saindo do saldo, confirma antes no cartão de
   * cobrança; com grátis no Free, gera direto.
   */
  protected async retryFailedImage(): Promise<void> {
    const failed = this.failedImage();
    // Na pausa ou com saldo curto, o botão fica aria-disabled e o motivo aparece.
    if (!failed || this.sending() || this.imageUnavailableReason() !== null) return;
    if (!this.dailyFreeAvailable()) {
      this.costConfirmRetry.set(failed);
      this.costConfirmOpen.set(true);
      afterNextRender(
        () => {
          this.costCancelButton()?.nativeElement.focus();
        },
        { injector: this.injector },
      );
      return;
    }
    await this.generateImage(this.retryPick(failed));
  }

  /**
   * Prompt ambíguo (#152): grava o cartão na conversa em vez de mandar ao
   * modelo. Nada é cobrado; o campo e o anexo saem como num envio e voltam se
   * a gravação falhar. Num chat novo, a conversa nasce com o cartão.
   */
  private async askImageIntent(): Promise<void> {
    const draft = this.draft.value;
    const image = this.attachment();
    const conversationId = this.activeId();
    const unsent: UnsentMessage = {
      draft,
      image,
      conversationId,
      idempotencyKey: crypto.randomUUID(),
    };
    this.following = true;
    this.conversationsOpen.set(false);
    this.sending.set(true);
    this.clearFeedback();
    this.draft.setValue('');
    this.attachment.set(null);
    this.cancelAttaching();
    this.fitDraft();
    this.draftBox().nativeElement.focus();
    try {
      const created = await this.api.createImageIntent(conversationId, {
        requestId: crypto.randomUUID(),
        prompt: draft.trim(),
        ...(image === null
          ? {}
          : { images: [{ dataUrl: image.dataUrl, width: image.width, height: image.height }] }),
      });
      if (this.activeId() === conversationId) this.activeId.set(created.conversationId);
    } catch (error) {
      const restored = this.restoreUnsent(unsent);
      // Não é um envio de texto a repetir (#123).
      this.restored = null;
      this.error.set(sentences(chatErrorMessage(error, this.modelNames()), restored));
    } finally {
      this.sending.set(false);
    }
  }

  /** Descrição antes da imagem gerada, para o texto alternativo. */
  protected promptBefore(index: number): string {
    const previous = this.visibleMessages()[index - 1];
    return previous?.role === 'user' ? previous.content : '';
  }

  protected toggleExpiration(): void {
    this.expirationOpen.update((open) => !open);
  }

  /**
   * Esc fecha o detalhe da expiração. O foco volta ao botão só se estava na
   * pílula; quem está digitando em outro lugar não perde o foco.
   */
  protected closeExpiration(): void {
    if (!this.expirationOpen()) return;
    const area = this.expirationArea().nativeElement;
    const focusInside = area.contains(document.activeElement);
    this.expirationOpen.set(false);
    if (focusInside) this.expirationToggle()?.nativeElement.focus();
  }

  /** Clique fora da pílula fecha o detalhe da expiração. */
  protected closeExpirationOutside(event: MouseEvent): void {
    if (!this.expirationOpen()) return;
    const target = event.target;
    if (target instanceof Node && this.expirationArea().nativeElement.contains(target)) return;
    this.expirationOpen.set(false);
  }

  protected toggleConversations(): void {
    this.conversationsOpen.update((open) => !open);
  }

  /** Escape fecha a lista no celular e devolve o foco a quem a abriu. */
  protected closeConversations(): void {
    // Com o diálogo de apagar aberto, o Escape é dele.
    if (!this.conversationsOpen() || this.deleteTarget() !== null) return;
    this.conversationsOpen.set(false);
    this.conversationsToggle().nativeElement.focus();
  }

  protected canSend(): boolean {
    if (this.pause() !== null) return false;
    if (this.imageMode()) {
      const prompt = this.draft.value.trim();
      return (
        !this.sending() &&
        !this.attaching() &&
        prompt !== '' &&
        prompt.length <= MAX_IMAGE_PROMPT_CHARS &&
        this.imageGeneration() !== null &&
        this.imageBlock() === null &&
        this.attachment() === null
      );
    }
    const hasContent = this.draft.value.trim() !== '' || this.attachment() !== null;
    return (
      !this.sending() &&
      !this.attaching() &&
      hasContent &&
      this.selectedModel() !== null &&
      !this.attachmentUnsupported()
    );
  }

  /** Colar imagem no campo anexa direto (#83); texto comum segue o padrão do campo. */
  protected onDraftPaste(event: ClipboardEvent): void {
    const file = imageFileFrom(event.clipboardData);
    if (!file) return;
    event.preventDefault();
    if (this.imageMode()) {
      this.attachmentError.set(IMAGE_MODE_ATTACH_HINT);
      return;
    }
    void this.attach(file);
  }

  /** Botão de anexar: com modelo sem visão, explica em vez de abrir o seletor. */
  protected openImagePicker(): void {
    if (this.imageMode()) {
      this.attachmentError.set(IMAGE_MODE_ATTACH_HINT);
      return;
    }
    if (!this.acceptsImages()) {
      this.attachmentError.set(
        'O modelo escolhido não aceita imagens. Escolha um modelo com visão.',
      );
      return;
    }
    this.imageInput().nativeElement.click();
  }

  protected onImageSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Limpa o campo: escolher o mesmo arquivo de novo dispara outro `change`.
    input.value = '';
    if (file) void this.attach(file);
  }

  protected removeAttachment(): void {
    this.cancelAttaching();
    this.attachment.set(null);
    this.draftBox().nativeElement.focus();
  }

  /** Descarta a preparação em andamento e o erro do anexo; a imagem já anexada fica. */
  private cancelAttaching(): void {
    this.attachSeq += 1;
    this.attaching.set(false);
    this.attachmentError.set(null);
  }

  /** Uma imagem por mensagem: a nova substitui a anterior. */
  private async attach(file: File): Promise<void> {
    const seq = ++this.attachSeq;
    this.attachmentError.set(null);
    this.attaching.set(true);
    let image: ImageInput | null = null;
    let message: string | null = null;
    try {
      image = await prepareImage(file, this.imageEncoder);
    } catch (error) {
      message =
        error instanceof AttachmentError
          ? error.message
          : 'Não foi possível ler a imagem. Tente outro arquivo.';
    }
    // Uma preparação mais nova, a remoção, a troca de conversa ou o envio
    // aceito passaram na frente: esta não vale mais.
    if (seq !== this.attachSeq) return;
    this.attaching.set(false);
    if (image) this.attachment.set(image);
    else this.attachmentError.set(message);
  }

  /**
   * Envia a mensagem. O campo e o anexo saem do compositor na hora (#121) e o
   * foco fica no campo, que segue editável para a próxima mensagem; o botão
   * fica desabilitado até a resposta. Se o envio falhar ou for parado antes do
   * `start`, a mensagem volta ao campo (ver `restoreUnsent`); depois do
   * `start` ela já está gravada no servidor e nunca volta.
   */
  protected async send(): Promise<void> {
    const paused = this.pause();
    if (paused !== null) {
      this.announcePause(paused);
      return;
    }
    if (!this.canSend()) return;
    if (this.imageMode()) {
      // Ligado pelo texto e pago (#152): confirma a cobrança antes; a faísca não pede.
      if (this.imageModeSource() === 'detected' && !this.dailyFreeAvailable()) {
        // O cartão agora é deste envio: a nova tentativa que ele confirmava sai.
        this.costConfirmRetry.set(null);
        this.costConfirmOpen.set(true);
        afterNextRender(
          () => {
            this.costCancelButton()?.nativeElement.focus();
          },
          { injector: this.injector },
        );
        return;
      }
      await this.generateImage();
      return;
    }
    // Ambíguo (#152): pergunta antes, se a geração está disponível agora.
    const content = this.draft.value.trim();
    if (this.imageUnavailableReason() === null && detectImageIntent(content) === 'ambiguous') {
      await this.askImageIntent();
      return;
    }
    await this.sendText();
  }

  /**
   * Envio de texto. Com `intent` (#152), é o "Responder em texto" do cartão: o
   * prompt é o do cartão, a imagem guardada nele vai pelo servidor e o campo
   * não muda.
   */
  private async sendText(intent?: IntentPick): Promise<void> {
    const draft = intent ? '' : this.draft.value;
    const content = intent ? intent.prompt : draft.trim();
    const image = intent ? null : this.attachment();
    const modelId = this.selectedModelId();
    // Chat novo vai sem conversa: o servidor só a cria se aceitar o envio,
    // e o id chega no evento `start`.
    const conversationId = this.activeId();
    const unsent: UnsentMessage = {
      draft,
      image,
      conversationId,
      idempotencyKey: this.idempotencyKeyFor(draft, image, conversationId),
    };
    // Sem `start`, a escolha não valeu: o cartão volta; o texto do campo não muda.
    const restore = (error?: unknown) =>
      intent ? this.releaseIntent(intent, error) : this.restoreUnsent(unsent);
    this.following = true;
    this.conversationsOpen.set(false);
    this.sending.set(true);
    this.clearFeedback();
    this.pending.set({
      image: false,
      delivered: false,
      userContent: content,
      userImage: image,
      userMessageId: null,
      assistantMessageId: null,
      text: '',
      unaware: this.dailyPause() === null,
    });
    // Tudo antes do primeiro await: o campo volta à altura mínima no mesmo
    // quadro e o foco não cai no body quando o Enviar fica desabilitado.
    if (!intent) {
      this.draft.setValue('');
      this.attachment.set(null);
      this.cancelAttaching();
      this.fitDraft();
    }
    this.draftBox().nativeElement.focus();
    const controller = new AbortController();
    this.controller = controller;
    // Função, não leitura direta: o `start` chega dentro do callback, e o
    // TypeScript estreitaria `started` para sempre falso depois do await.
    let started = false;
    const hasStarted = () => started;
    try {
      await this.api.sendMessage(
        conversationId,
        // Um requestId novo a cada envio: o servidor recusa reenvio do mesmo.
        // A chave de idempotência é da mensagem, não da requisição (#123).
        {
          requestId: crypto.randomUUID(),
          idempotencyKey: unsent.idempotencyKey,
          modelId,
          content,
          ...(image === null ? {} : { images: [image] }),
          ...(intent?.intentId === undefined ? {} : { intentId: intent.intentId }),
          ...(intent?.retryOf === undefined ? {} : { retryOf: intent.retryOf }),
        },
        (event) => {
          // Só o envio atual mexe na tela: um evento atrasado de um envio
          // parado não pode prender um chat novo à conversa antiga.
          if (this.controller !== controller) return;
          if (event.type === 'start') started = true;
          this.onEvent(event);
        },
        controller.signal,
      );
      // Parar antes do `start`: o `ChatApi` termina sem erro.
      if (!hasStarted() && controller.signal.aborted) {
        this.pending.set(null);
        this.notice.set(sentences('Envio cancelado.', restore()));
      }
    } catch (error) {
      this.pending.set(null);
      const sentTo = hasStarted() ? null : alreadySentConversation(error);
      if (sentTo !== null) {
        this.openSentMessage(sentTo, conversationId);
        return;
      }
      const pause = hasStarted() ? null : servicePauseOf(error);
      if (pause !== null) {
        this.pauseService(pause, restore(error));
        return;
      }
      const message = chatErrorMessage(error, this.modelNames());
      this.error.set(hasStarted() ? message : sentences(message, restore(error)));
      // O conjunto muda quando o saldo acaba (#102): na cota diária valem só os
      // do Free, e com crédito ou recarga volta o conjunto do plano.
      if (error instanceof ApiRequestError && error.code === 'MODEL_NOT_IN_PLAN') {
        await this.loadCatalog();
      }
      await this.refreshIfFreePaused(error);
    } finally {
      this.controller = null;
      this.sending.set(false);
    }
  }

  /**
   * Gera uma imagem pela descrição (#126). O modo desliga no envio e volta
   * com a descrição se a geração falhar ou for parada antes do `start`.
   * Depois do `start` não há cancelamento remoto: Parar só para a exibição.
   */
  private async generateImage(intent?: IntentPick): Promise<void> {
    const draft = intent ? '' : this.draft.value;
    const prompt = intent ? intent.prompt : draft.trim();
    const conversationId = this.activeId();
    this.following = true;
    this.conversationsOpen.set(false);
    this.sending.set(true);
    this.clearFeedback();
    this.pending.set({
      image: true,
      delivered: false,
      userContent: prompt,
      userImage: null,
      userMessageId: null,
      assistantMessageId: null,
      text: '',
    });
    if (!intent) {
      this.setImageMode(false);
      this.draft.setValue('');
      this.fitDraft();
    }
    this.imageAnnouncement.set('Gerando imagem');
    this.draftBox().nativeElement.focus();
    const slow = setTimeout(() => {
      this.imageSlow.set(true);
    }, IMAGE_SLOW_MS);
    const controller = new AbortController();
    this.controller = controller;
    let started: string | null = null;
    // O que a tela prometeu: na pausa (#132), a API recusa em vez de cobrar.
    const announcedFree = this.dailyFreeAvailable();
    const startedIn = () => started;
    // Objeto, não `let`: o TypeScript não vê a escrita dentro do callback.
    const outcome = { delivered: false, failed: false, userMessageId: '' };
    // A geração não usa a chave de idempotência do envio de texto (#123): o
    // `requestId` já impede gerar duas vezes.
    const unsent: UnsentMessage = {
      draft,
      image: null,
      conversationId,
      idempotencyKey: crypto.randomUUID(),
    };
    // Sem `start`, a escolha do cartão não valeu (#152): ele volta.
    const restore = (error?: unknown) =>
      intent ? this.releaseIntent(intent, error) : this.restoreImagePrompt(unsent);
    try {
      await this.api.generateImage(
        conversationId,
        {
          requestId: crypto.randomUUID(),
          prompt,
          announcedFree,
          ...(intent?.intentId === undefined ? {} : { intentId: intent.intentId }),
          ...(intent?.retryOf === undefined ? {} : { retryOf: intent.retryOf }),
        },
        (event) => {
          if (this.controller !== controller) return;
          if (event.type === 'start') {
            started = event.conversationId;
            outcome.userMessageId = event.userMessageId;
          }
          if (event.type === 'error') outcome.failed = true;
          if (event.type === 'done' && event.image) {
            outcome.delivered = true;
            this.pending.update((p) => p && { ...p, delivered: true });
            this.imageDelivered(event.image.dailyFree);
          }
          this.onEvent(event);
        },
        controller.signal,
      );
      const failedIn = startedIn();
      if (outcome.failed && failedIn !== null && !controller.signal.aborted) {
        // Confirmada sem imagem (#152): a descrição está gravada, então o aviso
        // oferece seguir por ela, e o foco vai à primeira ação.
        this.failedImage.set({
          conversationId: failedIn,
          userMessageId: outcome.userMessageId,
          prompt,
        });
        afterNextRender(
          () => {
            this.failureFirstAction()?.nativeElement.focus();
          },
          { injector: this.injector },
        );
      }
      if (controller.signal.aborted) {
        if (startedIn() === null) {
          this.pending.set(null);
          this.notice.set(sentences('Geração cancelada. Nada foi cobrado.', restore()));
        } else if (!outcome.delivered) {
          this.imageStopNotice.set(true);
          // A resposta pode já ter chegado do Firestore antes do Parar terminar.
          this.settleStoppedImage(this.messages());
        }
      }
    } catch (error) {
      this.pending.set(null);
      const pause = startedIn() === null ? servicePauseOf(error) : null;
      if (pause !== null) {
        const restored = restore(error);
        // Era a grátis do dia: gerar de novo, com o custo à vista, é escolha do usuário.
        this.pauseService(
          pause,
          pause.paidBalance
            ? sentences('A imagem não foi gerada e nada foi cobrado.', restored)
            : restored,
        );
      } else if (startedIn() !== null) {
        this.error.set(chatErrorMessage(error, this.modelNames()));
      } else {
        this.errorIsAlert.set(true);
        this.error.set(sentences(imageErrorMessage(error, this.modelNames()), restore(error)));
        await this.refreshIfFreePaused(error);
      }
    } finally {
      clearTimeout(slow);
      this.imageSlow.set(false);
      this.controller = null;
      this.sending.set(false);
      // Sem `done`, sai o "Gerando imagem"; o "Imagem gerada" de uma resposta já chegada fica.
      if (!outcome.delivered && this.imageAnnouncement() === 'Gerando imagem') {
        this.imageAnnouncement.set('');
      }
    }
  }

  /**
   * Escolha que não chegou ao `start` (#152): o cartão volta a aparecer; nada
   * volta ao campo. Na nova tentativa, o aviso da falha volta com as ações,
   * menos quando a descrição já não vale (`409 MESSAGE_NOT_RETRYABLE`).
   */
  private releaseIntent(intent: IntentPick, error?: unknown): string {
    if (intent.intentId !== undefined) this.markIntent(intent.intentId, false);
    const lost = error instanceof ApiRequestError && error.code === 'MESSAGE_NOT_RETRYABLE';
    if (intent.failed && !lost) this.failedImage.set(intent.failed);
    return '';
  }

  /** Devolve a descrição (#121) e, se ela voltou, religa o modo imagem. */
  private restoreImagePrompt(unsent: UnsentMessage): string {
    const sentence = this.restoreUnsent(unsent);
    // A descrição devolvida não é um envio de texto a repetir (#123).
    this.restored = null;
    if (this.draft.value === unsent.draft) this.setImageMode(true);
    return sentence;
  }

  private imageDelivered(dailyFree: boolean): void {
    this.imageAnnouncement.set('Imagem gerada');
    if (!dailyFree) return;
    this.dailyFreeUsed.update((used) => used + 1);
    const remaining = this.dailyFreeRemaining();
    if (remaining !== null) this.freeImagesAnnouncement.set(freeImagesAnnouncement(remaining));
  }

  /**
   * Chave de idempotência do envio (#123): a do envio devolvido ao compositor,
   * se ele sai de novo intacto (mesmo texto, mesmo anexo, mesma conversa);
   * senão uma nova.
   */
  private idempotencyKeyFor(
    draft: string,
    image: ImageInput | null,
    conversationId: string | null,
  ): string {
    const restored = this.restored;
    this.restored = null;
    if (
      restored?.draft === draft &&
      restored.image === image &&
      restored.conversationId === conversationId
    ) {
      return restored.idempotencyKey;
    }
    return crypto.randomUUID();
  }

  /**
   * A mensagem já estava gravada (#123): um envio anterior caiu depois de
   * gravar e antes do `start`. Nada volta ao campo (ela está na conversa) e a
   * conversa abre, inclusive a que nasceu num chat novo. Se outra conversa já
   * está aberta, não troca nem avisa: o "nesta conversa" ficaria errado.
   */
  private openSentMessage(sentTo: string, sentFrom: string | null): void {
    if (this.activeId() !== sentFrom) return;
    this.activeId.set(sentTo);
    this.notice.set('Sua mensagem já tinha sido enviada e está nesta conversa.');
  }

  /**
   * Devolve ao compositor um envio que não chegou ao `start` (#121), só se o
   * campo está vazio, sem anexo novo (nem em preparo) e na mesma conversa:
   * nunca sobrescreve o que o usuário escreveu depois. Devolve a frase do
   * aviso, que só diz que a mensagem voltou quando ela de fato voltou.
   */
  private restoreUnsent(unsent: UnsentMessage): string {
    const { draft, image, conversationId } = unsent;
    if (this.activeId() !== conversationId) return '';
    const newText = this.draft.value !== '';
    const newImage = this.attachment() !== null || this.attaching();
    if (newText || newImage) {
      if (draft.trim() !== '') this.unsentText.set(draft);
      return newText
        ? 'Sua mensagem anterior não voltou ao campo porque você já escreveu outra.'
        : 'Sua mensagem anterior não voltou ao campo porque você já anexou outra imagem.';
    }
    // O `attachmentError` fica: pode ser de um anexo tentado durante o envio.
    this.attachment.set(image);
    this.draft.setValue(draft);
    // Depois do `setValue`, que descarta o envio devolvido anterior (#123).
    this.restored = unsent;
    this.fitDraft();
    const box = this.draftBox().nativeElement;
    if (this.focusIsFree(box)) box.focus();
    box.setSelectionRange(draft.length, draft.length);
    return 'Sua mensagem voltou para o campo.';
  }

  /**
   * O foco pode voltar ao campo: está no body, no próprio campo ou no Parar,
   * que some com o fim do envio. Quem foi para outro lugar (renomear, painel,
   * seletor) não é puxado de volta.
   */
  private focusIsFree(box: HTMLTextAreaElement): boolean {
    const active = document.activeElement;
    return (
      active === null ||
      active === document.body ||
      active === box ||
      active === this.stopButton()?.nativeElement
    );
  }

  private clearFeedback(): void {
    this.failedImage.set(null);
    // A nova tentativa à espera do cartão de cobrança é do aviso que saiu.
    if (this.costConfirmRetry() !== null) this.closeCostConfirm();
    this.error.set(null);
    this.errorIsAlert.set(false);
    this.notice.set(null);
    this.unsentText.set(null);
    this.imageStopNotice.set(false);
  }

  protected onMessagesScroll(): void {
    const log = this.messagesLog().nativeElement;
    this.following = log.scrollHeight - log.scrollTop - log.clientHeight <= FOLLOW_THRESHOLD_PX;
  }

  /** Mede o compositor flutuante para a folga do log acompanhar a altura dele. */
  private observeComposer(): void {
    if (typeof ResizeObserver === 'undefined') return;
    const form = this.composer().nativeElement;
    const observer = new ResizeObserver(() => {
      // Fora do layout (ex.: aba oculta) a medida vem zerada: mantém a última.
      if (form.offsetHeight > 0) this.composerHeight.set(form.offsetHeight);
    });
    observer.observe(form);
    this.destroyRef.onDestroy(() => {
      observer.disconnect();
    });
  }

  private fitDraft(): void {
    const box = this.draftBox().nativeElement;
    box.style.height = 'auto';
    box.style.height = `${String(box.scrollHeight)}px`;
  }

  private scrollToEnd(): void {
    const log = this.messagesLog().nativeElement;
    log.scrollTop = log.scrollHeight;
  }

  /** Entre `compositionstart` e `compositionend`: o IME está montando o texto. */
  private composing = false;

  protected setComposing(composing: boolean): void {
    this.composing = composing;
  }

  /**
   * Enter envia; Shift+Enter e a composição do IME seguem o padrão do campo.
   * No Safari, o Enter que confirma o IME chega com `isComposing` falso e
   * `keyCode` 229, por isso os três sinais contam como composição.
   */
  protected onDraftKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey) return;
    // `keyCode` é legado, mas é o único sinal do IME no Safari.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    if (event.isComposing || this.composing || event.keyCode === 229) return;
    event.preventDefault();
    void this.send();
  }

  protected stop(): void {
    this.controller?.abort();
  }

  private onEvent(event: StreamEvent): void {
    switch (event.type) {
      case 'start':
        // O compositor já foi limpo no envio; o que estiver nele agora é a
        // próxima mensagem (#121).
        this.pending.update(
          (p) =>
            p && {
              ...p,
              userMessageId: event.userMessageId,
              assistantMessageId: event.assistantMessageId,
              paidUnaware: p.unaware === true && event.pause?.paidBalance === true,
            },
        );
        if (this.activeId() === null) this.activeId.set(event.conversationId);
        // A página pode ter sido aberta antes de a franquia parar (#132).
        if (event.pause) this.showPause(event.pause);
        break;
      case 'delta':
        this.pending.update((p) => p && { ...p, text: p.text + event.text });
        break;
      case 'done': {
        const { fallback } = event;
        if (fallback) this.pending.update((p) => p && { ...p, fallback });
        if (event.emptyResponse) {
          this.notice.set('O modelo não gerou resposta; o consumo foi estornado.');
          break;
        }
        const pending = this.pending();
        const id = pending?.assistantMessageId;
        if (pending?.paidUnaware && id) this.paidReplies.update((ids) => new Set([...ids, id]));
        break;
      }
      case 'error':
        if (this.pending()?.image) {
          this.errorIsAlert.set(true);
          this.error.set(imageStreamErrorMessage(event.code, event.message, this.modelNames()));
        } else {
          this.error.set(streamErrorMessage(event.code, event.message, this.modelNames()));
        }
        break;
    }
  }

  protected startRename(conversation: ConversationSummary): void {
    this.renameTitle.setValue(conversation.title);
    this.renamingId.set(conversation.id);
    afterNextRender(
      () => {
        this.renameInput()?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }

  protected cancelRename(): void {
    this.renamingId.set(null);
  }

  protected async saveRename(): Promise<void> {
    const id = this.renamingId();
    const title = this.renameTitle.value.trim();
    if (id === null || title === '') return;
    try {
      await this.api.renameConversation(id, title);
      this.renamingId.set(null);
    } catch (error) {
      this.error.set(chatErrorMessage(error, this.modelNames()));
    }
  }

  protected askDelete(conversation: ConversationSummary): void {
    this.deleteTarget.set(conversation);
  }

  protected cancelDelete(): void {
    this.deleteTarget.set(null);
  }

  protected async confirmDelete(): Promise<void> {
    const target = this.deleteTarget();
    if (!target || this.deleting()) return;
    this.deleting.set(true);
    const panelWasOpen = this.conversationsOpen();
    try {
      await this.api.deleteConversation(target.id);
      if (this.activeId() === target.id) this.newChat();
      this.deleteTarget.set(null);
      // O botão que abriu o diálogo some com a conversa: o foco vai para um
      // alvo estável e visível em vez de cair no body. No celular, apagar a
      // conversa aberta fecha o painel (e o Novo chat junto): vai para o
      // botão Conversas, no cabeçalho.
      const closedPanel = panelWasOpen && !this.conversationsOpen();
      this.focusAfterRender(() =>
        closedPanel ? this.conversationsToggle() : this.newChatButton(),
      );
    } catch (error) {
      this.error.set(chatErrorMessage(error, this.modelNames()));
      this.deleteTarget.set(null);
      // O erro fecha o painel no celular, com o ✕ que abriu o diálogo dentro:
      // o foco vai para o botão Conversas. Sem painel aberto (desktop), o
      // diálogo devolve o foco a quem o abriu.
      if (panelWasOpen) this.focusAfterRender(() => this.conversationsToggle());
    } finally {
      this.deleting.set(false);
    }
  }

  /** Foca depois da renderização, quando o diálogo já saiu e o painel já fechou. */
  private focusAfterRender(target: () => ElementRef<HTMLElement>): void {
    afterNextRender(
      () => {
        target().nativeElement.focus();
      },
      { injector: this.injector },
    );
  }
}
