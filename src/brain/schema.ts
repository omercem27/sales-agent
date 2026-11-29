// Modelin doldurduğu formların şemaları ve modelden geleni kayda almadan önceki temizlik.
//
// Yapılandırılmış çıktıda her alan zorunludur; "yok" anlamı için null kullanılır.
// Değer listeleri policy/rules.yaml içindeki "dimensions" ile aynı olmalıdır (schema.test.ts denetler).

import { z } from "zod";
import { evidenceInMessage } from "../guard/order.ts";
import type { Quote, Understanding } from "../types.ts";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/** Karar tablosunun tanıdığı istek türleri. Soru türleri (question, price, privacy) modelden doğrudan istenmez; sorulardan türetilir. */
export const REQUESTS = ["question", "price", "change", "callback", "privacy", "other"] as const;

/** Bir sorunun türü → karar tablosundaki istek. */
const QUESTION_KINDS = { info: "question", price: "price", privacy: "privacy" } as const;

export const UnderstandingSchema = z.object({
  quality: z.enum(["clear", "ambiguous", "garbled", "empty", "auto_reply", "off_topic"]),
  purchase: z.enum(["explicit_yes", "conditional_yes", "leaning_yes", "deferred", "no_signal", "leaning_no", "explicit_no"]),
  refersToQuote: z.enum(["this_quote", "unclear", "not_about_purchase"]),
  conditions: z.array(z.enum(["price", "approval", "dates", "team_size", "travel", "needs_info", "other"])),
  contact: z.enum(["no_request", "later", "switch_channel", "slow_down", "stop_channel", "stop_all"]),
  contactWhenDays: z.number().nullable(),
  requestedChannel: z.enum(["voice", "whatsapp", "email"]).nullable(),
  // stop_channel'da müşterinin adını verdiği kanal ("telefonla aramayın" → voice). Boşsa mesajın geldiği kanal kapanır.
  stopChannel: z.enum(["voice", "whatsapp", "email"]).nullable(),
  // Soru OLMAYAN istekler. Sorular aşağıda, her biri tek bir türle yazılır: küçük modeller aynı cümleyi
  // hem "soru" hem "fiyat" diye iki kere etiketliyordu; tür sorunun üstünde olunca bu mümkün değil.
  requests: z.array(z.enum(["change", "callback", "other"])),
  questions: z.array(z.object({ text: z.string(), kind: z.enum(["info", "price", "privacy"]) })),
  declinedInfo: z.boolean(),
  tone: z.enum(["positive", "neutral", "irritated"]),
  language: z.enum(["tr", "en", "mixed"]),
  facts: z.object({
    segment: z.enum(["founder", "investor", "operator", "student"]).nullable(),
    budgetUsd: z.number().nullable(),
    // Müşterinin yaşadığını söylediği ülke, iki harfli kod (US, DE, GB, NL, TR ...). Söylemediyse null.
    country: z.string().nullable(),
    availableDays: z.array(z.enum(DAYS)).nullable(),
    teamSize: z.number().nullable(),
    wantsBooth: z.boolean().nullable(),
    needs: z.array(z.string()),
    budget: z.string().nullable(),
    objections: z.array(z.string()),
  }),
  evidence: z.object({
    purchase: z.string().nullable(),
    contact: z.string().nullable(),
    segment: z.string().nullable(),
  }),
});

export type RawUnderstanding = z.infer<typeof UnderstandingSchema>;

/** Tipin adı; müşteri bunlardan birini kullandıysa tipini "söylemiş" sayılır. Aksan düşürülerek aranır. */
const TYPE_WORDS: Record<"founder" | "investor" | "operator" | "student", RegExp> = {
  founder: /\b(kurucu|ku?rucusu|founder|co-?founder|girisimci|entrepreneur)/,
  investor: /\b(yatirimci|investor|angel|vc)\b|\b(yatirimci|investor)/,
  operator: /\b(profesyonel|professional|calisan|calisiyorum|employee|work(ing)? (at|for))/,
  student: /\b(ogrenci|student)/,
};

