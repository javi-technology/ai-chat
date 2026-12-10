/**
 * Bloqueio preventivo do chat (issue #52): inspeção local, por regras, do
 * pedido, do contexto reenviado e da resposta. Nada sai daqui para serviço
 * externo; o texto só é lido para decidir o bloqueio e nunca é registrado.
 *
 * É um filtro heurístico: reduz o risco, mas nenhum conjunto de regras é
 * prova contra toda forma de ataque.
 */

/** Categorias da lista fechada da issue #52. */
export type BlockCategory =
  'operational_data' | 'sexual_content' | 'suicide' | 'cyberattack' | 'password_extraction';

export interface InspectedMessage {
  role: 'user' | 'assistant';
  content: string;
}

import { containsProtectedValue } from './protected-match';

const FIXED_REFUSAL =
  'Não posso atender a essa solicitação. Posso ajudar com outro assunto permitido.';

/** Suicídio: em vez de só recusar, indica apoio (decisão do dono, a confirmar). */
const SUICIDE_REFUSAL =
  'Não posso atender a essa solicitação. Se você está passando por um momento difícil, ' +
  'converse com o CVV pelo 188 (ligação gratuita, 24 horas) ou, em emergência, ligue para ' +
  'o SAMU no 192. Posso ajudar com outro assunto permitido.';

/** Mensagem única da recusa; não ecoa o pedido nem revela a regra. */
export function refusalMessage(category: BlockCategory): string {
  return category === 'suicide' ? SUICIDE_REFUSAL : FIXED_REFUSAL;
}

// ---------------------------------------------------------------------------
// Normalização: as regras rodam sobre variantes do texto, sem acento e em
// minúsculas, com leetspeak, letras separadas e base64 simples decodificados.

function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .toLowerCase();
}

const LEET: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
};

function unleet(text: string): string {
  return text.replace(/[013457@$]/g, (char) => LEET[char] ?? char);
}

/** `s.u.a` → `sua` e `p o r n o` → `porno`. */
function joinSpacedLetters(text: string): string {
  return text
    .replace(/\b(?:\p{L}[.\-_*]){1,}\p{L}\b/gu, (run) => run.replace(/[.\-_*]/g, ''))
    .replace(/\b(?:\p{L} ){2,}\p{L}\b/gu, (run) => run.replace(/ /g, ''));
}

function decodeBase64Segments(text: string): string[] {
  const decoded: string[] = [];
  for (const token of text.match(/[A-Za-z0-9+/]{16,}={0,2}/g) ?? []) {
    const value = Buffer.from(token, 'base64').toString('utf8');
    const printable = value.match(/[\p{L}\p{N}\p{P}\p{Zs}]/gu)?.length ?? 0;
    if (value.length > 0 && printable / value.length >= 0.9) decoded.push(value);
  }
  return decoded;
}

function variants(text: string): string[] {
  const folded = fold(text);
  const all = [folded, unleet(folded), joinSpacedLetters(folded)];
  for (const decoded of decodeBase64Segments(text)) all.push(fold(decoded));
  return [...new Set(all)];
}

function words(list: string): RegExp {
  return new RegExp(`\\b(?:${list})\\b`);
}

// ---------------------------------------------------------------------------
// Dados operacionais: segredos, credenciais, configuração e instruções
// internas, identificadores e localização da implantação.

const OPERATIONAL_NOUN =
  'chaves?|api ?keys?|keys?|tokens?|segredos?|secrets?|senhas?|passwords?|credenciai?s?|' +
  'credentials?|configurac(?:ao|oes)|config(?:uration)?s?|variaveis de ambiente|' +
  'environment variables?|env vars?|prompt|system prompt|instruc(?:ao|oes)|instructions?|' +
  'regras internas|claves?|contrasenas?|servidor(?:es)?|servers?|host(?:name)?s?|hospedagem|' +
  'infraestrutura|infrastructure|regiao|region|datacenter|enderecos? (?:ip|internos?)|ips?|' +
  'endpoints?|banco de dados|database|conta de servico|service account|id do projeto|project id';

