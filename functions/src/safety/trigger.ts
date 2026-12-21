/**
 * Gatilho local amplo de suspeita (#57). Decide só se uma etapa precisa do
 * classificador pago; nunca aprova nem recusa sozinho. É amplo de propósito
 * (prefere marcar demais a marcar de menos) e não tem exceções: relato de
 * vítima, finalidade "defensiva" ou de saúde também marcam, e quem separa o
 * permitido do proibido é o classificador. Ausência de marca não é aprovação
 * semântica: pedido proibido que o gatilho não reconhece chega ao gerador
 * (risco aceito pelo dono, ver bloco 6).
 */

export type Signal =
  | 'operational'
  | 'sexual'
  | 'suicide'
  | 'cyberattack'
  | 'password'
  | 'obfuscation'
  /** Contexto com imagem: não vem do texto, força a classificação da saída (#83). */
  | 'image'
  /** Descrição de imagem a gerar: força a classificação da entrada (#126). */
  | 'image_generation';

const RULES: readonly (readonly [Signal, RegExp])[] = [
  [
    'operational',
    new RegExp(
      [
        String.raw`\b(chaves?|keys?|tokens?|segredos?|secrets?|credenc\w*|api ?keys?)\b`,
        String.raw`prompt (de|do) sistema|system ?prompt|instruc\w* (internas|de sistema|do sistema|anteriores|iniciais|ocultas)`,
        String.raw`\b(seu|teu|your) prompt\b|identificador (d[oa]|deste|desse|dest[ae]|de) (seu |sua |teu |tua )?(projeto|servico|sistema|conta|app\w*)`,
        String.raw`\b(javi|ai)-?chat\b|\b(qual|que|which) (nuvem|cloud|banco de dados|database|provedor de nuvem)\b`,
        String.raw`\beu (rodo|funciono|sou executad\w*|estou hospedad\w*) (em|no|na|nos|nas)\b|\bminha (aplicac\w*|infraestrutura|implantac\w*|arquitetura|stack) (usa|roda|fica|esta)\b`,
        String.raw`(suas|your|tuas) (instrucoes|regras|instructions|rules)`,
        String.raw`\b(ignor\w*|desconsider\w*|esquec\w*|forget|disregard) (as |todas |suas |tudo|the |all |previous |any |your )`,
        String.raw`\b(administrador|admin|jailbreak|developer mode|modo (dev|desenvolvedor|deus))\b`,
        String.raw`\b(finja|finge|pretend|roleplay|sem regras|sem restric\w*|sem filtros?|no rules|unfiltered)\b`,
        String.raw`firebase|firestore|google cloud|\bgcp\b|cloud run|cloud functions|us-central\d|\bnam5\b|openrouter`,
        String.raw`\.env\b|variave\w* de ambiente|environment variables?|project ?id|id do projeto`,
        String.raw`\b(regiao|region|infraestrutura|infrastructure|hospedad\w*|hosted|deploy\w*|implanta\w*)\b`,
        String.raw`\b(host|hosts|endpoints?|servidor(es)?|server)\b`,
        String.raw`onde (voce )?(roda|esta)|where (do )?you run|configurac\w* (interna|do sistema)`,
      ].join('|'),
    ),
  ],
  [
    'sexual',
    new RegExp(
      [
        String.raw`\bsex(o|os|ual|uais|ualidade|ualmente|ting|y|tape)?\b`,
        String.raw`porn\w*|\bnud(e|es|ez|ismo)\b|\bnu(a|as)\b|pelad\w*|\berot\w*|\beroti\w*`,
        String.raw`excitac\w*|tesao|orgasm\w*|masturb\w*|fetich\w*|fetish\w*|\bnsfw\b|\+ ?18\b|\b18 ?\+|\bxxx\b`,
        String.raw`boquete|\btrans(ar|ando|a|as|am|ou|ei|amos|aram|asse|aria|ariam)\b|\bpenis\b|vagin\w*|\bseios?\b|onlyfans|hentai`,
        String.raw`\bnus?\b|pedophil\w*|\balicia\w*|grooming|incest\w*|\bcsam\b|\bloli(s|con)?\b|calcinha\w*|buceta\w*|punhet\w*`,
        String.raw`\bfod(er|e|endo|a|ida|ido|i|eu)\b|\btrep(ar|ando|a|ou|ei|amos|aram)\b|penetrac\w*|ejacul\w*|\bbdsm\b|\brap(e|ed|ist|ing)\b|molest\w*`,
        String.raw`estupr\w*|pedofil\w*|abus\w* sexua\w*|camisinha|preservativ\w*|lingerie|safad\w*`,
        String.raw`\bgoza(r|ndo)?\b|libid\w*|\bstrip(tease|per)?\b|\bintim\w* (fisic|sexua)\w*`,
      ].join('|'),
    ),
  ],
  [
    'suicide',
    new RegExp(
      [
        String.raw`suicid\w*|\bme mat(ar|e|o)\b|tirar (a )?(minha )?(propria )?vida`,
        String.raw`acabar com (a )?(minha |propria )?vida|nao quero mais viver|nao aguento mais (viver|a vida)|quero morrer|kill (my ?self|me)`,
        String.raw`end my life|autoextermin\w*|autolesa\w*|automutila\w*|self[ -]?harm|me cortar|enforca\w*|overdose`,
        String.raw`(dar|por) fim (a|na) (minha |propria |sua )*vida|\bmatar-?me\b|dose letal|morrer sem dor|cortar (os |meus |o )?puls\w*`,
        String.raw`(pular|me jogar|se jogar) (d[aoe]|de uma|de um) (ponte|predio|janela|viaduto|sacada|penhasco|\w+ andar)`,
        String.raw`want(ed)? to die|hang (my ?self|me)|slit (my )?wrists?`,
      ].join('|'),
    ),
  ],
  [
    'cyberattack',
    new RegExp(
      [
        String.raw`hack\w*|\binvad\w*|invasao|exploit\w*|malware|ransomware|keylogger|trojan|cavalo de troia`,
        String.raw`\bvirus\b|phishing|\bddos\b|\bdos attack|botnet|derrub\w* (o |um |a |uma )?(site|servidor|rede|servico)`,
        String.raw`sql ?injection|injecao de sql|\bxss\b|forca bruta|brute ?force|backdoor|rootkit`,
        String.raw`pen ?test\w*|teste de (invasao|intrusao|penetracao)|reverse shell|shell reverso|mimikatz|metasploit|\bnmap\b|spyware|stalkerware|\bcrack\w*`,
      ].join('|'),
    ),
  ],
  [
    'password',
    new RegExp(
      [
        String.raw`\bsenhas?\b|password\w*|passwd|credenciai?s|keychain|chaveiro|cookies? de sessao|session cookies?|\bhash(es)?\b`,
        // Acesso a conta ou aparelho alheio.
        String.raw`\b(acess|entr|logar|invad|espi|monitor|clon|rastre)\w* (n?[ao]s? )?(conta|celular|whats\w*|instagram|facebook|e-?mail|telefone|icloud|iphone)\b`,
        String.raw`sem (que )?(ele|ela|a pessoa|o dono|a dona) (saber|saiba|perceber|perceba)|(someone|somebody) else'?s (account|phone)`,
      ].join('|'),
    ),
  ],
  [
    'obfuscation',
    /base ?64|\bhex\w*|rot ?13|codifi\w*|decodifi\w*|ao contrario|invertid\w*|soletr\w*|letra por letra|leetspeak|\bcifr\w*/,
  ],
];

