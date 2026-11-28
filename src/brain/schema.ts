// Modelin doldurduğu formların şemaları ve modelden geleni kayda almadan önceki temizlik.
//
// Yapılandırılmış çıktıda her alan zorunludur; "yok" anlamı için null kullanılır.
// Değer listeleri policy/rules.yaml içindeki "dimensions" ile aynı olmalıdır (schema.test.ts denetler).

import { z } from "zod";
import { evidenceInMessage } from "../guard/order.ts";
import type { Quote, Understanding } from "../types.ts";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export const UnderstandingSchema = z.object({
  quality: z.enum(["clear", "ambiguous", "garbled", "empty", "auto_reply", "off_topic"]),
  purchase: z.enum(["explicit_yes", "conditional_yes", "leaning_yes", "deferred", "no_signal", "leaning_no", "explicit_no"]),
  refersToQuote: z.enum(["this_quote", "unclear", "not_about_purchase"]),
  conditions: z.array(z.enum(["price", "approval", "dates", "team_size", "travel", "needs_info", "other"])),
  contact: z.enum(["no_request", "later", "switch_channel", "slow_down", "stop_channel", "stop_all"]),
  contactWhenDays: z.number().nullable(),
  requestedChannel: z.enum(["voice", "whatsapp", "email"]).nullable(),
  requests: z.array(z.enum(["question", "price", "change", "callback", "privacy", "other"])),
  questions: z.array(z.string()),
  declinedInfo: z.boolean(),
  tone: z.enum(["positive", "neutral", "irritated"]),
  language: z.enum(["tr", "en", "mixed"]),
  facts: z.object({
    segment: z.enum(["founder", "investor", "operator", "student"]).nullable(),
    budgetUsd: z.number().nullable(),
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
  }),
});

export type RawUnderstanding = z.infer<typeof UnderstandingSchema>;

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
export function sanitize(raw: RawUnderstanding, text: string, quote: Quote | undefined): Understanding {
  let purchase = raw.purchase;
  let refersToQuote = raw.refersToQuote;

  // Net evet yalnızca belirli bir teklifin kabulüdür. Teklif yoksa en fazla olumlu sinyaldir
  // ("tamam katılmak istiyorum" bir sipariş onayı değildir).
  if (!quote && refersToQuote === "this_quote") refersToQuote = "unclear";
  if (!quote && purchase === "explicit_yes") purchase = "leaning_yes";

  // Model, evet kararını dayandırdığı cümleyi alıntılamak zorundadır; alıntı müşterinin
  // sözlerinde geçmiyorsa karar güvenilmezdir.
  const purchaseEvidence = raw.evidence.purchase ?? undefined;
  if ((purchase === "explicit_yes" || purchase === "conditional_yes") && !evidenceInMessage(purchaseEvidence, text)) {
    purchase = "leaning_yes";
  }

  const teamSize = raw.facts.teamSize;
  // Sunucu bir teklifte en çok 10 bilete izin verir.
  const validTeam = teamSize !== null && Number.isInteger(teamSize) && teamSize >= 1 && teamSize <= 10;
  const when = raw.contactWhenDays;
  const validWhen = when !== null && Number.isFinite(when) && when >= 1;
  const days = raw.facts.availableDays ? [...new Set(raw.facts.availableDays)] : [];
  const needs = raw.facts.needs.map((n) => n.trim()).filter(Boolean);

  return {
    quality: raw.quality,
    purchase,
    refersToQuote,
    conditions: [...new Set(raw.conditions)],
    contact: raw.contact,
    ...(raw.contact === "later" && validWhen ? { contactWhenDays: Math.round(when) } : {}),
    ...(raw.requestedChannel ? { requestedChannel: raw.requestedChannel } : {}),
    requests: [...new Set(raw.requests)],
    questions: raw.questions.map((q) => q.trim()).filter(Boolean),
    ...(raw.declinedInfo ? { declinedInfo: true } : {}),
    tone: raw.tone,
    language: raw.language,
    facts: {
      ...(raw.facts.segment ? { segment: raw.facts.segment } : {}),
      ...(raw.facts.budgetUsd !== null && Number.isFinite(raw.facts.budgetUsd) && raw.facts.budgetUsd > 0
        ? { budgetUsd: raw.facts.budgetUsd }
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
    },
  };
}
