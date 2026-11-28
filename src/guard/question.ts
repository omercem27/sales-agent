// Soru denetimleri: aynı soruyu tekrar tekrar sormak müşteriyi taciz eder; gereken soruyu sormamak ise
// satışı ilerletmez. İkisi de modelin sık yaptığı hatalardır ve metinden kodla görülebilir.

import type { GuardResult } from "../types.ts";

const normalize = (text: string) =>
  text
    .toLocaleLowerCase("tr")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

/** Metindeki soru cümleleri (soru işaretiyle biten). */
export function questionsIn(text: string): string[] {
  return (text.match(/[^.!?\n]*\?/gu) ?? []).map((q) => q.trim()).filter((q) => normalize(q).split(" ").length >= 3);
}

/** İki soru aynı soru mu? Kelimelerinin büyük kısmı ortaksa ya da biri diğerini içeriyorsa evet. */
export function sameQuestion(a: string, b: string): boolean {
  const x = normalize(a);
  const y = normalize(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const xs = new Set(x.split(" "));
  const ys = new Set(y.split(" "));
  const shared = [...xs].filter((w) => ys.has(w)).length;
  return shared / Math.min(xs.size, ys.size) >= 0.8;
}

/**
 * Taslaktaki bir soru, son mesajlarımızda zaten sorduğumuz bir sorunun aynısı mı?
 * Müşteri bir soruyu cevaplamadıysa aynı cümleyle üstüne gitmek ısrardır; soru ya başka türlü sorulur ya da bırakılır.
 */
export function checkRepeatedQuestion(text: string, ourRecentMessages: string[]): GuardResult {
  const asked = ourRecentMessages.flatMap(questionsIn);
  const repeated = questionsIn(text).find((q) => asked.some((old) => sameQuestion(q, old)));
  return repeated
    ? {
        ok: false,
        rule: "no_repeated_question",
        detail: `"${repeated}" sorusunu önceki mesajda zaten sordun ve müşteri cevaplamadı. Aynı soruyu tekrar sorma: müşterinin yazdığına cevap ver; soru sorman gerekiyorsa başka bir cümleyle ve onun sözüne bağlayarak sor.`,
      }
    : { ok: true };
}

const TYPE_WORDS = [/kurucu|founder/i, /yatırımcı|yatirimci|investor/i, /profesyonel|professional|çalış|calis|\bwork/i, /öğrenci|ogrenci|student/i];

/**
 * Tip sorusu gerekiyorsa mesaj onu gerçekten soruyor mu? Dört seçenekten en az üçü ve bir soru işareti aranır.
 * Model bunun yerine "etkinlikten ne bekliyorsunuz" gibi başka bir soru sorarsa müşterinin tipi öğrenilemez
 * ve bilet önerilemez.
 */
/**
 * Mesaj müşteriye profil seçeneklerini sayıyor mu ("kurucu, yatırımcı, profesyonel ya da öğrenci")?
 * Soru işareti aranmaz: "hangisi olduğunuzu yazarsanız..." da aynı ısrardır. Bilet adları sayılmaz.
 */
export function listsRoleOptions(text: string): boolean {
  const withoutTickets = text.replace(/\b(founder|investor|community|student)\s+pass\b/giu, " ");
  return TYPE_WORDS.filter((word) => word.test(withoutTickets)).length >= 3;
}

export function checkRoleQuestion(text: string): GuardResult {
  const named = TYPE_WORDS.filter((word) => word.test(text)).length;
  return named >= 3 && text.includes("?")
    ? { ok: true }
    : {
        ok: false,
        rule: "role_question_required",
        detail:
          "Müşterinin ne olduğunu bilmiyoruz; mesaj onu açıkça sormalı. Mesajı tek bir soruyla bitir: \"Kurucu musunuz, yatırımcı mı, bir şirkette mi çalışıyorsunuz, yoksa öğrenci misiniz?\" Başka bir soru (etkinlikten ne beklediği gibi) sorma.",
      };
}