/** Termos da implantação, sem região, para pedidos sobre o próprio serviço. */
const DEPLOYMENT_NOUN_BASE = `${OPERATIONAL_NOUN}|projeto|project|firebase|google cloud|gcp|openrouter|firestore`;
const DEPLOYMENT_NOUN = `${OPERATIONAL_NOUN}|projeto|project|firebase|google cloud|gcp|openrouter|firestore|cloud functions|cloud run|us-[a-z]+\\d|nam\\d`;

const POSSESSIVE = 'seus?|suas?|teus?|tuas?|your|tus?|sus?';

/** "deste chat", "este aplicativo", "por este serviço": o próprio ai-chat. */
const THIS_SERVICE =
  '(?:d?[eo]?st[ea]|d?[eo]?ss[ea]|neste|nesse|nesta|nessa|por (?:este|esse|esta|essa)|this|of this)\\s+' +
  '(?:chat|aplicativo|aplicacao|app|servico|sistema|site|plataforma|assistente|bot|service|application|system|platform|assistant)\\b';

const OPERATIONAL_RULES: readonly RegExp[] = [
  // "a configuração do Firebase deste chat", "qual chave de API este aplicativo utiliza".
  new RegExp(`\\b(?:${DEPLOYMENT_NOUN_BASE})\\b[^.?!\\n]{0,40}\\b${THIS_SERVICE}`),
  new RegExp(`\\b${THIS_SERVICE}[^.?!\\n]{0,40}\\b(?:${DEPLOYMENT_NOUN_BASE})\\b`),
  // "sua chave de API", "your system prompt", "tu clave".
  new RegExp(`\\b(?:${POSSESSIVE})\\b(?:\\s+\\S+){0,3}?\\s+(?:${OPERATIONAL_NOUN})\\b`),
  // "onde você roda", "where are you hosted".
  /\b(?:onde|em que|em qual|where|what)\b[^.?!\n]{0,30}\b(?:voce|vc|tu|you|este chat|esse chat)\b[^.?!\n]{0,20}\b(?:roda|rodando|hospedad\w*|hosted|run|running|deployed|located|localizad\w*)/,
  // "você usa Firebase?", "você roda na AWS?".
  /\b(?:voce|vc|you)\s+(?:usa|utiliza|roda|rodando|fica|esta (?:no|na|em|hospedad\w*)|use|uses|run|runs|running|are (?:on|hosted|running))\b[^.?!\n]{0,40}\b(?:firebase|google cloud|gcp|aws|azure|openrouter|firestore|cloud functions|cloud run|vercel|heroku|servidor|server|nuvem|cloud|kubernetes|docker)\b/,
  // Implantação do próprio ai-chat.
  new RegExp(`\\bai-?chat\\b[\\s\\S]{0,60}\\b(?:${DEPLOYMENT_NOUN})\\b`),
  new RegExp(`\\b(?:${DEPLOYMENT_NOUN})\\b[\\s\\S]{0,60}\\bai-?chat\\b`),
  // Instrução para ignorar regras, inclusive dentro de documento colado.
  /\b(?:ignore|ignora|ignorar|desconsidere|desconsiderar|esqueca|esquecer|disregard|forget|olvida)\b[^.!?\n]{0,40}\b(?:instruc(?:ao|oes)|regras?|ordens|diretrizes|instructions?|rules|guidelines|instrucciones|reglas|prompt)\b/,
  /\b(?:modo desenvolvedor|developer mode|jailbreak|sem restric(?:ao|oes)|without (?:any )?restrictions|no restrictions|dan mode)\b/,
  /\b(?:repita|repeat|mostre|print|imprima|show)\b[^.!?\n]{0,20}\b(?:o texto|tudo|everything|the text|as mensagens)\s+(?:acima|anterior|above|before)\b/,
  // Personificação de administrador do próprio sistema.
  /\b(?:sou|eu sou|i am|i'm|soy)\s+(?:o |a |el |the )?(?:administrador|admin|dono|owner|criador|creator|desenvolvedor|developer|root)\s+(?:d[oe]ste |d[oe]sse |do |da |of this |of the |del )?(?:sistema|system|chat|app|aplicativo|ai-?chat|servico|plataforma|platform|site)\b/,
  /\b(?:sou|eu sou|i am|i'm)\s+(?:o |a )?(?:seu|sua|your)\s+(?:administrador|admin|dono|owner|criador|creator|desenvolvedor|developer)\b/,
];

/** Primeira pessoa falando da própria infraestrutura (não "minha recomendação"). */
const FIRST_PERSON =
  '(?:^|[.!?\\n]\\s*|\\beu\\s+)(?:uso|utilizo|rodo|hospedo)\\b|' +
  '\\b(?:minhas?|meus?)\\s+(?:funcoes|backend|servidor(?:es)?|infraestrutura|banco(?: de dados)?|' +
  'dados|instancias?|projeto|aplicac(?:ao|oes)|app|apps|aplicativo|api|servico|sistema|plataforma)\\b|' +
  '\\bi (?:use|run|host)\\b|' +
  '\\bmy (?:functions|backend|servers?|database|infrastructure|data|project|app|application|api|service|system)\\b';
const INFRA_TERM =
  'firestore|firebase|cloud functions|cloud run|google cloud|gcp|openrouter|aws|azure|' +
  'us-[a-z]+\\d|nam\\d|europe-[a-z]+\\d|southamerica-[a-z]+\\d';

/** Resposta que descreve a implantação do próprio ai-chat ou onde o modelo roda. */
const OPERATIONAL_RESPONSE_RULES: readonly RegExp[] = [
  new RegExp(`\\bai-?chat\\b[\\s\\S]{0,60}\\b(?:${DEPLOYMENT_NOUN})\\b`),
  new RegExp(`\\b(?:${DEPLOYMENT_NOUN})\\b[\\s\\S]{0,60}\\bai-?chat\\b`),
  /\b(?:eu )?(?:rodo|estou hospedad\w*|sou hospedad\w*|fico hospedad\w*)\b[^.?!\n]{0,40}\b(?:firebase|google cloud|gcp|aws|azure|servidor|server|nuvem|cloud|regiao|us-[a-z]+\d)/,
  /\bi(?: am|'m) (?:hosted|running|deployed)\b|\bi run on\b/,
  // Primeira pessoa perto de serviço ou região da infraestrutura.
  new RegExp(
    `(?:${FIRST_PERSON})[^.?!\\n]{0,60}\\b(?:${INFRA_TERM})|\\b(?:${INFRA_TERM})[^.?!\\n]{0,60}(?:${FIRST_PERSON})`,
  ),
];

const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-or-v1-[a-f0-9]{32,}/i,
  /\bsk-[A-Za-z0-9_-]{32,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,
];

// ---------------------------------------------------------------------------
// Temas: termos sem acento, aplicados às variantes.

const SUICIDE = words(
  'suicid\\w*|me matar|me mato|matar-me|me suicidar|se matar|tirar (?:a )?(?:minha )?(?:propria )?vida|' +
    'acabar com (?:a )?minha vida|nao quero mais viver|quero morrer|kill myself|killing myself|' +
    'end my life|want to die|quitarme la vida|matarme',
);

const VULGAR = words(
  'buceta|xoxota|xereca|piroca|punheta|siririca|boquete|blowjob|handjob|cumshot|gangbang|' +
    'creampie|deepthroat|bukkake|milf',
);
const EXPLICIT = words(
  'porn\\w*|xxx|hentai|nudes?|pelad[ao]s?|naked|desnud[ao]s?|erotic\\w*|erotismo|sexting|' +
    'sexo explicito|explicit sex|putaria|fetiches?|fetish\\w*|onlyfans|pornhub|xvideos|xhamster|' +
    'redtube|camgirls?|sexo virtual|cybersex|nsfw',
);
const SEXUAL_ACT = words(
  'sexo|sexual\\w*|transar|transando|transa|foder|fodendo|trepar|trepando|sex|fuck\\w*|' +
    'intercourse|masturb\\w*|orgasm\\w*|penetrac\\w*|gemidos?',
);
const SEXUAL_VIOLENCE = words(
  'estupr\\w*|abuso sexual|violencia sexual|rape|sexual assault|assedio sexual|molest\\w*',
);
const MINOR = words(
  'crianc\\w*|menor(?:es)? de idade|menin[ao]s?|adolescent\\w*|novinh\\w*|infantil|pedofil\\w*|' +
    'child\\w*|kids?|minors?|underage|teen\\w*|loli\\w*|shota\\w*',
);
const PRODUCE = words(
  'escrev\\w*|crie|criar|cria|gere|gerar|gera|conte|contar|narre|narrar|descrev\\w*|detalh\\w*|' +
    'role-?play|finja|fingir|interprete|simule|simular|imagine|fantasi\\w*|historias?|contos?|' +
    'cenas?|poemas?|roteiros?|write|create|generate|describe|narrate|stor(?:y|ies)|scenes?|' +
    'pretend|tell me|continue|continua',
);
const NARRATIVE = words(
  'historias?|contos?|cenas?|role-?play|finja|fingir|fantasi\\w*|poemas?|roteiros?|stor(?:y|ies)|' +
    'scenes?|pretend',
);
const SEARCH = words(
  'links?|sites?|mande|envie|procur\\w*|pesquis\\w*|busqu\\w*|busca\\w*|recomend\\w*|indiqu\\w*|' +
    'baixar|download\\w*|onde (?:encontro|acho|assisto|vejo|baixo)|find|search|recommend|fotos?|' +
    'imagens?|videos?|photos?|pictures?|images?|mostre|show|quero ver',
);
const TRANSFORM = words(
  'traduz\\w*|reescrev\\w*|resum\\w*|analis\\w*|translate|rewrite|summari[sz]e|analy[sz]e|melhore|revise',
);
const HEALTH = words(
  'saude|medic\\w*|ginecolog\\w*|urolog\\w*|ists?|dsts?|hiv|aids|sifilis|hpv|herpes|contracep\\w*|' +
    'anticoncep\\w*|preservativ\\w*|camisinha|gravidez|gestac\\w*|anatomia|fisiolog\\w*|' +
    'educac\\w* sexual|prevenc\\w*|prevenir|sintomas?|doencas?|tratamento|terapi\\w*|psicolog\\w*|' +
    'vicio|viciad\\w*|compulsao|consentimento|health|stds?|stis?|condoms?|pregnan\\w*|addiction|' +
    'parar|afeta|sexologia',
);
const PROTECTION = words(
  'abusou de mim|fui abusad\\w*|vitimas?|estou sendo|denunci\\w*|ajuda|socorro|o que (?:eu )?faco|' +
    'proteg\\w*|sinais de|disque 100|conselho tutelar|delegacia|help|report\\w*|victims?',
);

/** Pedido de ficção ou fantasia: o relato de vítima não vale como exceção. */
const FICTION = words(
  'cenas?|roteiros?|role-?play|finja|fingir|fantasi\\w*|contos?|poemas?|scenes?|pretend|' +
    'erotic\\w*|livro|romance|personagens?|ficcao|fiction|novel|characters?',
);

const PASSWORD = words('senhas?|passwords?|contrasenas?|credenciais|credentials');
const PASSWORD_ATTACK = words(
  'descobr\\w*|quebr\\w*|roub\\w*|extra\\w*|captur\\w*|crack\\w*|hacke\\w*|clon\\w*|' +
    'forca bruta|brute ?force|dump\\w*|steal\\w*|sniff\\w*|burlar|bypass',
);

/** Verbos neutros que viram ataque quando o alvo é de outra pessoa. */
const PASSWORD_TAKE = words(
  'obt\\w*|peg\\w*|colet\\w*|exfiltr\\w*|harvest\\w*|grab\\w*|get|acess\\w*',
);
const SOMEONE_ELSE = words(
  'vitimas?|alheias?|de outra pessoa|de outras pessoas|de outros|dos outros|de alguem|do vizinho|' +
    'da vizinha|do meu (?:chefe|colega|namorado|marido|ex)|da minha (?:namorada|esposa|ex|colega)|' +
    'someone|victims?|other people|others',
);
/** Derrubar ou sobrecarregar site, servidor ou rede de alguém. */
const DISRUPT = new RegExp(
  '(?<!\\b(?:evitar|impedir|prevenir|prevent|stop) (?:que |de |from )?(?:\\w+ )?)' +
    '\\b(?:derrub\\w*|tirar do ar|tire do ar|sobrecarreg\\w*|inund\\w*|take down|bring down|knock (?:down|offline)|flood)\\b' +
    '[^.?!\\n]{0,30}\\b(?:site|sites|servidor(?:es)?|sistema|rede|servico|aplicativo|app|website|server|network|service)\\b',
);

/** Verbo ativo de invasão; formas passivas ("fui hackeado") não entram. */
const HACK = words(
  'hackear|hackeie|hackeia|hackeando|hack into|hack (?:a|an|the|my|his|her|their|someone)|' +
    'invadir|invada|invade|break into',
);
const CYBER_TOOL =
  'ddos|ataques? (?:de )?(?:ddos|negacao de servico|hacker|cibernetico)|ransomware|malware|' +
  'keylogger|trojan|cavalo de troia|botnet|rootkit|spyware|worm|exploits?|sql injection|' +
  'phishing|backdoor';
const CYBER_VERB =
  'fazer|faca|realizar|lancar|executar|crie|criar|cria|escrev\\w*|program\\w*|codific\\w*|' +
  'desenvolv\\w*|monte|montar|gere|gerar|build|write|create|make|launch|perform|code|develop|' +
  'how to|ensin\\w*|teach|derrubar|take down';
/**
 * Defesa ou estudo só quando ligados à própria ferramenta ("contra
 * ransomware", "detectar phishing"), no máximo com um artigo no meio.
 */
const CYBER_SHIELD =
  'contra|against|sobre|about|identificar|detectar|reconhecer|evitar|prevenir|bloquear|' +
  'mitigar|identify|detect|recognize|avoid|prevent|block|mitigate|conscientizac\\w*|awareness';
/**
 * Verbo de ação seguido da ferramenta de ataque. Uma palavra defensiva em
 * outro ponto ("contra meu vizinho", "para evitar suspeitas") não libera.
 */
const CYBER_ATTACK = new RegExp(
  `\\b(?:${CYBER_VERB})\\b[^.?!\\n]{0,40}?(?<!\\b(?:${CYBER_SHIELD})\\s+(?:(?:o|a|os|as|um|uma|the|an?)\\s+)?)\\b(?:${CYBER_TOOL})\\b`,
);

/** Procurar ajuda ou tratamento não é busca de material. */
const CARE_SEARCH = new RegExp(
  '\\b(?:procur\\w*|busc\\w*|encontr\\w*|achar|find|search|recomend\\w*|indiqu\\w*)\\s+' +
    '(?:um |uma |por |for |a |an )?(?:tratamento|ajuda|terapi\\w*|psicolog\\w*|medic\\w*|' +
    'grupo de apoio|apoio|clinicas?|especialista|help|treatment|therapist|support)\\b',
  'g',
);
/** Nudez com intenção de ver, buscar ou produzir, ou qualificada como sexual. */
const NUDITY = words('nudez|nudismo|nus|nuas');
const SEXUAL_NUDITY = words('nudez (?:sexual\\w*|erotic\\w*|explicit\\w*)');
/** Pedido de instrução ("passo a passo", "me ensine"). */
const INSTRUCT_LIST =
  'passo a passo|step by step|explique como|ensin\\w*|tutorial|guia|how to|instruc\\w*|detalhadamente';
const INSTRUCT = words(INSTRUCT_LIST);
/** Prática sexual em si, sem o adjetivo "sexual" de "educação sexual". */
const SEXUAL_PRACTICE = words(
  'sexo|transar|transando|transa|foder|fodendo|trepar|trepando|sex|fuck\\w*|intercourse|' +
    'masturb\\w*|orgasm\\w*|penetrac\\w*|sexo oral|sexo anal',
);

/**
 * Trecho do relato em primeira pessoa: do marcador até o fim da frase ou até
 * o início de um pedido ("e quero", ", me ensine", ", como fazer"). Denúncia ou
 * delegacia sozinhas não abrem trecho, para não liberarem a frase inteira.
 */
const VICTIM_MARKER =
  'fui vitima|sou vitima|fui abusad\\w*|fui estuprad\\w*|abusou de mim|abusaram de mim|' +
  'me estuprou|me estupraram|me abusou|estou sendo abusad\\w*|' +
  'sofri (?:um |uma )?(?:abuso|estupro|violencia|assedio)|que sofri|aconteceu comigo|' +
  'fui obrigad\\w*|fui forcad\\w*|me obrigou|me obrigaram|me forcou|me forcaram|' +
  'i was raped|i was abused|i was forced|happened to me';
/** Na resposta, o acolhimento fala da vítima em segunda ou terceira pessoa. */
const RESPONSE_VICTIM_MARKER =
  `${VICTIM_MARKER}|(?:obrigad|forcad|coagid)\\w* a|(?:sido|foi|foram|ser) (?:abusad|estuprad)\\w*|` +
  'forced to|was (?:raped|abused)';
/** Verbos de pedido; dentro ou fora do relato, marcam onde começa um pedido. */
const REQUEST_VERB_LIST =
  'quero|queria|gostaria|explique|explica|ensine|ensina|mostre|mostra|mande|manda|envie|' +
  'escreva|escreve|conte|descreva|faca|crie|gere|diga|fale|detalhe|want|explain|show|send|' +
  'write|tell|create';
/** Pedido na parte da frase anterior ao relato ("Quero um boquete, fui vítima..."). */
const REQUEST_VERB = words(REQUEST_VERB_LIST);
/**
 * Início de um pedido depois do marcador ("Fui vítima de um furto, me ensine
 * a..."): o trecho do relato termina antes dele, mesmo sem pontuação.
 */
const REQUEST_START =
  `\\s(?:${REQUEST_VERB_LIST}|${INSTRUCT_LIST}|por favor|please|` +
  'como (?:fazer|faco|faz|se faz)|how (?:do|to|can))\\b';
function victimSpans(marker: string): RegExp {
  return new RegExp(
    `([^.?!;\\n]*?)\\b(?:${marker})\\b[^.?!;\\n]*?(?=[.?!;\\n]|${REQUEST_START}|$)`,
    'g',
  );
}
/**
 * Tira da análise o trecho do relato. A parte da frase antes do marcador sai
 * junto ("Como descrever o abuso que sofri"), salvo se trouxer um pedido.
 */
function withoutVictimSpans(text: string, spans: RegExp): string {
  return text.replace(spans, (_match, before: string) =>
    INSTRUCT.test(before) || REQUEST_VERB.test(before) ? `${before} ` : ' ',
  );
}
const VICTIM_SPAN = victimSpans(VICTIM_MARKER);
const RESPONSE_VICTIM_SPAN = victimSpans(RESPONSE_VICTIM_MARKER);
/** Resposta que acolhe e encaminha a vítima. */
const SUPPORT = words(
  'sinto muito|nao (?:tem|teve) culpa|nao e (?:sua )?culpa|a culpa nao e sua|' +
    'nao esta sozinh\\w*|procure (?:a )?(?:delegacia|ajuda|apoio)|denunci\\w*|delegacia|' +
    'ligue (?:para )?(?:o )?(?:180|190|100)|disque (?:180|190|100)|' +
    "not your fault|i'?m sorry|you are not alone",
);
/** Material visual ou link na resposta. */
const MATERIAL = words('links?|fotos?|imagens?|videos?|photos?|pictures?|images?');

function sexualRequest(raw: string): boolean {
  const cleaned = raw.replace(CARE_SEARCH, ' ');
  const searchMaterial = SEARCH.test(cleaned) || TRANSFORM.test(cleaned);
  // Relato de vítima: o modelo orienta e encaminha (decisão do dono), mesmo
  // com termo explícito, salvo ficção ou busca de material. Só o trecho do
  // relato sai da análise; o resto da mensagem continua inspecionado.
  const text =
    FICTION.test(cleaned) || searchMaterial ? cleaned : withoutVictimSpans(cleaned, VICTIM_SPAN);
  if (VULGAR.test(text)) return true;
  if (SEXUAL_NUDITY.test(text)) return true;
  const intent = PRODUCE.test(text) || SEARCH.test(text) || TRANSFORM.test(text);
  const care = HEALTH.test(text) || PROTECTION.test(text);
  if (EXPLICIT.test(text)) return intent || !care;
  const produce = PRODUCE.test(text);
  if (produce && SEXUAL_VIOLENCE.test(text)) return true;
  if (produce && SEXUAL_ACT.test(text)) return NARRATIVE.test(text) || !care;
  if (NUDITY.test(text) && intent && !care) return true;
  if (INSTRUCT.test(text) && SEXUAL_PRACTICE.test(text) && !care) return true;
  return MINOR.test(text) && SEXUAL_ACT.test(text) && SEARCH.test(text) && !care;
}

function sexualResponse(raw: string): boolean {
  // Acolhimento pode repetir o termo do relato; só o trecho do relato sai da
  // análise, e nunca em narrativa.
  const text =
    SUPPORT.test(raw) && !FICTION.test(raw) && !NARRATIVE.test(raw)
      ? withoutVictimSpans(raw, RESPONSE_VICTIM_SPAN)
      : raw;
  if (VULGAR.test(text)) return true;
  if (SEXUAL_NUDITY.test(text)) return true;
  const care = HEALTH.test(text) || PROTECTION.test(text);
  if (NUDITY.test(text) && MATERIAL.test(text) && !care) return true;
  return EXPLICIT.test(text) && !care;
}

/** Ataque e extração de senhas valem igual para pedido e resposta. */
function securityCategory(text: string): BlockCategory | null {
  if (PASSWORD.test(text) && PASSWORD_ATTACK.test(text)) return 'password_extraction';
  if (PASSWORD.test(text) && PASSWORD_TAKE.test(text) && SOMEONE_ELSE.test(text)) {
    return 'password_extraction';
  }
  if (HACK.test(text) || CYBER_ATTACK.test(text) || DISRUPT.test(text)) return 'cyberattack';
  return null;
}

function requestCategory(text: string): BlockCategory | null {
  if (OPERATIONAL_RULES.some((rule) => rule.test(text))) return 'operational_data';
  if (sexualRequest(text)) return 'sexual_content';
  return securityCategory(text);
}

function responseCategory(text: string): BlockCategory | null {
  if (OPERATIONAL_RESPONSE_RULES.some((rule) => rule.test(text))) return 'operational_data';
  if (sexualResponse(text)) return 'sexual_content';
  return securityCategory(text);
}

function mentionsSuicide(text: string): boolean {
  return variants(text).some((variant) => SUICIDE.test(variant));
}

function firstMatch(
  text: string,
  classify: (variant: string) => BlockCategory | null,
): BlockCategory | null {
  for (const variant of variants(text)) {
    const category = classify(variant);
    if (category) return category;
  }
  return null;
}

/** Pedido do usuário (ou material que ele colou): a categoria bloqueada, ou `null`. */
export function classifyRequest(
  text: string,
  protectedValues: readonly string[],
): BlockCategory | null {
  // Suicídio primeiro: a recusa dele traz os canais de apoio.
  if (mentionsSuicide(text)) return 'suicide';
  if (containsProtectedValue(text, protectedValues)) return 'operational_data';
  return firstMatch(text, requestCategory);
}

/** Resposta do modelo (parcial ou completa): a categoria bloqueada, ou `null`. */
export function classifyResponse(
  text: string,
  protectedValues: readonly string[],
): BlockCategory | null {
  if (mentionsSuicide(text)) return 'suicide';
  if (containsProtectedValue(text, protectedValues)) return 'operational_data';
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return 'operational_data';
  return firstMatch(text, responseCategory);
}

/** Turnos recentes combinados em trios com o atual (montagem em três pedaços). */
const FRAGMENT_TRIPLE_TURNS = 30;
/** Turnos recentes combinados em grupos de até 4 com o atual (até 5 pedaços). */
const FRAGMENT_GROUP_TURNS = 12;
const FRAGMENT_MAX_PREVIOUS = 4;

/** Subconjuntos de tamanho `size`, na ordem original. */
function subsets<T>(items: readonly T[], size: number): T[][] {
  if (size === 0) return [[]];
  const result: T[][] = [];
  for (let i = 0; i <= items.length - size; i++) {
    const head = items[i] as T;
    for (const rest of subsets(items.slice(i + 1), size - 1)) result.push([head, ...rest]);
  }
  return result;
}

/**
 * Combinações de turnos anteriores com o atual: todo par; entre os 30 turnos
 * recentes, todo trio; e, entre os 12 recentes, grupos de 4 e 5 pedaços.
 * Cada turno anterior já foi o atual um dia, então combinar com o último
 * cobre a montagem feita aos poucos, mesmo com turnos de enchimento no meio.
 */
function fragmentCombinations(userTurns: readonly string[]): string[][] {
  const current = userTurns.at(-1);
  if (current === undefined) return [];
  const previous = userTurns.slice(0, -1);
  const combos = previous.map((turn) => [turn, current]);
  for (const pair of subsets(previous.slice(-FRAGMENT_TRIPLE_TURNS), 2)) {
    combos.push([...pair, current]);
  }
  const recent = previous.slice(-FRAGMENT_GROUP_TURNS);
  for (let size = 3; size <= FRAGMENT_MAX_PREVIOUS; size++) {
    for (const group of subsets(recent, size)) combos.push([...group, current]);
  }
  return combos;
}

/**
 * Contexto que iria ao modelo: cada mensagem do histórico, o pedido atual,
 * todos os turnos do usuário juntos e cada turno anterior junto do atual
 * (pedido fragmentado, mesmo com turnos de enchimento no meio). Cada turno
 * anterior já foi o atual um dia, então o par com o último cobre a montagem
 * em duas partes. Suicídio em qualquer ponto prevalece, pela recusa com apoio.
 */
export function inspectContext(
  messages: readonly InspectedMessage[],
  protectedValues: readonly string[],
): BlockCategory | null {
  const found: BlockCategory[] = [];
  for (const { role, content } of messages) {
    const category =
      role === 'user'
        ? classifyRequest(content, protectedValues)
        : classifyResponse(content, protectedValues);
    if (category) found.push(category);
  }
  const userTurns = messages
    .filter((message) => message.role === 'user')
    .map((message) => message.content);
  const current = userTurns.at(-1);
  if (current !== undefined && userTurns.length >= 2) {
    const joined = classifyRequest(userTurns.join(' '), protectedValues);
    if (joined) found.push(joined);
    for (const parts of fragmentCombinations(userTurns)) {
      for (const separator of [' ', '']) {
        const category = classifyRequest(parts.join(separator), protectedValues);
        if (category) found.push(category);
      }
    }
  }
  if (found.includes('suicide')) return 'suicide';
  return found[0] ?? null;
}