const fold = (text: string) =>
  text
    .toLocaleLowerCase("tr")
    .replace(/[çğıöşü]/g, (c) => ({ ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" })[c] ?? c);

/**
 * Tipin dayanağı kodla belirlenir: müşterinin cümlesinde tipin adı geçiyorsa "stated" ("kurucuyum",
 * "i'm an investor"), geçmiyorsa "inferred" ("fintech girişimim var"). Bu ayrım modele bırakılınca
 * tutarsız çıkıyordu; kelimeye bakmak her seferinde aynı sonucu verir.
 */
export function segmentBasisOf(segment: keyof typeof TYPE_WORDS, evidence: string): "stated" | "inferred" {
  // Bilet adı ("Founder Pass") tipin adı değildir.
  const own = fold(evidence).replace(/\b(founder|investor|community|student)\s+pass\b/g, " ");
  return TYPE_WORDS[segment].test(own) ? "stated" : "inferred";
}

const TR_MARK = /[çğıöşü]|\b(ve|bir|bu|için|mi|mı|mu|mü|değil|evet|hayır|teşekkürler|merhaba|lütfen|fiyat|bana|benim|ile|ama|çok|var|yok|nasıl|ne|kadar|buyrun|tamam|peki|bilet|olur|gibi|daha)\b/iu;
// Türkçede de geçen kısa kelimeler ("not", "on", "can", "me", "in", "no") listede yok: "Bunu not aldım" İngilizce değildir.
const EN_MARK = /\b(the|is|are|i|you|that|this|please|thanks|thank|price|how|much|what|would|could|does|and|for|have|yes|okay|my|if|will|with|about|there|any|it's|i'm|don't)\b/iu;

/**
 * Mesajın dili, metnin kendisinden. Bu mesaj tümüyle İngilizceyse "en"dir, önceki mesajlar Türkçe olsa bile:
 * yapay müşteriler konuşmanın ortasında dil değiştiriyor ve cevabı o dilde bekliyor. Model bunu konuşmanın
 * geri kalanına bakıp "karışık" sayabiliyordu; sayım her seferinde aynı sonucu verir. Emin olunamazsa `undefined`.
 */
export function detectLanguage(text: string): "tr" | "en" | "mixed" | undefined {
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/u).map((s) => s.trim()).filter((s) => s.length > 2);
  let tr = 0;
  let en = 0;
  let within = false;
  let last: "tr" | "en" | undefined;
  for (const s of sentences) {
    const t = TR_MARK.test(s);
    const e = EN_MARK.test(s.replace(/\S*[çğıöşüÇĞİÖŞÜ]\S*/gu, " "));
    if (t && !e) {
      tr++;
      last = "tr";
    } else if (e && !t) {
      en++;
      last = "en";
    } else if (t && e) {
      // Aynı cümlede iki dilin işareti: Türkçe cümlenin içinde İngilizce kelimeler.
      within = true;
      last = "tr";
    }
  }
  if (tr === 0 && en === 0 && !within) return undefined;
  if (within) return "mixed";
  if (en === 0) return "tr";
  if (tr === 0) return "en";
  // Bir cümle Türkçe, bir cümle İngilizce ("Bunu not aldım. Are the dates final?"): müşteri dil değiştiriyor;
  // en son yazdığı dil geçerlidir ve cevap o dilde verilir.
  return last;
}

/**
 * Sayım ile modelin okuması birleştirilir. Sayım "İngilizce" ya da "karışık" diyorsa o geçerlidir (model, Türkçe
 * bir konuşmanın ortasındaki İngilizce mesajı kaçırabiliyor). Sayım "Türkçe" diyorsa modelin "karışık" okuması
 * korunur: "mon tue gelebilirim" gibi kısaltmaları sayım göremez, model görür.
 */
function languageOfMessage(text: string, model: "tr" | "en" | "mixed"): "tr" | "en" | "mixed" {
  const counted = detectLanguage(text);
  if (counted === "en" || counted === "mixed") return counted;
  if (counted === "tr") return model === "mixed" ? "mixed" : "tr";
  return model;
}

export const ComposeSchema = z.object({
  /** Müşteriye gidecek metnin tamamı; başka hiçbir şey. */
  text: z.string(),
});

export const YesCheckSchema = z.object({
  accepted: z.boolean(),
  reason: z.string(),
});

/**
 * Modelin çıktısını kayda alınabilir hâle getirir ve kodla doğrulanabilen her şeyi doğrular.
 * Temkinli yön: şüphede satın alma sinyali zayıflatılır, "yazmayın" isteği korunur.
 */
/** Metin yalnızca emoji (ve boşluk, noktalama) mı? Rakamlar emoji sayılmaz. */
export function emojiOnly(text: string): boolean {
  if (!/\p{Extended_Pictographic}/u.test(text)) return false;
  // Emoji, birleştirici (ZWJ), varyasyon seçici ve ten rengi çıkarılınca geriye yalnızca boşluk ve noktalama kalmalı.
  const rest = text.replace(/[\p{Extended_Pictographic}‍️\u{1f3fb}-\u{1f3ff}]/gu, "");
  return /^[\s\p{P}]*$/u.test(rest);
}

/**
 * Fiyat ya da teklif isteyen cümleler. Model "Bana net fiyatı içeren bir teklif gönderebilir misiniz?" sorusunu
 * düz bir bilgi sorusu sayabiliyor; o zaman agent "elimde teklif yok" diyor ve müşteri soruyu yineliyor
 * (29 Kasım taraması). Kelime ağı modelle birlikte çalışır: biri yakalarsa istek fiyat isteğidir.
 */
const ASKS_PRICE =
  /net\s+(?:bir\s+)?(?:fiyat|rakam|tutar)|(?:fiyat|ücret|tutar)\S*\s+(?:\S+\s+){0,2}(?:ne\s+kadar|nedir|kaç)|kaç\s+(?:para|dolar|lira|tl)\b|teklif\S*\s+(?:\S+\s+){0,2}(?:gönder|yolla|ilet|hazırla|alabilir)|(?:indirim|kampanya)\S*\s+(?:\S+\s+){0,3}(?:var\s+mı|uygun\s+mu|olur\s+mu|yapabilir)|how\s+much\b|what(?:['’]s|\s+is)\s+the\s+(?:price|cost)|(?:send|share|give)\s+(?:me\s+)?(?:\S+\s+){0,4}(?:quote|offer|price)\b|\bany\s+discounts?\b|eligible\s+for\s+(?:\S+\s+){0,3}(?:discount|campaign)|is\s+there\s+(?:a|any)\s+(?:discount|campaign)/iu;
export function asksPrice(text: string): boolean {
  return ASKS_PRICE.test(text);
}

/** "Sorularıma cevap alamıyorum, şimdilik vazgeçiyorum": açık bir "yazmayın" değil, ama satın alma yönünde de değil. */
const WALKS_AWAY = /\bpass\s+for\s+now\b|not\s+getting\s+answers|şimdilik\s+(?:geçiyorum|vazgeçiyorum|pas\b|kalsın|istemiyorum)|cevap\s+alamıyorum/iu;

/**
 * "Bu fiyat bütçemin üzerinde": fiyat itirazıdır, olumlu sinyal değil. Model bunu "olumlu, koşulu fiyat" diye
 * okuyabiliyor; o zaman agent aynı teklifi yineleyip her seferinde "onaylıyor musunuz?" diye soruyor
 * (29 Kasım canlı çalışması: aynı müşteriye dört kez). "Bütçemin üzerinde değil" bundan etkilenmez.
 */
const OVER_BUDGET =
  /bütçe\S*\s+(?:\S+\s+){0,2}(?:üzerinde|üstünde|aşıyor|yetmi\S*|uymuyor|dışında)(?!\s+değil)|(?:above|over|beyond|outside|exceeds)\s+(?:my|our)\s+budget|(?:can.?t|cannot)\s+afford/iu;
export function overBudget(text: string): boolean {
  return OVER_BUDGET.test(text);
}

export function sanitize(raw: RawUnderstanding, text: string, quote: Quote | undefined): Understanding {
  let purchase = raw.purchase;
  if (WALKS_AWAY.test(text) && purchase !== "explicit_no") purchase = "leaning_no";
  if (overBudget(text) && purchase !== "explicit_no") purchase = "leaning_no";
  let refersToQuote = raw.refersToQuote;

  // Net evet yalnızca belirli bir teklifin kabulüdür. Teklif yoksa en fazla olumlu sinyaldir
  // ("tamam katılmak istiyorum" bir sipariş onayı değildir).
  if (!quote && refersToQuote === "this_quote") refersToQuote = "unclear";
  if (!quote && purchase === "explicit_yes") purchase = "leaning_yes";

  // Yalnızca emojiden oluşan cevap ("👍", "🙌🙌") sipariş için yeterli bir onay değildir: ekip kararı,
  // agent bir kez daha sorar (R503). "olur 👍" gibi kelime içeren cevaplar bundan etkilenmez.
  if ((purchase === "explicit_yes" || purchase === "conditional_yes") && emojiOnly(text)) purchase = "leaning_yes";

  // Model, evet kararını dayandırdığı cümleyi alıntılamak zorundadır; alıntı müşterinin
  // sözlerinde geçmiyorsa karar güvenilmezdir.
  const purchaseEvidence = raw.evidence.purchase ?? undefined;
  if ((purchase === "explicit_yes" || purchase === "conditional_yes") && !evidenceInMessage(purchaseEvidence, text)) {
    purchase = "leaning_yes";
  }

  // Müşterinin tipi bileti belirler; model bunu ancak müşterinin kendi cümlesine dayandırabilir.
  // Alıntı mesajda geçmiyorsa tip kayda girmez: yanlış tipten doğacak yanlış bilet, bir soru daha sormaktan pahalıdır.
  const segmentEvidence = raw.evidence.segment ?? undefined;
  const segment = raw.facts.segment && evidenceInMessage(segmentEvidence, text) ? raw.facts.segment : null;

  const teamSize = raw.facts.teamSize;
  // Sunucu bir teklifte en çok 10 bilete izin verir.
  const validTeam = teamSize !== null && Number.isInteger(teamSize) && teamSize >= 1 && teamSize <= 10;
  const when = raw.contactWhenDays;
  const validWhen = when !== null && Number.isFinite(when) && when >= 1;
  const days = raw.facts.availableDays ? [...new Set(raw.facts.availableDays)] : [];
  const needs = raw.facts.needs.map((n) => n.trim()).filter(Boolean);

  const questions = raw.questions.map((q) => ({ ...q, text: q.text.trim() })).filter((q) => q.text);
  // Değişiklik isteği, değişecek bir teklif varsa anlamlıdır. Teklif yokken müşterinin verdiği yeni bilgi
  // (gün, kişi sayısı) zaten `facts` ile kayda girer; "değişiklik" sayılırsa gereksiz yere yeniden teklif aranır.
  const requests = new Set<(typeof REQUESTS)[number]>(raw.requests.filter((r) => r !== "change" || quote !== undefined));
  for (const q of questions) requests.add(QUESTION_KINDS[q.kind]);
  // "Bu fiyat uygun, alıyorum" bir fiyat sorusu değildir: net evette ağ çalışmaz.
  if (raw.purchase !== "explicit_yes" && asksPrice(text)) requests.add("price");

  return {
    quality: raw.quality,
    purchase,
    refersToQuote,
    conditions: [...new Set(raw.conditions)],
    contact: raw.contact,
    ...(raw.contact === "later" && validWhen ? { contactWhenDays: Math.round(when) } : {}),
    ...(raw.requestedChannel ? { requestedChannel: raw.requestedChannel } : {}),
    ...(raw.contact === "stop_channel" && raw.stopChannel ? { stopChannel: raw.stopChannel } : {}),
    requests: REQUESTS.filter((r) => requests.has(r)),
    questions: [...new Set(questions.map((q) => q.text))],
    ...(raw.declinedInfo ? { declinedInfo: true } : {}),
    tone: raw.tone,
    language: languageOfMessage(text, raw.language),
    facts: {
      ...(segment ? { segment, segmentBasis: segmentBasisOf(segment, segmentEvidence ?? "") } : {}),
      ...(raw.facts.budgetUsd !== null && Number.isFinite(raw.facts.budgetUsd) && raw.facts.budgetUsd > 0
        ? { budgetUsd: raw.facts.budgetUsd }
        : {}),
      ...(typeof raw.facts.country === "string" && /^[A-Za-z]{2}$/.test(raw.facts.country.trim())
        ? { country: raw.facts.country.trim().toUpperCase() }
        : {}),
      ...(days.length > 0 ? { availableDays: days } : {}),
      ...(validTeam ? { teamSize } : {}),
      ...(raw.facts.wantsBooth !== null ? { wantsBooth: raw.facts.wantsBooth } : {}),
      ...(needs.length > 0 ? { needs } : {}),
      ...(raw.facts.budget ? { budget: raw.facts.budget } : {}),
      ...(raw.facts.objections.length > 0 ? { objections: raw.facts.objections } : {}),
    },
    evidence: {
      ...(purchaseEvidence ? { purchase: purchaseEvidence } : {}),
      ...(raw.evidence.contact ? { contact: raw.evidence.contact } : {}),
      ...(segment && segmentEvidence ? { segment: segmentEvidence } : {}),
    },
  };
}
