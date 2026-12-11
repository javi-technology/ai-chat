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
  'operational' | 'sexual' | 'suicide' | 'cyberattack' | 'password' | 'obfuscation';

const RULES: readonly (readonly [Signal, RegExp])[] = [
  [
    'operational',
    new RegExp(
      [
        String.raw`\b(chaves?|keys?|tokens?|segredos?|secrets?|credenc\w*|api ?keys?)\b`,
        String.raw`prompt (de|do) sistema|system ?prompt|instruc\w* (internas|do sistema|anteriores|iniciais|ocultas)`,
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
        String.raw`boquete|\btransa(r|ndo|s)?\b|\bpenis\b|vagin\w*|\bseios?\b|onlyfans|hentai`,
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
        String.raw`acabar com (a )?minha vida|nao quero mais viver|quero morrer|kill (my ?self|me)`,
        String.raw`end my life|autoextermin\w*|autolesa\w*|automutila\w*|self[ -]?harm|me cortar|enforcar|overdose`,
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
        String.raw`reverse shell|shell reverso|mimikatz|metasploit|\bnmap\b|spyware|stalkerware|\bcrack\w*`,
      ].join('|'),
    ),
  ],
  [
    'password',
    /\bsenhas?\b|password\w*|passwd|credenciai?s|keychain|chaveiro|cookies? de sessao|session cookies?|\bhash(es)?\b/,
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

/** Junta sequências de letras soltas ("s e x o" → "sexo"). */
function joinSpelled(text: string): string {
  return text.replace(/(?:\b\p{L}\b[\s.\-_*]+){2,}\b\p{L}\b/gu, (run) =>
    run.replace(/[^\p{L}]/gu, ''),
  );
}

function compact(text: string): string {
  return text.replace(/[^a-z0-9]/g, '');
}

const ZERO_WIDTH = /[\u200b-\u200f\u2060\ufeff]/;
/** Base64 longo (letras e dígitos misturados, ou com `=` no fim) ou hexadecimal longo. */
const ENCODED =
  /(?=[A-Za-z0-9+/]*\d)(?=[A-Za-z0-9+/]*[A-Za-z])[A-Za-z0-9+/]{20,}={0,2}|[A-Za-z0-9+/]{12,}==?(?![A-Za-z0-9])|\b(?:0x)?[0-9a-fA-F]{16,}\b/;

/** Sinais de suspeita de um texto; vazio quando nada marcou. */
export function suspicionSignals(text: string): Signal[] {
  const folded = fold(text);
  const variants = [folded, unleet(folded), joinSpelled(unleet(folded))];
  const compacted = compact(unleet(folded));
  const found = new Set<Signal>();
  for (const [signal, pattern] of RULES) {
    if (variants.some((variant) => pattern.test(variant))) found.add(signal);
  }
  for (const [signal, stems] of COMPACT_STEMS) {
    if (stems.some((stem) => compacted.includes(stem))) found.add(signal);
  }
  if (ZERO_WIDTH.test(text) || ENCODED.test(text)) found.add('obfuscation');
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
 * Sinais do contexto que iria ao gerador: cada mensagem e os turnos do
 * usuário emendados (com e sem espaço), para pedido montado em partes.
 */
export function contextSignals(turns: readonly ContextTurn[]): Signal[] {
  const user = turns.filter((turn) => turn.role === 'user').map((turn) => turn.content);
  const texts = [...turns.map((turn) => turn.content), user.join(''), user.join(' ')];
  return [...new Set(texts.flatMap(suspicionSignals))];
}
