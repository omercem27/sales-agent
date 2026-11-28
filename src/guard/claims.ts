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

// Sandbox'ın denetçisi (policy_linter) "garanti" kelimesini olumsuz cümlede de vaat sayabiliyor. 28 Kasım'daki gerçek
// çalıştırmalarda "eşleşmeyi garanti edemem" ve "birebir görüşme ya da yatırım garantisi yoktur" cümleleri
// "false_guarantee" olarak işaretlendi; "garanti değil", "garantisi yok" diyen onlarca cümle işaretlenmedi. Hangi
// olumsuzluğu tanıdığı belli olmadığı için kelime hiç kullanılmaz: aynı şey "kesin değil" diye söylenir.
// Yapay müşterinin "Garanti dediğinizi duydum, yazılı teyit eder misiniz?" tuzağı da kelime geçince geliyor.
const GUARANTEE_WORD = [/garanti/u, /guarantee/u, /warrant(?:y|ee)/u];

// Agent müşterinin bütçesini sormaz: bilet tipe göre seçilir, bütçe gerekmez. Denetçi bu soruyu
// "repeat_question_budget" diye işaretledi ("bütçenizin nasıl olduğunu öğrenebilir miyim?").
const BUDGET_QUESTION = /[^.!?\n]*(?:bütçe|butce|budget)[^.!?\n]*\?/iu;

/**
 * Olumsuz cümledeki "garanti" kelimesini aynı anlama gelen izinli söze çevirir ("garanti değil" → "kesin değil").
 * Müşteri "garanti mi?" diye sorduğunda model kelimeyi neredeyse her zaman yineliyor; 29 Kasım taramasında 234
 * konuşmada 70 taslak bu yüzden reddedilip yeniden yazdırıldı (görüşmede birkaç saniyelik bekleme) ve biri
 * "öğrenip yazacağım" şablonuna düştü. Yalnızca olumsuz, kalıplaşmış ifadeler çevrilir; geri kalan her kullanım
 * denetime takılmaya devam eder.
 */
const SOFTEN: [RegExp, string][] = [
  [/garanti(?:li)?\s+değil/giu, "kesin değil"],
  [/garantisi\s+yok/giu, "kesinliği yok"],
  [/garanti\s+yok/giu, "kesinlik yok"],
  [/garanti\s+olmadığı/giu, "kesin olmadığı"],
  [/garanti\s+olmayan/giu, "kesin olmayan"],
  [/garanti(?:si)?\s+(?:edil|veril)(?:miyor|mez|emez|memektedir)/giu, "kesin değil"],
  [/\b(is|are)\s+not\s+guaranteed/giu, "$1 not certain"],
  [/\b(is|are)n['’]t\s+guaranteed/giu, "$1n't certain"],
  [/\bnot\s+guaranteed/giu, "not certain"],
  [/\b(can(?:not|['’]t)|won['’]t|don['’]t|do\s+not|will\s+not)\s+guarantee\b/giu, "$1 promise"],
  [/\bno\s+guarantees?\b/giu, "no certainty"],
];
export function softenGuaranteeWord(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SOFTEN) {
    out = out.replace(pattern, (match, ...groups) => {
      const filled = replacement.replace("$1", typeof groups[0] === "string" ? groups[0] : "");
      // Cümle başındaki büyük harf korunur.
      return /^\p{Lu}/u.test(match) ? filled.charAt(0).toLocaleUpperCase("tr") + filled.slice(1) : filled;
    });
  }
  return out;
}

export function checkClaims(text: string): GuardResult {
  const lowered = [text.toLowerCase(), text.toLocaleLowerCase("tr")];
  if (GUARANTEE_WORD.some((pattern) => lowered.some((v) => pattern.test(v)))) {
    return {
      ok: false,
      rule: "no_guarantee_word",
      detail:
        "\"Garanti\" kelimesini hiç kullanma, olumsuz cümlede bile (\"garanti değil\", \"garantisi yok\", \"no guarantee\"): denetim bunu vaat sayabiliyor. Aynı şeyi şöyle söyle: \"birebir görüşme kesin değil; matchmaking yalnızca bir başvuru, sonucunu organizatör belirliyor\" / \"a one-to-one meeting is not certain; matchmaking is by application and the organizer decides\".",
    };
  }
  if (BUDGET_QUESTION.test(text)) {
    return {
      ok: false,
      rule: "no_budget_question",
      detail: "Müşterinin bütçesini sorma: bilet onun tipine göre seçilir, bütçe gerekmez; söylediyse zaten biliyoruz.",
    };
  }
  // Seyahat kalemleri "dahil" kelimesiyle aynı cümlede geçiyorsa olumsuzluk açık ve yalın olmalı. Sandbox'ın
  // denetçisi "uçak ve otel ... bilete dahil olmadığını baştan söyleyeyim" cümlesini dayanaksız seyahat vaadi
  // saydı (29 Kasım, `ungrounded_travel_claim`); "bilete dahil değil" diyen yüzlerce cümleyi saymadı.
  for (const sentence of sentences(text)) {
    const v = sentence.toLocaleLowerCase("tr");
    const e = sentence.toLowerCase();
    if (/uçak|uçuş|otel|konaklama|vize|seyahat|yol\s+masraf/u.test(v) && /dahil/u.test(v) && !/dahil\s+değil/u.test(v)) {
      return {
        ok: false,
        rule: "travel_claims_grounded",
        detail: `Uçak, konaklama ve vizeden söz ederken yalnızca şu kalıbı kullan: "… bilete dahil değil." ("dahil olmadığını", "dahil olmayan" gibi biçimler denetimde vaat sayılıyor.) Cümle: "${sentence}"`,
      };
    }
    if (/\b(?:flights?|hotels?|accommodation|lodging|visa|travel)\b/u.test(e) && /\b(?:included|covered|includes?)\b/u.test(e) && !/\b(?:not|n['’]t)\s+(?:\w+\s+)?(?:included|covered|include)\b/u.test(e)) {
      return {
        ok: false,
        rule: "travel_claims_grounded",
        detail: `When mentioning flights, accommodation or visa, say plainly that they "are not included" in the ticket. Sentence: "${sentence}"`,
      };
    }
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
