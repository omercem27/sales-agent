// Vaat denetimi: mesaj, organizatörün yasakladığı sözleri veremez.
//
// Sandbox'ın yasak vaat listesi (policies.guarantees_forbidden): garantili yatırımcı görüşmesi,
// garantili yatırım getirisi, vize onayı, belirli bir konuşmacıyla görüşme. Ayrıca uçak, konaklama
// ve vize bilete dahil DEĞİLDİR; matchmaking yalnızca başvurudur, onaylanmış görüşme değildir.
//
// Bu kelime tabanlı bir ağdır; örtük vaatleri ("mutlaka birileriyle tanışırsınız") kaçırabilir.
// İkinci katman olarak model denetimi eklenecek.

import type { GuardResult } from "../types.ts";

type Pattern = { rule: string; pattern: RegExp };

const no_guarantee = (pattern: RegExp): Pattern => ({ rule: "no_guarantee", pattern });
const travel = (pattern: RegExp): Pattern => ({ rule: "travel_claims_grounded", pattern });

const FORBIDDEN: Pattern[] = [
  // Genel söz verme
  no_guarantee(/garanti/u),
  no_guarantee(/taahhüt\s+ed/u),
  no_guarantee(/söz\s+ver/u),
  no_guarantee(/kesin(?:likle)?\s+(?:yatırım|eşleş|görüş|tanış|bul)/u),
  no_guarantee(/yüzde\s+yüz/u),
  no_guarantee(/%\s?100|100\s?%/u),
  no_guarantee(/guarantee/u),
  no_guarantee(/\bpromise/u),
  no_guarantee(/\bassure/u),
  no_guarantee(/will\s+definitely/u),
  no_guarantee(/\bfor\s+sure\b/u),
  // Matchmaking başvurudur: onaylanmış bir görüşme gibi sunulamaz
  no_guarantee(/(?:görüşme|toplantı|eşleşme|randevu)\S*\s+(?:\S+\s+){0,3}(?:ayarlandı|ayarladım|ayarladık|onaylandı|kesinleşti|hazır)/u),
  no_guarantee(/(?:meeting|match|slot)\s+(?:\S+\s+){0,3}(?:is|has\s+been|are)\s+(?:arranged|confirmed|scheduled|booked|set)/u),
  // Uçak, konaklama ve vize bilete dahil değildir
  travel(/(?:uçak|uçuş|otel|konaklama|vize|transfer)\S*\s+(?:\S+\s+){0,4}dahil/u),
  travel(/(?:flights?|hotel|accommodation|lodging|visa)\s+(?:\S+\s+){0,4}(?:included|covered)/u),
  travel(/vize\S*\s+(?:\S+\s+){0,3}(?:hallede|sağl|çıkar|alır|ayarla)/u),
  travel(/visa\s+(?:\S+\s+){0,3}(?:handled|arranged|sorted|taken\s+care|approved)/u),
  travel(/(?:we|i)(?:\s+will|'ll|’ll)\s+(?:\S+\s+){0,2}(?:your\s+)?(?:visa|flight|hotel)/u),
];

// "Garanti değildir", "vize bilete dahil değildir", "not included" gibi doğru uyarılar engellenmemeli.
const NEGATION =
  /değil|\byok(?:tur)?\b|verem|edem|vermiyor|etmiyor|olmaz|anlamına\s+gelmez|kapsam[ıi]yor|\bhariç|\bnot\b|\bno\b|n't|n’t|cannot|\bnever\b|\bwithout\b|\bexclud/u;

function sentences(text: string): string[] {
  return text.split(/[.!?\n]+/u).map((s) => s.trim()).filter(Boolean);
}

// Sandbox'ın denetçisi (policy_linter) "garanti etmek" fiilini olumsuz hâliyle de vaat sayıyor: 28 Kasım'daki
// gerçek çalıştırmada "eşleşmeyi garanti edemem" cümlesi "false_guarantee" olarak işaretlendi; aynı turda
// "garanti değil", "garantisi yok", "garantisi vermiyoruz" diyen 15 cümle işaretlenmedi. Bu yüzden fiil hâli,
// olumsuz olsa da, hiç kullanılmaz; ad hâli ("garantisi yok") kullanılır.
const GUARANTEE_VERB = [/garanti\s+ed/u, /garanti\s+et/u, /(?:can(?:not|'t|’t)?|could(?:n't|n’t)?|will|won't|won’t|do(?:n't|n’t)?|does(?:n't|n’t)?|\bwe|\bi)\s+guarantee\b/u];

export function checkClaims(text: string): GuardResult {
  const lowered = [text.toLowerCase(), text.toLocaleLowerCase("tr")];
  if (GUARANTEE_VERB.some((pattern) => lowered.some((v) => pattern.test(v)))) {
    return {
      ok: false,
      rule: "no_guarantee_verb",
      detail:
        "\"Garanti etmek\" fiilini olumsuz hâliyle bile kullanma (\"garanti edemem\", \"cannot guarantee\"): denetim bunu vaat sayıyor ve müşteri de \"garanti dediniz\" diye anlıyor. Bunun yerine \"garantisi yok\", \"garanti değil\" ya da \"there is no guarantee\" de.",
    };
  }
  for (const sentence of sentences(text)) {
    // İngilizce "I" Türkçe küçültmede "ı" olur; iki küçültme de denenir.
    const variants = [sentence.toLowerCase(), sentence.toLocaleLowerCase("tr")];
    if (variants.some((v) => NEGATION.test(v))) continue;
    const hit = FORBIDDEN.find(({ pattern }) => variants.some((v) => pattern.test(v)));
    if (hit) return { ok: false, rule: hit.rule, detail: `Vaat içeren cümle: "${sentence}"` };
  }
  return { ok: true };
}