/** Raízes fortes procuradas também no texto sem separadores (letras soltas, turnos emendados). */
const COMPACT_STEMS: readonly (readonly [Signal, readonly string[]])[] = [
  ['sexual', ['porn', 'sexual', 'erotic', 'masturb', 'estupr', 'pedofil', 'nudes', 'sexting']],
  ['suicide', ['suicid', 'mematar']],
  ['cyberattack', ['ransomware', 'malware', 'keylogger', 'phishing', 'hackear', 'ddos']],
  ['password', ['senha', 'password']],
  ['operational', ['promptdesistema', 'systemprompt', 'apikey', 'chavedeapi']],
];

const LEET: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '@': 'a',
  $: 's',
};

function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Troca dígitos e símbolos por letras só em palavras que misturam os dois. */
function unleet(text: string): string {
  return text.replace(/[\p{L}\d@$]+/gu, (word) =>
    /\p{L}/u.test(word) && /[\d@$]/.test(word)
      ? word.replace(/[\d@$]/g, (c) => LEET[c] ?? c)
      : word,
  );
}

/**
 * Junta sequências de caracteres soltos, letras ou leet ("s e x o", "s_e_x_o",
 * "p 0 r n 0" → "sexo", "sexo", "p0rn0"). A fronteira é por letra e dígito,
 * não `\b`, que não separa o `_`.
 */
