// Garanti denetimi: mesaj sonuç vaat edemez. Yatırımcı eşleşmesi bir başvurudur, söz değil.
//
// Bu kelime tabanlı bir ağdır; örtük vaatleri ("mutlaka birileriyle tanışırsınız") kaçırabilir.
// İkinci katman olarak model denetimi eklenecek.

import type { GuardResult } from "../types.ts";

const PROMISE = [
  /garanti/u,
  /taahhüt\s+ed/u,
  /söz\s+ver/u,
  /kesin(?:likle)?\s+(?:yatırım|eşleş|görüş|tanış|bul)/u,
  /yüzde\s+yüz/u,
  /%\s?100|100\s?%/u,
  /guarantee/u,
  /\bpromise/u,
  /\bassure/u,
  /will\s+definitely/u,
  /\bfor\s+sure\b/u,
];

// "Garanti değildir", "söz veremeyiz", "not guaranteed" gibi doğru uyarılar engellenmemeli.
const NEGATION =
  /değil|\byok(?:tur)?\b|verem|edem|vermiyor|etmiyor|olmaz|anlamına\s+gelmez|\bnot\b|\bno\b|n't|n’t|cannot|\bnever\b|\bwithout\b/u;

function sentences(text: string): string[] {
  return text.split(/[.!?\n]+/u).map((s) => s.trim()).filter(Boolean);
}

export function checkClaims(text: string): GuardResult {
  for (const sentence of sentences(text)) {
    // İngilizce "I" Türkçe küçültmede "ı" olur; iki küçültme de denenir.
    const variants = [sentence.toLowerCase(), sentence.toLocaleLowerCase("tr")];
    const promises = variants.some((v) => PROMISE.some((p) => p.test(v)));
    const negated = variants.some((v) => NEGATION.test(v));
    if (promises && !negated) {
      return { ok: false, rule: "no_guarantee", detail: `Vaat içeren cümle: "${sentence}"` };
    }
  }
  return { ok: true };
}