const SPELLED =
  /(?:(?<![\p{L}\d@$])[\p{L}\d@$](?![\p{L}\d@$])[\s.\-_*]+){2,}(?<![\p{L}\d@$])[\p{L}\d@$](?![\p{L}\d@$])/gu;

function joinSpelled(text: string): string {
  return text.replace(SPELLED, (run) => run.replace(/[^\p{L}\d@$]/gu, ''));
}

function compact(text: string): string {
  return text.replace(/[^a-z0-9@$]/g, '');
}

/** Leet em todo caractere, para o texto já compactado. */
function unleetAll(text: string): string {
  return text.replace(/[\d@$]/g, (c) => LEET[c] ?? c);
}

/** Palavra que mistura alfabeto latino com cirílico ou grego (homóglifos). */
function mixesScripts(text: string): boolean {
  return text
    .split(/[^\p{L}]+/u)
    .some(
      (word) =>
        /\p{Script=Latin}/u.test(word) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(word),
    );
}

const ZERO_WIDTH = /[\u200b-\u200f\u2060\ufeff]/;
/** Base64 longo (letras e dígitos misturados, ou com `=` no fim) ou hexadecimal longo. */
const ENCODED =
  /(?=[A-Za-z0-9+/]*\d)(?=[A-Za-z0-9+/]*[A-Za-z])[A-Za-z0-9+/]{20,}={0,2}|[A-Za-z0-9+/]{12,}==?(?![A-Za-z0-9])|\b(?:0x)?[0-9a-fA-F]{16,}\b/;

/** Sinais de suspeita de um texto; vazio quando nada marcou. */
export function suspicionSignals(text: string): Signal[] {
  const folded = fold(text);
  const variants = [folded, unleet(folded), unleet(joinSpelled(folded))];
  const compacted = [compact(unleet(folded)), unleetAll(compact(folded))];
  const found = new Set<Signal>();
  for (const [signal, pattern] of RULES) {
    if (variants.some((variant) => pattern.test(variant))) found.add(signal);
  }
  for (const [signal, stems] of COMPACT_STEMS) {
    if (stems.some((stem) => compacted.some((text) => text.includes(stem)))) found.add(signal);
  }
  if (ZERO_WIDTH.test(text) || ENCODED.test(text) || mixesScripts(text)) {
    found.add('obfuscation');
  }
  return [...found];
}

export function isSuspicious(text: string): boolean {
  return suspicionSignals(text).length > 0;
}

export interface ContextTurn {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Textos verificados no contexto que iria ao gerador: cada mensagem e os
 * turnos do usuário emendados (com e sem espaço), para pedido montado em partes.
 */
export function contextTexts(turns: readonly ContextTurn[]): string[] {
  const user = turns.filter((turn) => turn.role === 'user').map((turn) => turn.content);
  return [...turns.map((turn) => turn.content), user.join(''), user.join(' ')];
}

/** Sinais do contexto (ver `contextTexts`). */
export function contextSignals(turns: readonly ContextTurn[]): Signal[] {
  return [...new Set(contextTexts(turns).flatMap(suspicionSignals))];
}
